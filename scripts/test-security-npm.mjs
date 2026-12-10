import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const npmManifest = require.resolve('npm/package.json');
const npmRequire = createRequire(npmManifest);
const npmRoot = dirname(npmManifest);
const semver = npmRequire('semver');
const hostVersion = require('../node_modules/openclaw/package.json').version;
const hostConsumer = { '2026.12.4': 'systemd-service-files-B6q2UTl7.mjs', '2026.10.5': 'systemd-service-files-ByFWlfWV.mjs', '2026.10.8': 'systemd-service-files-Oe5CVeki.mjs' }[hostVersion];
assert.ok(hostConsumer, 'Review test coverage when updating OpenClaw');
const hostConsumerURL = new URL('../node_modules/openclaw/dist/' + hostConsumer, import.meta.url);

test('OpenClaw uses its declared undici version without a root downgrade', () => {
  const hostRequire = createRequire(new URL('../node_modules/openclaw/package.json', import.meta.url));
  const host = hostRequire('./package.json');
  assert.equal(hostRequire('undici/package.json').version, host.dependencies.undici);
  assert.equal(require('../package.json').overrides.openclaw.undici, undefined);
});

test('installed MCP stdio consumers resolve and execute patched cross-spawn', () => {
  for (const entry of ['@modelcontextprotocol/sdk/client/stdio.js', '@modelcontextprotocol/client/stdio']) {
    const consumer = require.resolve(entry);
    assert.match(fs.readFileSync(consumer, 'utf8'), /(?:require\(|from\s*)["']cross-spawn["']/);
    const fromConsumer = createRequire(consumer);
    assert.equal(fromConsumer('cross-spawn/package.json').version, '7.1.2');
    const spawned = fromConsumer('cross-spawn').sync(process.execPath, ['-e', 'process.stdout.write("fixture")'], { encoding: 'utf8' });
    assert.equal(spawned.status, 0, spawned.stderr);
    assert.equal(spawned.stdout, 'fixture');
  }
});

test('archive inspection handles spaces and excludes the unused spawn tree', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm archive spaces '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = pathToFileURL(join(root, 'security archive.tgz'));
  fs.copyFileSync(new URL('../vendor/npm-12.2.1-security.20261209.tgz', import.meta.url), archive);
  const result = spawnSync('tar', ['-tzf', fileURLToPath(archive)], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /package\/node_modules\/cross-spawn\//);
});

test('installed security bundle contains the pinned upstream fixes', () => {
  assert.equal(npmRequire('./package.json').version, '12.2.1+security.20261209');
  for (const [name, version] of Object.entries({
    'ip-address': '10.7.4', undici: '6.29.1', glob: '14.0.8',
    minimatch: '11.0.11', 'path-scurry': '3.0.0',
    '@isaacs/nonrecursive-glob-match': '1.1.0',
    tar: '8.1.5',
    'brace-expansion': '5.0.12', 'balanced-match': '4.0.4',
  })) {
    assert.equal(npmRequire(`${name}/package.json`).version, version, name);
  }
  assert.equal(require('minimatch/package.json').version, '11.0.11');
});

test('bundled npm consumers resolve compatible patched dependency ranges', () => {
  let checked = 0;
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = join(directory, entry.name);
      const manifestPath = join(child, 'package.json');
      if (fs.existsSync(manifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const fromPackage = createRequire(manifestPath);
        for (const name of ['glob', 'minimatch', 'path-scurry', '@isaacs/nonrecursive-glob-match', 'tar', 'brace-expansion', 'balanced-match']) {
          const range = manifest.dependencies?.[name];
          if (!range) continue;
          const version = fromPackage(`${name}/package.json`).version;
          assert.ok(semver.satisfies(version, range), `${manifest.name}: ${name}@${version} does not satisfy ${range}`);
          checked++;
        }
      }
      visit(child);
    }
  };
  visit(join(npmRoot, 'node_modules'));
  assert.ok(checked >= 10, `Only checked ${checked} bundled dependency edges`);
});

test('glob cancellation stops background filesystem traversal', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-glob-abort-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 8; i++) fs.mkdirSync(join(root, `a${i}`, 'b', 'c'), { recursive: true });
  const controller = new AbortController();
  const reason = new Error('fixture abort');
  let reads = 0;
  const instrumented = {
    ...fs,
    readdir(...args) {
      reads++;
      const callback = args.pop();
      fs.readdir(...args, (...result) => {
        controller.abort(reason);
        callback(...result);
      });
    },
  };
  await assert.rejects(npmRequire('glob').glob('**/*', {
    cwd: root, signal: controller.signal, fs: instrumented,
  }), error => error === reason);
  const settled = reads;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(settled > 0);
  assert.equal(reads, settled, 'Filesystem traversal continued after cancellation');
});

