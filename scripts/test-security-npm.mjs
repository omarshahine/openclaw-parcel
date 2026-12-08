import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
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

test('vendored cross-spawn resolves its complete dependency tree in isolation', t => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'npm-spawn-isolated-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = new URL('../vendor/npm-12.2.1-security.20261208.tgz', import.meta.url);
  const extracted = spawnSync('tar', ['-xzf', archive.pathname, '-C', root], { encoding: 'utf8' });
  assert.equal(extracted.status, 0, extracted.stderr);
  const script = `
    const assert = require('node:assert/strict');
    const {createRequire} = require('node:module');
    const r = createRequire(process.argv[1]);
    const visit = (from, name) => {
      const manifest = from.resolve(name + '/package.json');
      assert.ok(manifest.startsWith(process.argv[2] + require('node:path').sep));
      const pkg = from(manifest);
      const local = createRequire(manifest);
      for (const [dependency, range] of Object.entries(pkg.dependencies || {})) {
        const child = visit(local, dependency);
        assert.ok(r('semver').satisfies(child.version, range), dependency + ' ' + range);
      }
      return pkg;
    };
    visit(r, 'cross-spawn');
    const result = r('cross-spawn').sync(process.execPath, ['-e', 'process.stdout.write("fixture")'], {encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'fixture');
  `;
  const result = spawnSync(process.execPath, ['-e', script, join(root, 'package/package.json'), root], {
    cwd: root, encoding: 'utf8', timeout: 5000, env: { ...process.env, NODE_PATH: '' },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('installed security bundle contains the pinned upstream fixes', () => {
  assert.equal(npmRequire('./package.json').version, '12.2.1+security.20261208');
  for (const [name, version] of Object.entries({
    'ip-address': '10.7.4', undici: '6.29.1', glob: '14.0.8',
    minimatch: '11.0.11', 'path-scurry': '3.0.0',
    '@isaacs/nonrecursive-glob-match': '1.1.0',
    tar: '7.5.24', 'cross-spawn': '7.1.2',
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
        for (const name of ['glob', 'minimatch', 'path-scurry', '@isaacs/nonrecursive-glob-match', 'tar', 'cross-spawn', 'brace-expansion', 'balanced-match']) {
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
  for (const literal of ['a*b', 'a?b', '[fixture]', '{a,b}']) {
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

test('patched bundled tar and spawn retain npm consumer APIs', async t => {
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
  const spawned = npmRequire('cross-spawn').sync(process.execPath, ['-e', 'process.stdout.write("fixture")'], { encoding: 'utf8' });
  assert.equal(spawned.status, 0, spawned.stderr);
  assert.equal(spawned.stdout, 'fixture');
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
