# Temporary npm security bundle

This is a local, reproducible npm 12.2.1 security rebuild, not an official npm
release. The 12.2.1+security.20261209 bundle pins ip-address 10.7.4, undici
6.29.1, glob 14.0.8, minimatch 11.0.11, path-scurry 3.0.0,
@isaacs/nonrecursive-glob-match 1.1.0, tar 8.1.5, brace-expansion 5.0.12
and balanced-match 4.0.4. Cross-spawn is not an npm runtime dependency and
is not added to this bundle. The installed MCP SDK stdio consumers resolve
the patched top-level cross-spawn 7.1.2, covered by consumer-resolution tests.

Official npm 12.2.3 still declares tar 7 and older matcher dependencies.
Root overrides cannot replace npm's bundled files. The rebuild replaces only
the pinned package directories and updates bundled consumers' declared ranges.
The reviewed compatibility patches below update the affected tar consumers.
All other code and license notices remain unchanged. The sources, every changed
path, range edits, and archive hashes are recorded in the provenance JSON.

The root devDependency pins the archive, and OpenClaw references it using
`"npm": "$npm"`. Consumers do not inherit these root overrides, and this does
not patch an unrelated globally installed OpenClaw host. The archive and scripts
are included in the package so an extracted package can resolve the dev file
reference during a production-only root install.

The root minimatch override also fixes OpenClaw's non-bundled copy. Minimatch 11
returns matcher objects instead of RegExp for some patterns. The postinstall
script updates OpenClaw's environment-file wildcard consumer to use its `test`
method. It accepts only the reviewed OpenClaw 2026.10.5, 2026.10.8 and 2026.12.4 files with
exact before/after SHA-256 hashes, is idempotent, refuses external symlinks and
unknown host versions, and skips when the dev host is absent. Re-review this
patch for any SDK upgrade. Disabling scripts requires manually running
`node scripts/patch-openclaw-minimatch.mjs` before using the dev host.

Regenerate and verify from the repository root:

```sh
python3 scripts/rebuild-security-npm.py
python3 scripts/rebuild-security-npm.py --check
npm ci
npm test
npm audit
npm run plugin:ci
```

Downloaded and unpacked sources are cleaned up on success and failure. Pass
`--keep-sources` to a rebuild or verification run to retain them for debugging.

The rebuild verifies every official tarball against pinned SHA-512 integrity,
checks all unpatched bytes and executable modes, and produces a deterministic
archive. CI verifies this provenance, clean-installs, runs the regression suite,
and audits the complete tree. Tests exercise cancellation, bounded hostile glob
patterns, actual installed OpenClaw wildcard expansion, patch drift rejection,
and offline npm workspace discovery/install/packing.

## Tar 8 compatibility

Tar 8.1.5 fixes the extraction and resource-exhaustion advisories affecting tar 7.
It returns Web streams for archive creation and uses explicit input with async
extraction and listing. The pinned patches in `npm-tar8-patches.json` adapt npm,
pacote, libnpmdiff and node-gyp to those APIs. Pacote still strips local patch
metadata and preserves executable package bins. The plugin API is unchanged.

Each consumer patch verifies its original SHA-256 before applying. Provenance
records every changed path and the compatibility patch hashes. Tests cover
offline workspace packing/installing, package metadata, patch stripping,
installed-package diffs and local header installation. Bigint-stat bin modes and
hard-linked manifests are covered with focused packing regressions. Extraction
waits for integrity/cache completion after the tar end marker, and header
downloads keep hashing through HTTP EOF; delayed-tail fixtures cover both. CI runs the full audit;
no advisory is suppressed.

Keep the tarball, sources, provenance and scripts together. Remove this temporary
rebuild and compatibility hook once official npm/OpenClaw releases bundle fixed,
compatible dependencies. Before replacing pins, clean-install and audit both
full and production-only trees, test packed-artifact consumption, and rerun
security and plugin tests. Preserve platform-optional lock entries when refreshing
bundled metadata; npm can retain stale bundle metadata when only the file tarball
reference changes.
