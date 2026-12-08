// Keep the locked OpenClaw consumer compatible with the patched minimatch API.
// Only this repository's dependency tree is eligible; never patch a global host.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const hostPath = join(root, 'node_modules/openclaw');
try {
  lstatSync(hostPath);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.log('OpenClaw is not installed; compatibility patch is not needed');
  process.exit(0);
}
const host = realpathSync(hostPath);
assert.ok(host.startsWith(join(root, 'node_modules') + sep), 'Refusing to patch dependencies outside this repository');
const manifest = JSON.parse(readFileSync(join(host, 'package.json'), 'utf8'));
assert.equal(manifest.name, 'openclaw');
const consumers = {
  "2026.12.4": {"file": "systemd-service-files-B6q2UTl7.mjs", "before": "13435df44438b3bd184fb855d160e5609a90a23f97462a976aa1e507ee452e88", "after": "b23c2166bb8fb77358116c4c14ebcb768ef7e2e9513d2d515c7e4ef615a4eea7", "match": "e instanceof RegExp&&e.test(i)", "replacement": "e!==null&&typeof e===`object`&&typeof e.test===`function`&&e.test(i)"},
  '2026.10.5': { file: 'systemd-service-files-ByFWlfWV.mjs', before: 'accb93aaa00e4fa3aa177db9764f43e8a4cba9645691fc050d55abdcb32c69a5', after: 'e0b63894ca399c2bb7e00507448fba1fd463c30715faa16aa2836c7b0f543b34' },
  '2026.10.8': { file: 'systemd-service-files-Oe5CVeki.mjs', before: '66b20419a104fc6d2ad1d170ca3e316f66bbb27d10a1429a786e0330702bf735', after: 'd1822f22cfbce9266471f334e372f34baa866eb259d3e5adca0f3691ec75d23b' },
};
const consumer = consumers[manifest.version];
assert.ok(consumer, 'Review the compatibility patch when updating OpenClaw');
const target = join(host, 'dist', consumer.file);
assert.ok(lstatSync(target).isFile() && !lstatSync(target).isSymbolicLink(), 'Unexpected consumer file type');
const { before, after } = consumer;
const digest = value => createHash('sha256').update(value).digest('hex');
const source = readFileSync(target, 'utf8');
if (digest(source) === after) {
  console.log('OpenClaw minimatch compatibility patch already verified');
} else {
  assert.equal(digest(source), before, 'OpenClaw consumer changed; refusing an unreviewed patch');
  const patched = source.replace(consumer.match ?? 'part instanceof RegExp && part.test(entry)',
    consumer.replacement ?? 'part !== null && typeof part === "object" && typeof part.test === "function" && part.test(entry)');
  assert.equal(digest(patched), after);
  writeFileSync(target, patched);
  console.log('Applied verified OpenClaw minimatch compatibility patch');
}
