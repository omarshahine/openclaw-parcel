import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("version validation rejects missing, empty, non-string and malformed versions", () => {
  for (const version of [undefined, "", 12, null]) {
    const directory = mkdtempSync(join(tmpdir(), "parcel-versions-"));
    mkdirSync(join(directory, "scripts"));
    cpSync("scripts/check-versions.sh", join(directory, "scripts/check-versions.sh"));
    writeFileSync(join(directory, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(directory, "marketplace.json"), JSON.stringify({ plugins: [{ version }] }));
    const result = spawnSync("bash", [join(directory, "scripts/check-versions.sh")], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /package.json/);
  }
});

test("registry verification queries the tag version and rejects mismatches", () => {
  const directory = mkdtempSync(join(tmpdir(), "parcel-registry-"));
  const log = join(directory, "calls");
  writeFileSync(join(directory, "npm"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALL_LOG"\nprintf "%s\\n" "$REGISTRY_VERSION"\n', { mode: 0o755 });
  const workflow = readFileSync(".github/workflows/publish-npm.yml", "utf8");
  const command = workflow.split("- name: Verify\n")[1].trim().replace(/^run: /, "");
  for (const version of ["2.1.0", "2.0.0"]) {
    const result = spawnSync("bash", ["-c", command], {
      encoding: "utf8", env: { ...process.env, PATH: `${directory}:${process.env.PATH}`,
        GITHUB_REF_NAME: "v2.1.0", REGISTRY_VERSION: version, CALL_LOG: log,
        REGISTRY_VERIFY_ATTEMPTS: "1", REGISTRY_VERIFY_DELAY_SECONDS: "0" },
    });
    assert.equal(result.status === 0, version === "2.1.0");
  }
  assert.match(readFileSync(log, "utf8"), /view openclaw-parcel@2\.1\.0 version/);
});

test("inspector is locked and invoked locally without an implicit download", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.ok(pkg.devDependencies["@openclaw/plugin-inspector"]);
  assert.equal(lock.packages[""].devDependencies["@openclaw/plugin-inspector"], pkg.devDependencies["@openclaw/plugin-inspector"]);
  assert.doesNotMatch(pkg.scripts["plugin:ci"], /npx/);
  assert.match(readFileSync(".github/workflows/plugin-inspector.yml", "utf8"), /npm run plugin:ci/);
});

test("test compilation preserves package output", () => {
  const sentinel = resolve("dist", "test-build-sentinel");
  mkdirSync("dist", { recursive: true });
  writeFileSync(sentinel, "package output");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  execFileSync("npm", ["run", pkg.scripts["build:test"] ? "build:test" : "build"], { stdio: "pipe" });
  assert.equal(readFileSync(sentinel, "utf8"), "package output");
});

test("packaging builds its own output without replacing shared dist", () => {
  const directory = mkdtempSync(join(tmpdir(), "parcel-pack-test-"));
  const sentinel = resolve("dist", "pack-sentinel");
  mkdirSync("dist", { recursive: true });
  writeFileSync(sentinel, "shared output");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (pkg.scripts["pack:isolated"]) {
    execFileSync("npm", ["run", "pack:isolated", "--", directory], { stdio: "pipe" });
  } else {
    execFileSync("npm", ["pack", "--pack-destination", directory], { stdio: "pipe" });
  }
  assert.equal(readFileSync(sentinel, "utf8"), "shared output");
  const archive = join(directory, `openclaw-parcel-${pkg.version}.tgz`);
  const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
  assert.match(contents, /package\/dist\/index.js/);
  assert.doesNotMatch(contents, /sentinel/);
});