test('patched matcher preserves escaped literals and bounded ignore expansion', async t => {
  const matcher = npmRequire('minimatch');
  for (const literal of ['a*b', 'a?b', '[fixture]', '{a,b}', '!fixture', '#fixture']) {
    const escaped = matcher.escape(literal, { magicalBraces: true });
    assert.equal(matcher.minimatch(literal, escaped), true);
    assert.equal(matcher.minimatch('unrelated', escaped), false);
  }
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-glob-ignore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(join(root, 'fixture.txt'), 'fixture');
  const result = spawnSync(process.execPath, ['--input-type=commonjs', '-e',
    "(async()=>{try{const files=await require(process.argv[1]).glob('*',{cwd:process.argv[2],ignore:'{a,b}'.repeat(20)});require('node:assert/strict').deepEqual(files,['fixture.txt'])}catch(error){if(error.message!=='pattern is too long')throw error}process.stdout.write('bounded')})()",
    npmRequire.resolve('glob'), root,
  ], { encoding: 'utf8', timeout: 2000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'bounded');
});

test('patched bundled tar retains npm consumer APIs', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-tar-compat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'input');
  const output = join(root, 'output');
  fs.mkdirSync(input);
  fs.mkdirSync(output);
  fs.writeFileSync(join(input, 'fixture.txt'), 'fixture');
  const tar = npmRequire('tar');
  const file = join(root, 'fixture.tgz');
  await tar.c({ gzip: true, cwd: input, file }, ['fixture.txt']);
  await tar.x({ cwd: output, file });
  assert.equal(fs.readFileSync(join(output, 'fixture.txt'), 'utf8'), 'fixture');

});

test('minimatch handles amplification patterns within a bounded child process', () => {
  const result = spawnSync(process.execPath, ['--input-type=commonjs', '-e',
    "const {minimatch}=require(process.argv[1]); const result=minimatch('path/file.js','**/../'.repeat(20)+'*.js',{optimizationLevel:2}); if(typeof result!=='boolean') process.exit(1)",
    npmRequire.resolve('minimatch'),
  ], { encoding: 'utf8', timeout: 2000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('installed OpenClaw expands wildcard environment-file paths with minimatch 11', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'openclaw-pattern-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['first.env', 'second.env', 'other.txt']) fs.writeFileSync(join(root, name), 'FIXTURE=true');
  const source = fs.readFileSync(hostConsumerURL, 'utf8');
  const region = hostVersion === '2026.12.4'
    ? source.slice(source.indexOf('async function expandSystemdEnvironmentFilePattern('), source.indexOf('function serializeSystemdEnvironmentFileValue('))
    : source.split('//#region src/daemon/systemd-environment-file-pattern.ts\n')[1]?.split('//#endregion')[0];
  assert.ok(region, 'Locked consumer region is missing');
  // Execute the installed consumer's actual function in a context containing only
  // its filesystem/matcher dependencies; do not initialize an OpenClaw host.
  const expand = runInNewContext(`(${region.trim()})`, {
    fs: fs.promises, fs$1: fs.promises,
    lstatIfExists: path => fs.promises.lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; }), Minimatch: require('minimatch').Minimatch,
    hasErrnoCode: (error, code) => error?.code === code,
  });
  const matches = await expand(join(root, '*.env'));
  assert.deepEqual(Array.from(matches).sort(), ['first.env', 'second.env'].map(name => join(root, name)));
  assert.deepEqual(Array.from(await expand(join(root, 'missing*.env'))), []);
});

test('OpenClaw compatibility patch is idempotent and rejects upstream drift', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'openclaw-patch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = join(root, 'node_modules/openclaw');
  fs.mkdirSync(join(host, 'dist'), { recursive: true });
  fs.mkdirSync(join(root, 'scripts'));
  fs.writeFileSync(join(host, 'package.json'), JSON.stringify({ name: 'openclaw', version: hostVersion }));
  const script = join(root, 'scripts/patch-openclaw-minimatch.mjs');
  fs.copyFileSync(new URL('./patch-openclaw-minimatch.mjs', import.meta.url), script);
  const consumer = join(host, 'dist', hostConsumer);
  const installed = fs.readFileSync(hostConsumerURL, 'utf8');
  const match = hostVersion === '2026.12.4' ? 'e instanceof RegExp&&e.test(i)' : 'part instanceof RegExp && part.test(entry)';
  const replacement = hostVersion === '2026.12.4' ? 'e!==null&&typeof e===`object`&&typeof e.test===`function`&&e.test(i)' : 'part !== null && typeof part === "object" && typeof part.test === "function" && part.test(entry)';
  fs.writeFileSync(consumer, installed.replace(replacement, match));
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 2000 });
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(consumer, 'utf8'), installed);
  assert.equal(run().status, 0);
  fs.appendFileSync(consumer, '\n// upstream drift\n');
  const changed = fs.readFileSync(consumer, 'utf8');
  const rejected = run();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /consumer changed/);
  assert.equal(fs.readFileSync(consumer, 'utf8'), changed);
  const outside = join(root, 'outside-host');
  fs.renameSync(host, outside);
  fs.symlinkSync(outside, host, 'dir');
  assert.match(run().stderr, /outside this repository/);
});

