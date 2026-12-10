import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Supply tiny, integrity-pinned sources offline. Exercise the real script's
// lifecycle without downloading or unpacking the full security bundle.
const fixtureRunner = String.raw`
import base64, gzip, hashlib, io, json, runpy, sys, tarfile
from pathlib import Path
from unittest.mock import patch

root = Path(sys.argv[1])
mode = sys.argv[2]
sources_path = root / 'vendor/npm-security-sources.json'
sources = json.loads(sources_path.read_text())
responses = {}
for source in sources:
    manifest = json.dumps({'name': source['name'], 'version': source['version'], 'description': 'Synthetic café 📦 fixture'}, ensure_ascii=False).encode('utf-8')
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode='w') as stream:
        member = tarfile.TarInfo('package/package.json')
        member.size = len(manifest)
        member.mode = 0o644
        stream.addfile(member, io.BytesIO(manifest))
        if source["name"] == "npm":
            member = tarfile.TarInfo("package/fixture.js")
            content = "before 📦\n".encode('utf-8')
            member.size = len(content)
            member.mode = 0o644
            stream.addfile(member, io.BytesIO(content))
    data = gzip.compress(output.getvalue(), mtime=0)
    source['integrity'] = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
    responses[source['tarball']] = data
sources_path.write_text(json.dumps(sources))
compat = root / 'vendor/npm-tar8-patches.json'
compat.write_text(json.dumps({"fixture.js": {"beforeSha256": hashlib.sha256("before 📦\n".encode('utf-8')).hexdigest(), "afterSha256": hashlib.sha256("after 📦\n".encode('utf-8')).hexdigest(), "edits": [{"before": "before", "after": "after"}]}}))
original_write_text = Path.write_text
original_read_text = Path.read_text
def windows_read_text(path, encoding=None, errors=None, **kwargs):
    return original_read_text(path, encoding='cp1252' if encoding is None else encoding, errors=errors, **kwargs)
def windows_write_text(path, data, encoding=None, errors=None, newline=None):
    return original_write_text(path, data, encoding=encoding, errors=errors, newline="\r\n" if newline is None else newline)
if mode == 'failure':
    # Fail after sources have been downloaded and unpacked.
    responses[sources[-1]['tarball']] = b'invalid pinned archive'
sys.argv = ['rebuild-security-npm.py'] + (['--check'] if mode == 'check' else []) + (['--keep-sources'] if mode == 'retain' else [])
with patch.object(Path, 'read_text', windows_read_text if mode == 'windows' else original_read_text), patch.object(Path, 'write_text', windows_write_text if mode == 'windows' else original_write_text), patch('urllib.request.urlopen', side_effect=lambda url, **kwargs: io.BytesIO(responses[url])):
    runpy.run_path(str(root / 'scripts/rebuild-security-npm.py'), run_name='__main__')
`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'npm-rebuild-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'vendor'));
  cpSync('scripts/rebuild-security-npm.py', join(root, 'scripts/rebuild-security-npm.py'));
  cpSync('vendor/npm-security-sources.json', join(root, 'vendor/npm-security-sources.json'));
  return root;
}

function run(root, mode) {
  return spawnSync('python3', ['-c', fixtureRunner, root, mode], { encoding: 'utf8' });
}

test('security rebuild and verification clean source trees on success', t => {
  const root = fixture(t);
  for (const mode of ['success', 'check']) {
    const result = run(root, mode);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(join(root, '.cache')), []);
  }
});

test('security rebuild cleans source trees after a failed download verification', t => {
  const root = fixture(t);
  const result = run(root, 'failure');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Source integrity mismatch/);
  assert.deepEqual(readdirSync(join(root, '.cache')), []);
});

test('security rebuild retains sources only when explicitly requested', t => {
  const root = fixture(t);
  const result = run(root, 'retain');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readdirSync(join(root, '.cache')).length, 1);
});

test('security rebuild preserves UTF-8 and LF bytes under Windows text defaults', t => {
  const root = fixture(t);
  const archive = join(root, 'vendor/npm-12.2.1-security.20261209.tgz');
  const provenance = join(root, 'vendor/npm-security-provenance.json');
  const baseline = run(root, 'success');
  assert.equal(baseline.status, 0, baseline.stderr);
  const expectedArchive = readFileSync(archive);
  const expectedProvenance = readFileSync(provenance);
  const windows = run(root, 'windows');
  assert.equal(windows.status, 0, windows.stderr);
  assert.deepEqual(readFileSync(archive), expectedArchive);
  assert.deepEqual(readFileSync(provenance), expectedProvenance);
});
