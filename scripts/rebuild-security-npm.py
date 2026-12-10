#!/usr/bin/env python3
"""Rebuild the pinned npm archive with verified upstream security bundle patches.

Manual developer command only. No install lifecycle hook or npm config changes.
Downloads remain integrity-pinned; use --keep-sources to retain temporary sources.
"""
import argparse
import base64
from contextlib import nullcontext
import gzip
import hashlib
import json
import os
from pathlib import Path
import posixpath
import shutil
import tarfile
import tempfile
import urllib.request

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--check", action="store_true", help="Verify the committed archive against pinned source contents without rewriting it")
parser.add_argument("--keep-sources", action="store_true", help="Retain downloaded and unpacked sources for debugging")
args = parser.parse_args()
CHECK = args.check

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "vendor"
VERSION = "12.2.1+security.20261209"
ARCHIVE = "npm-12.2.1-security.20261209.tgz"
SOURCES = json.loads((VENDOR / "npm-security-sources.json").read_text(encoding="utf-8"))
EXPECTED = {
    "npm": "12.2.1", "ip-address": "10.7.4", "undici": "6.29.1",
    "glob": "14.0.8", "minimatch": "11.0.11", "path-scurry": "3.0.0",
    "@isaacs/nonrecursive-glob-match": "1.1.0",
    "tar": "8.1.5",
    "brace-expansion": "5.0.12", "balanced-match": "4.0.4",
}
PATCHES = {name: version for name, version in EXPECTED.items() if name != "npm"}
# npm bundles its dependencies, so root overrides cannot replace these files.
# Update the bundled consumers' declared ranges as well as the package bytes.
RANGES = {name: "^" + version for name, version in PATCHES.items()}
if len(SOURCES) != len(EXPECTED) or {s["name"]: s["version"] for s in SOURCES} != EXPECTED:
    raise ValueError("Unexpected source package set")
CACHE = ROOT / ".cache"
CACHE.mkdir(exist_ok=True)
work_context = (nullcontext(tempfile.mkdtemp(prefix="npm-security-bundle-", dir=CACHE))
                if args.keep_sources else tempfile.TemporaryDirectory(prefix="npm-security-bundle-", dir=CACHE))
