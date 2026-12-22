'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withStage, buildStage, verifyStage, vsceCommand } = require('../../scripts/package-vsix');

const repoRoot = path.resolve(__dirname, '..', '..');
const expectedVsixFiles = [
  'README.md',
  'package.nls.zh-cn.json',
  'package.nls.json',
  'package.json',
  'LICENSE',
  'out/extension.node.js',
  'out/extension.web.js',
  'assets/icon.png',
];

test('isolated production build: one VSCE list checks both the allowlist and unlisted files', async (t) => {
  const vsce = require('@vscode/vsce');
  const listFiles = t.mock.method(vsce, 'listFiles');
  const original = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
  const stage = await withStage(async (cwd) => {
    assert.notEqual(cwd, repoRoot);
    await buildStage(cwd);
    assert.deepEqual(fs.readdirSync(path.join(cwd, 'out')).sort(), ['extension.node.js', 'extension.web.js']);
    const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    assert.equal(manifest.scripts['vscode:prepublish'], undefined);
    assert.equal(manifest.version, JSON.parse(original).version);
    const ignore = fs.readFileSync(path.join(cwd, '.vscodeignore'), 'utf8');
    const includes = ignore.split(/\r?\n/).filter((line) => line.startsWith('!')).map((line) => line.slice(1));
    assert.deepEqual(includes.sort(), expectedVsixFiles.slice().sort());

    // Verify an extra nested runtime file cannot leak even if the build starts emitting it.
    fs.writeFileSync(path.join(cwd, 'out', 'unexpected.js'), '/* not an entry */');
    assert.deepEqual(await verifyStage(cwd), expectedVsixFiles.slice().sort());
    assert.equal(listFiles.mock.callCount(), 1);
    assert.deepEqual(listFiles.mock.calls[0].arguments, [{ cwd, packageManager: vsce.PackageManager.None }]);
    for (const name of ['vsix-unlisted-canary.txt', 'out/vsix-unlisted-canary.txt']) {
      assert.equal(fs.existsSync(path.join(cwd, name)), false);
    }
    return cwd;
  });
  assert.equal(fs.existsSync(stage), false);
  assert.equal(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'), original);
});

test('unbundled runtime dependencies fail before packaging and the failed stage is removed', async () => {
  let stage;
  await assert.rejects(withStage(async (cwd) => {
    stage = cwd;
    fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(cwd, 'package.json'));
    fs.mkdirSync(path.join(cwd, 'out'));
    const node = path.join(cwd, 'out', 'extension.node.js');
    const web = path.join(cwd, 'out', 'extension.web.js');
    fs.writeFileSync(node, 'require("vscode"); require("node:fs");');
    fs.writeFileSync(web, 'require("vscode"); require("node:fs");');
    await assert.rejects(verifyStage(cwd), /Unbundled import.*node:fs/);
    fs.appendFileSync(node, '\nrequire("axios");');
    await verifyStage(cwd);
  }), /Unbundled import.*axios/);
  assert.equal(fs.existsSync(stage), false);
});

test('VSIX output is anchored to the project; pre-release and target flags are preserved', () => {
  const file = 'output/tmp/an extension.vsix';
  const absolute = path.join(repoRoot, file);
  const prefix = ['package', '--no-dependencies'];
  const packageArgs = (args) => vsceCommand('package', args).args;
  assert.deepEqual(vsceCommand('package', []), { stage: true, args: [...prefix, '--out', repoRoot] });
  assert.deepEqual(packageArgs(['--pre-release', '--out', file]), [...prefix, '--pre-release', '--out', absolute]);
  assert.deepEqual(packageArgs(['--out=' + file]), [...prefix, '--out', absolute]);
  assert.deepEqual(packageArgs(['-o', absolute, '--target', 'win32-x64']), [...prefix, '--out', absolute, '--target', 'win32-x64']);
  assert.throws(() => packageArgs(['--out']), /Expected a path/);
  assert.throws(() => packageArgs(['--out', file, '-o', file]), /only once/);
  for (const option of ['--dependencies', '--ignoreFile=other', '--allow-package-all-secrets', '--allow-package-env-file']) {
    assert.throws(() => packageArgs([option]), /Cannot override/);
  }
});

test('Marketplace command stages source builds but reuses an existing VSIX without rebuilding', () => {
  assert.deepEqual(vsceCommand('publish', ['--pre-release']), {
    stage: true, args: ['publish', '--no-dependencies', '--pre-release'],
  });
  for (const args of [['--packagePath', 'release.vsix', '--skip-duplicate'], ['-i', 'release.vsix']]) {
    assert.deepEqual(vsceCommand('publish', args), { stage: false, args: ['publish', ...args] });
  }
});
