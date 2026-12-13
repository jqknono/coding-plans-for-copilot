'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');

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
const expectedVsixFileSet = [...expectedVsixFiles].sort();
const VSCE_LIST_TIMEOUT_MS = 120_000;
const VSCE_PROGRESS_INTERVAL_MS = 5_000;
let vsceListRun = 0;

function resolveVsceCli() {
  try {
    return require.resolve('@vscode/vsce/vsce');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`无法解析本地 @vscode/vsce CLI，请先安装开发依赖：${detail}`);
  }
}

async function listVsixFiles() {
  const run = ++vsceListRun;
  const command = process.execPath;
  const args = [resolveVsceCli(), 'ls'];
  const startedAt = Date.now();
  console.log(`[test:vsix] 步骤 ${run}/2：正在读取 VSIX 文件清单…`);

  const child = spawn(command, args, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: VSCE_LIST_TIMEOUT_MS,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    process.stderr.write(chunk);
  });

  const progress = setInterval(() => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    console.log(`[test:vsix] 步骤 ${run}/2：仍在执行 @vscode/vsce ls（${seconds}s）…`);
  }, VSCE_PROGRESS_INTERVAL_MS);
  progress.unref();

  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  }).finally(() => clearInterval(progress));

  const elapsedMs = Date.now() - startedAt;
  assert.equal(
    result.code,
    0,
    `@vscode/vsce ls 失败（耗时 ${elapsedMs}ms，signal=${result.signal ?? 'none'}）\n${stderr || stdout}`,
  );

  const files = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/\\/g, '/'));
  console.log(`[test:vsix] 步骤 ${run}/2：完成，共 ${files.length} 个文件，耗时 ${elapsedMs}ms。`);
  return files;
}

test('VSIX package only includes explicitly allowed files', async () => {
  const files = await listVsixFiles();

  assert.deepEqual([...files].sort(), expectedVsixFileSet);
});

test('web extension entry is declared and contains no Node runtime imports', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const webBundle = fs.readFileSync(path.join(repoRoot, 'out', 'extension.web.js'), 'utf8');
  const requiredModules = Array.from(webBundle.matchAll(/require\(["']([^"']+)["']\)/g), (match) => match[1]);

  assert.equal(manifest.main, './out/extension.node.js');
  assert.equal(manifest.browser, './out/extension.web.js');
  assert.deepEqual([...new Set(requiredModules)], ['vscode']);
});

test('VSIX package ignores new files unless they are allowlisted', async () => {
  const canaryPath = path.join(repoRoot, 'vsix-unlisted-canary.txt');
  fs.writeFileSync(canaryPath, 'This file must never be packaged.\n');

  try {
    const files = await listVsixFiles();
    assert.equal(files.includes('vsix-unlisted-canary.txt'), false);
    assert.deepEqual([...files].sort(), expectedVsixFileSet);
  } finally {
    fs.rmSync(canaryPath, { force: true });
  }
});