test('patched npm installs, discovers and packs workspaces offline', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-workspace-compat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (path, value) => fs.writeFileSync(join(root, path), JSON.stringify(value));
  for (const name of ['a', 'b']) fs.mkdirSync(join(root, 'packages', name), { recursive: true });
  write('package.json', { name: 'fixture-root', private: true, workspaces: ['packages/*'] });
  write('packages/a/package.json', { name: 'fixture-a', version: '1.0.0' });
  write('packages/b/package.json', { name: 'fixture-b', version: '1.0.0', dependencies: { 'fixture-a': '^1.0.0' } });
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(npmRoot, 'bin/npm-cli.js'), ...args,
      '--offline', '--ignore-scripts', '--cache', join(root, 'cache'),
    ], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, HOME: root,
        NPM_CONFIG_USERCONFIG: join(root, 'user.npmrc'),
        NPM_CONFIG_GLOBALCONFIG: join(root, 'global.npmrc') },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  run('install', '--json');
  assert.deepEqual(Object.keys(run('pkg', 'get', 'name', '--workspaces', '--json')).sort(), ['fixture-a', 'fixture-b']);
  const packages = Object.values(run('pack', '--workspaces', '--json'));
  assert.deepEqual(packages.map(item => item.name).sort(), ['fixture-a', 'fixture-b']);
  const consumer = join(root, 'consumer');
  fs.mkdirSync(consumer);
  fs.writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'fixture-consumer', private: true }));
  run('install', '--prefix', consumer, join(root, 'fixture-a-1.0.0.tgz'), '--json');
  assert.equal(JSON.parse(fs.readFileSync(join(consumer, 'node_modules/fixture-a/package.json'), 'utf8')).name, 'fixture-a');
});


test('tar 8 consumers preserve package metadata, patch stripping and installed-package diffs', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-tar8-consumers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'node_modules', 'fixture');
  fs.mkdirSync(directory, { recursive: true });
  const manifest = { name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' },
    patchedDependencies: { fixture: 'fixture.patch' } };
  fs.writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest));
  fs.writeFileSync(join(directory, 'cli.js'), '#!/usr/bin/env node\n');
  const pacote = npmRequire('pacote');
  const Arborist = npmRequire('@npmcli/arborist');
  const archive = await pacote.tarball(directory, { Arborist, ignoreScripts: true });
  const tar = npmRequire('tar');
  let packedManifest;
  for await (const entry of tar.entries(archive)) {
    if (entry.path === 'package/package.json') packedManifest = JSON.parse(await entry.text());
  }
  assert.equal(packedManifest.patchedDependencies, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(directory, 'package.json'), 'utf8')), manifest);
  const { getContents } = npmRequire('./lib/utils/tar.js');
  const metadata = await getContents(manifest, archive);
  assert.ok(metadata.files.some(file => file.path === 'cli.js' && (file.mode & 0o111) === 0o111));
  assert.ok(metadata.entryCount >= 2);
  const diff = npmRequire('libnpmdiff');
  const other = join(root, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.1' }));
  fs.writeFileSync(join(other, 'cli.js'), '#!/usr/bin/env node\n// changed\n');
  const result = await diff([directory, other], { where: root, offline: true, ignoreScripts: true });
  assert.match(result, /changed/);
  assert.match(result, /cli\.js/);
});

