'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { isBuiltin } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { build } = require('./esbuild');

const repoRoot = path.resolve(__dirname, '..');
const resources = ['README.md', 'LICENSE', 'package.nls.json', 'package.nls.zh-cn.json', 'assets/icon.png'];
const expectedFiles = [...resources, 'package.json', 'out/extension.node.js', 'out/extension.web.js'].sort();

// VSCE applies .vscodeignore *after* walking the tree. Never point it at the
// working copy (which can contain multiple full VS Code test installations).
async function withStage(action) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-plans-vsix-'));
  try {
    return await action(cwd);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function buildStage(cwd) {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  // The staged bundles are already built. Keep the root hook for direct vsce invocations.
  delete manifest.scripts['vscode:prepublish'];
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify(manifest, null, 4) + '\n');
  for (const file of [...resources, '.vscodeignore']) {
    const dest = path.join(cwd, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, file), dest);
  }
  await build({ outDir: path.join(cwd, 'out'), production: true });
}

function verifyEntry(cwd, entry, allowBuiltins) {
  const source = fs.readFileSync(path.join(cwd, entry), 'utf8');
  const imports = new Set(Array.from(source.matchAll(/\b(?:require|import)\(["']([^"']+)["']\)/g), (match) => match[1]));
  assert.ok(imports.has('vscode'), `Missing VS Code host import in ${entry}`);
  for (const name of imports) {
    assert.ok(name === 'vscode' || (allowBuiltins && isBuiltin(name)), `Unbundled import in ${entry}: ${name}`);
  }
}

async function verifyStage(cwd) {
  const { listFiles, PackageManager } = require('@vscode/vsce');
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  assert.equal(manifest.main, './out/extension.node.js');
  assert.equal(manifest.browser, './out/extension.web.js');
  verifyEntry(cwd, manifest.main, true);
  verifyEntry(cwd, manifest.browser, false);

  // Check the actual allowlist and unexpected files in the same VSCE pass.
  const canaries = ['vsix-unlisted-canary.txt', 'out/vsix-unlisted-canary.txt'];
  try {
    for (const file of canaries) { fs.writeFileSync(path.join(cwd, file), 'Not for distribution.\n', { flag: 'wx' }); }
    const files = await listFiles({ cwd, packageManager: PackageManager.None });
    assert.deepEqual(files.sort(), expectedFiles, 'Unexpected VSIX file list; check .vscodeignore and staged resources');
    return files;
  } finally {
    for (const file of canaries) { fs.rmSync(path.join(cwd, file), { force: true }); }
  }
}

function vsceCommand(command, args) {
  if (command !== 'package' && command !== 'publish') { throw new Error('Expected package or publish. Use -h for help.'); }
  if (command === 'publish' && args.some((arg) => /^--packagePath(?:=|$)|^-i/.test(arg))) {
    // Existing VSIX files need neither a new build nor a change of working directory.
    return { stage: false, args: [command, ...args] };
  }

  const result = [command, '--no-dependencies'];
  let output;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--' || arg === '--dependencies' || arg.startsWith('--allow-package-') || /^--ignoreFile(?:=|$)/.test(arg)) {
      throw new Error('Cannot override dependency, file or secret checks for an isolated VSIX.');
    }
    if (command === 'package' && (/^--out(?:=|$)/.test(arg) || arg.startsWith('-o'))) {
      if (output !== undefined) { throw new Error('Specify --out only once.'); }
      output = arg === '-o' || arg === '--out' ? args[++i] : arg.replace(/^(?:--out=|-o)/, '');
      if (!output || output.startsWith('-')) { throw new Error('Expected a path after --out'); }
      result.push('--out', path.resolve(repoRoot, output));
    } else {
      result.push(arg);
    }
  }
  // Passing a directory lets VSCE choose its usual name, including --target.
  if (command === 'package' && !output) { result.push('--out', repoRoot); }
  return { stage: true, args: result };
}

function runVsce(cwd, args) {
  const cli = require.resolve('@vscode/vsce/vsce');
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' });
  if (result.error) { throw result.error; }
  if (result.status !== 0) { throw new Error(`vsce ${args[0]} failed (${result.signal ?? result.status})`); }
}

async function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log('Usage: node scripts/package-vsix.js package [--pre-release] [-o, --out <path>] [vsce package options]');
    console.log('       node scripts/package-vsix.js publish [--pre-release] [vsce publish options]');
    console.log('Builds and checks an isolated extension. Default output: <name>-<version>.vsix in the project root.');
    return;
  }
  const { stage, args } = vsceCommand(argv[0], argv.slice(1));
  if (!stage) { return runVsce(repoRoot, args); }
  await withStage(async (cwd) => {
    await buildStage(cwd);
    const files = await verifyStage(cwd);
    console.log(`[vsix] Verified ${files.length} files and both runtime bundles in the isolated build.`);
    runVsce(cwd, args);
  });
}

module.exports = { withStage, buildStage, verifyStage, vsceCommand };
if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
