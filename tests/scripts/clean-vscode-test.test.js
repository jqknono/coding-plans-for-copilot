'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-clean-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, '.vscode-test');
  const script = path.join(root, 'scripts', 'clean-vscode-test.js');
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(require.resolve('../../scripts/clean-vscode-test.js'), script);
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
  return { root, cache, run };
}

function install(cache, name) {
  const dir = path.join(cache, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'is-complete'), '');
  fs.writeFileSync(path.join(dir, 'Code.exe'), '');
  return dir;
}

test('keeps the newest complete stable build per platform and ignores unrelated entries', (t) => {
  const { root, cache, run } = fixture(t);
  run(); // No downloads yet.
  const prefix = 'vscode-win32-x64-archive-';
  const old = install(cache, prefix + '1.9.9');
  install(cache, prefix + '1.10.0');
  install(cache, 'vscode-win32-arm64-archive-1.5.0');
  install(cache, prefix + '1.1.1-insider');
  install(cache, 'user-data');
  install(cache, 'extensions');
  fs.unlinkSync(path.join(install(cache, prefix + '1.11.0'), 'is-complete'));
  fs.unlinkSync(path.join(install(cache, prefix + '1.12.0'), 'Code.exe'));
  const outside = install(root, 'outside');
  fs.symlinkSync(outside, path.join(cache, prefix + '1.20.0'), 'junction');
  const before = fs.readdirSync(cache);
  assert.match(run('-h'), /--dry-run/);
  assert.match(run('--dry-run'), /Would remove: vscode-win32-x64-archive-1\.9\.9/);
  assert.deepEqual(fs.readdirSync(cache), before);
  run();
  assert.deepEqual(
    fs.readdirSync(cache),
    before.filter((name) => name !== path.basename(old)),
  );
  assert.ok(fs.existsSync(path.join(outside, 'Code.exe')));
  assert.doesNotMatch(run(), /Removed:/);
});

test('refuses to follow a redirected cache root', (t) => {
  const { root, cache, run } = fixture(t);
  const outside = path.join(root, 'outside');
  const old = install(outside, 'vscode-win32-x64-archive-1.1.0');
  install(outside, 'vscode-win32-x64-archive-1.2.0');
  fs.symlinkSync(outside, cache, 'junction');
  assert.throws(() => run(), /Refusing to clean/);
  assert.ok(fs.existsSync(old));
});