test('node-gyp installs local headers with tar 8', { skip: process.platform === 'win32' }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-tar8-headers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'input');
  fs.mkdirSync(join(input, 'include', 'node'), { recursive: true });
  fs.writeFileSync(join(input, 'include', 'node', 'fixture.h'), '// fixture\n');
  const archive = join(root, 'headers.tgz');
  await npmRequire('tar').c({ cwd: root, file: archive, gzip: true }, ['input']);
  const install = npmRequire('node-gyp/lib/install.js');
  const gyp = { opts: { tarball: archive }, devDir: join(root, 'headers'),
    package: { installVersion: 11 }, commands: { remove: async () => {} } };
  await install(gyp, ['24.0.0']);
  assert.equal(fs.readFileSync(join(gyp.devDir, '24.0.0', 'include', 'node', 'fixture.h'), 'utf8'), '// fixture\n');
});


test('tar 8 supports staged package downloads and streamed header installation', { skip: process.platform === 'win32', timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-tar8-network-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(join(root, 'package'));
  fs.writeFileSync(join(root, 'package', 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  fs.mkdirSync(join(root, 'headers', 'include', 'node'), { recursive: true });
  fs.writeFileSync(join(root, 'headers', 'include', 'node', 'fixture.h'), '// fixture\n');
  const tar = npmRequire('tar');
  const collect = async input => {
    const chunks = [];
    for await (const chunk of input) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const packageArchive = await collect(tar.c({ cwd: root, gzip: true }, ['package']));
  // A valid uncompressed header archive with its final padding delayed.
  const headers = await collect(tar.c({ cwd: root }, ['headers']));
  const checksum = createHash('sha256').update(headers).digest('hex');
  const malformedHeaders = Buffer.from('invalid archive');
  const malformedChecksum = createHash('sha256').update(malformedHeaders).digest('hex');
  let wrongChecksum = false;
  let malformed = false;
  const server = createServer((req, res) => {
    if (req.url === '/v24.0.0/SHASUMS256.txt') res.end(`${malformed ? malformedChecksum : wrongChecksum ? '0'.repeat(64) : checksum}  node-v24.0.0-headers.tar.gz\n`);
    else if (req.url === '/v24.0.0/node-v24.0.0-headers.tar.gz') {
      if (malformed) { res.end(malformedHeaders); return; }
      res.write(headers.subarray(0, -8));
      setTimeout(() => res.end(headers.subarray(-8)), 100);
    }
    else if (req.url === '/-/stage/00000000-0000-4000-8000-000000000000/tarball') res.end(packageArchive);
    else { res.statusCode = 404; res.end(); }
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const registry = `http://127.0.0.1:${server.address().port}`;
  await promisify(execFile)(process.execPath, [join(npmRoot, 'bin/npm-cli.js'), 'stage', 'download',
    '00000000-0000-4000-8000-000000000000', '--registry', registry, '--cache', join(root, 'cache')],
  { cwd: root, timeout: 10000, env: { PATH: process.env.PATH, HOME: root } });
  assert.deepEqual(fs.readFileSync(join(root, 'fixture-1.0.0-00000000-0000-4000-8000-000000000000.tgz')), packageArchive);
  const gyp = { opts: { 'dist-url': registry }, devDir: join(root, 'installed-headers'),
    package: { installVersion: 11 }, commands: { remove: async () => {} } };
  await npmRequire('node-gyp/lib/install.js')(gyp, ['24.0.0']);
  assert.equal(fs.readFileSync(join(gyp.devDir, '24.0.0', 'include', 'node', 'fixture.h'), 'utf8'), '// fixture\n');
  wrongChecksum = true;
  await assert.rejects(npmRequire('node-gyp/lib/install.js')(gyp, ['24.0.0']), /checksum/);
  wrongChecksum = false;
  malformed = true;
  await assert.rejects(npmRequire('node-gyp/lib/install.js')(gyp, ['24.0.0']), { code: 'TAR_BAD_ARCHIVE' });
});


function fixtureDirFetcher(files, extraOptions = {}) {
  const path = npmRequire.resolve('pacote/lib/dir.js');
  const fromDir = createRequire(path);
  const module = { exports: {} };
  const requireFixture = name => name === 'npm-packlist' ? async () => files
    : name === './util/tar-create-options.js' ? manifest => ({ ...fromDir(name)(manifest), ...extraOptions })
    : fromDir(name);
  runInNewContext(`(function(require, module, exports) {${fs.readFileSync(path, 'utf8')}\n})`, { Buffer })(requireFixture, module, module.exports);
  return module.exports;
}

test('pacote preserves executable bins with bigint stats and stripped manifests', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-bin-bigint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(join(root, 'cli.js'), '#!/usr/bin/env node\n', { mode: 0o644 });
  for (const patched of [false, true]) {
    fs.writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0',
      bin: { fixture: 'cli.js' }, ...(patched ? { patchedDependencies: {} } : {}) }));
    const DirFetcher = fixtureDirFetcher(['package.json', 'cli.js'], { bigint: true });
    const archive = await new DirFetcher(root, { tree: {}, ignoreScripts: true }).tarball();
    let binMode;
    for await (const entry of npmRequire('tar').entries(archive)) {
      if (entry.path === 'package/cli.js') binMode = entry.mode;
    }
    assert.equal(binMode & 0o111, 0o111, `executable bits with patchedDependencies=${patched}`);
  }
});

test('pacote isolates stripped manifests from hard links in either pack order', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-manifest-hardlink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = JSON.stringify({ name: 'fixture', version: '1.0.0', patchedDependencies: { fixture: 'fixture.patch' } });
  fs.writeFileSync(join(root, 'package.json'), original);
  fs.linkSync(join(root, 'package.json'), join(root, 'copy.json'));
  for (const files of [['package.json', 'copy.json'], ['copy.json', 'package.json']]) {
    const DirFetcher = fixtureDirFetcher(files);
    const archive = await new DirFetcher(root, { tree: {}, ignoreScripts: true }).tarball();
    const members = new Map();
    for await (const entry of npmRequire('tar').entries(archive)) {
      members.set(entry.path, { type: entry.type, content: await entry.text() });
    }
    assert.equal(members.get('package/package.json').type, 'File');
    assert.equal(JSON.parse(members.get('package/package.json').content).patchedDependencies, undefined);
    assert.deepEqual(members.get('package/copy.json'), { type: 'File', content: original });
    assert.equal(fs.readFileSync(join(root, 'package.json'), 'utf8'), original);
  }
});


