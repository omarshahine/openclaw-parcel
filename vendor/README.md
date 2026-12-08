# Temporary npm security bundle

This is a local, reproducible npm 12.2.1 security rebuild, not an official npm
release. The 12.2.1+security.20261208 bundle pins ip-address 10.7.4, undici
6.29.1, glob 14.0.8, minimatch 11.0.11, path-scurry 3.0.0,
@isaacs/nonrecursive-glob-match 1.1.0, tar 7.5.24, brace-expansion 5.0.12
and balanced-match 4.0.4. Cross-spawn is not an npm runtime dependency and
is not added to this bundle. The installed MCP SDK stdio consumers resolve
the patched top-level cross-spawn 7.1.2, covered by consumer-resolution tests.

Official npm 12.2.3 still declares tar 7 and older matcher dependencies.
Root overrides cannot replace npm's bundled files. The rebuild replaces only
the pinned package directories and updates bundled consumers' declared ranges.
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

The rebuild verifies every official tarball against pinned SHA-512 integrity,
checks all unpatched bytes and executable modes, and produces a deterministic
archive. CI verifies this provenance, clean-installs, runs the regression suite,
and audits the complete tree. Tests exercise cancellation, bounded hostile glob
patterns, actual installed OpenClaw wildcard expansion, patch drift rejection,
and offline npm workspace discovery/install/packing.

## Remaining audit findings

Tar 7.5.24 remains affected by extraction and resource-exhaustion advisories.
Tar 8.1.5 clears those advisories, but its Promise-based create API breaks
pacote: npm pack fails with `source.once is not a function`. An offline
workspace pack and archive-install regression test covers this dependency
edge. Keep tar 7 until upstream npm/pacote support tar 8 or a reviewed
backport fixes tar 7. No advisory is suppressed and CI still runs npm audit.
The six high audit findings are tar and the dependent pacote, libnpmdiff,
node-gyp, npm and OpenClaw packages.

Archive SHA-256:
`ee3c3331cb5817c033cd28074eada79f2bfc05db458b6f46034f3efe30add729`

Keep the tarball, sources, provenance and scripts together. Remove this temporary
rebuild and compatibility hook once official npm/OpenClaw releases bundle fixed,
compatible dependencies. Before replacing pins, clean-install and audit both
full and production-only trees, test packed-artifact consumption, and rerun
security and plugin tests. Preserve platform-optional lock entries when refreshing
bundled metadata; npm can retain stale bundle metadata when only the file tarball
reference changes.