with work_context as work_directory:
    WORK = Path(work_directory)
    COMPAT = json.loads((VENDOR / "npm-tar8-patches.json").read_text(encoding="utf-8"))


    def unpack(archive, destination):
        destination.mkdir()
        with tarfile.open(archive, "r:gz") as stream:
            for member in stream.getmembers():
                name = posixpath.normpath(member.name)
                if name != "package" and not name.startswith("package/"):
                    raise ValueError("Unexpected archive path: " + member.name)
                if member.isdev() or member.isfifo():
                    raise ValueError("Unsupported archive entry")
                if member.issym() or member.islnk():
                    parent = posixpath.dirname(name) if member.issym() else ""
                    target = posixpath.normpath(posixpath.join(parent, member.linkname))
                    if not target.startswith("package/"):
                        raise ValueError("Unsafe archive link: " + member.name)
            stream.extractall(destination)
        return destination / "package"


    def snapshot(directory):
        result = {}
        for parent, dirs, files in os.walk(directory, followlinks=False):
            for name in sorted(dirs + files):
                path = Path(parent) / name
                relative = path.relative_to(directory).as_posix()
                if path.is_symlink():
                    result[relative] = ["link", os.readlink(path)]
                elif path.is_file():
                    result[relative] = ["file", hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mode & 0o777]
        return result


    packages = {}
    for source in SOURCES:
        url = source["tarball"]
        expected_url = "https://registry.npmjs.org/{0}/-/{1}-{2}.tgz".format(source["name"], source["name"].split("/")[-1], source["version"])
        if url != expected_url:
            raise ValueError("Only pinned public npm registry URLs are supported")
        archive = WORK / (source["name"].replace("/", "_") + ".tgz")
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read()
        integrity = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("utf-8")
        if integrity != source["integrity"]:
            raise ValueError("Source integrity mismatch: " + source["name"])
        archive.write_bytes(data)
        packages[source["name"]] = unpack(archive, WORK / source["name"].replace("/", "_"))
        manifest = json.loads((packages[source["name"]] / "package.json").read_text(encoding="utf-8"))
        if manifest["name"] != source["name"] or manifest["version"] != source["version"]:
            raise ValueError("Source manifest mismatch")

    package = packages["npm"]
    before = snapshot(package)
    for name in PATCHES:
        target = package / "node_modules" / name
        if target.exists():
            target.rename(WORK / ("original-" + name.replace("/", "_")))
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(packages[name], target, symlinks=True)

    for relative, patch in COMPAT.items():
        path = package / relative
        if hashlib.sha256(path.read_bytes()).hexdigest() != patch["beforeSha256"]:
            raise ValueError("Tar compatibility consumer changed: " + relative)
        content = path.read_text(encoding="utf-8")
        for edit in patch["edits"]:
            if content.count(edit["before"]) != 1:
                raise ValueError("Tar compatibility edit is ambiguous: " + relative)
            content = content.replace(edit["before"], edit["after"])
        if hashlib.sha256(content.encode("utf-8")).hexdigest() != patch["afterSha256"]:
            raise ValueError("Tar compatibility result differs: " + relative)
        path.write_bytes(content.encode("utf-8"))

    changed_manifests = {}
    for path in sorted(package.rglob("package.json")):
        relative = path.relative_to(package).as_posix()
        # Keep every upstream replacement package byte-for-byte identical.
        if any(relative.startswith("node_modules/" + name + "/") for name in PATCHES):
            continue
        manifest = json.loads(path.read_text(encoding="utf-8"))
        updates = {}
        for name, version_range in RANGES.items():
            if name in manifest.get("dependencies", {}):
                updates[name] = {"from": manifest["dependencies"][name], "to": version_range}
                manifest["dependencies"][name] = version_range
        if relative == "package.json":
            manifest["version"] = VERSION
        if updates or relative == "package.json":
            path.write_bytes((json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        if updates:
            changed_manifests[relative] = updates

    after = snapshot(package)
    changed = sorted(k for k in before.keys() | after.keys() if before.get(k) != after.get(k))
    allowed_manifests = {"package.json", *changed_manifests, *COMPAT}
    if any(k not in allowed_manifests and not any(k.startswith("node_modules/" + name + "/") for name in PATCHES) for k in changed):
        raise ValueError("Unexpected file changes outside patched bundles and dependency manifests")

    if CHECK:
        archive = VENDOR / ARCHIVE
        verified = unpack(archive, WORK / "verification")
        if snapshot(verified) != after:
            raise ValueError("Committed archive differs from the pinned patched source tree")
        data = archive.read_bytes()
        provenance = json.loads((VENDOR / "npm-security-provenance.json").read_text(encoding="utf-8"))
        expected = {"archive": ARCHIVE, "packageVersion": VERSION, "sha256": hashlib.sha256(data).hexdigest(), "integrity": "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("utf-8"), "sources": SOURCES, "changedFiles": changed, "changedManifestDependencies": changed_manifests, "compatibilityPatches": {name: patch["afterSha256"] for name, patch in COMPAT.items()}, "unchangedOutsidePatchedBundlesManifestsAndCompatibilityPatches": True}
        if provenance != expected:
            raise ValueError("Committed archive provenance mismatch")
        print(json.dumps({"verified": True, "archive": str(archive), "sha256": expected["sha256"], "changedFiles": len(changed)}, indent=2))
        raise SystemExit(0)

    # Sorted members, fixed ownership/timestamps and no gzip filename make the
    # archive reproducible without packing scripts or a platform-specific tar CLI.
    output = VENDOR / ARCHIVE
    with output.open("wb") as handle:
        with gzip.GzipFile(filename="", mode="wb", fileobj=handle, mtime=0, compresslevel=9) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as stream:
                paths = [package]
                for parent, dirs, files in os.walk(package, followlinks=False):
                    paths.extend(Path(parent) / name for name in dirs + files)
                for path in sorted(paths, key=lambda item: item.relative_to(package.parent).as_posix()):
                    info = stream.gettarinfo(str(path), arcname=path.relative_to(package.parent).as_posix())
                    info.uid = info.gid = 0
                    info.uname = info.gname = ""
                    info.mtime = 315532800
                    info.pax_headers = {}
                    if info.isfile():
                        with path.open("rb") as source:
                            stream.addfile(info, source)
                    else:
                        stream.addfile(info)
    verified = unpack(output, WORK / "verification")
    if snapshot(verified) != after:
        raise ValueError("Generated archive does not match the verified patched tree")
    data = output.read_bytes()
    provenance = {"archive": ARCHIVE, "packageVersion": VERSION, "sha256": hashlib.sha256(data).hexdigest(), "integrity": "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("utf-8"), "sources": SOURCES, "changedFiles": changed, "changedManifestDependencies": changed_manifests, "compatibilityPatches": {name: patch["afterSha256"] for name, patch in COMPAT.items()}, "unchangedOutsidePatchedBundlesManifestsAndCompatibilityPatches": True}
    (VENDOR / "npm-security-provenance.json").write_bytes((json.dumps(provenance, indent=2) + "\n").encode("utf-8"))
    print(json.dumps({"archive": str(output), "sha256": provenance["sha256"], "integrity": provenance["integrity"], "changedFiles": len(changed), "temporarySources": str(WORK) if args.keep_sources else None}, indent=2))