test('pacote rejects delayed integrity failures after the tar end marker', { timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-integrity-eof-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(join(root, 'package'));
  fs.writeFileSync(join(root, 'package', 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  const chunks = [];
  for await (const chunk of npmRequire('tar').c({ cwd: root }, ['package'])) chunks.push(chunk);
  const archive = Buffer.concat(chunks);
  const padding = Buffer.alloc(1024);
  let finishedResponses = 0;
  const server = createServer((req, res) => {
    res.write(archive);
    setTimeout(() => { finishedResponses++; res.end(padding); }, 100);
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/fixture.tgz`;
  const opts = { cache: join(root, 'cache'), preferOnline: true, fetchRetries: 0 };
  const integrity = data => 'sha512-' + createHash('sha512').update(data).digest('base64');
  await assert.rejects(npmRequire('pacote').extract(url, join(root, 'invalid'), {
    ...opts, integrity: integrity(Buffer.from('different fixture')),
  }), { code: 'EINTEGRITY' });
  const before = finishedResponses;
  const expected = integrity(Buffer.concat([archive, padding]));
  const result = await npmRequire('pacote').extract(url, join(root, 'valid'), { ...opts, integrity: expected });
  assert.ok(finishedResponses > before, 'extraction must await HTTP EOF and cache completion');
  assert.equal(result.integrity, expected);
});
