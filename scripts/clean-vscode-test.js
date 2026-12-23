'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const cache = path.resolve(__dirname, '..', '.vscode-test');
const stable = /^vscode-(win32-(?:x64|arm64)-archive|linux-(?:x64|arm64|armhf)|darwin(?:-arm64)?)-(\d+\.\d+\.\d+)$/;

function isInstall(dir, platform) {
  const executable = platform.startsWith('win32')
    ? 'Code.exe'
    : platform.startsWith('darwin')
      ? 'Visual Studio Code.app/Contents/MacOS/Electron'
      : 'code';
  return (
    fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() &&
    fs.realpathSync(dir) === dir &&
    ['is-complete', executable].every((file) => fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile())
  );
}

function runningExecutables() {
  // Linux ps "comm" only reports a short process name.
  if (process.platform === 'linux') {
    const paths = [];
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      try {
        paths.push(fs.readlinkSync(`/proc/${pid}/exe`));
      } catch (error) {
        // Processes can exit during the scan or belong to another user.
        if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    }
    return paths;
  }
  const output =
    process.platform === 'win32'
      ? execFileSync('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Process -Name Code*).Path',
        ])
      : execFileSync('ps', ['-axww', '-o', 'comm=']);
  return output.toString().split(/\r?\n/).filter(path.isAbsolute);
}

function clean(dryRun) {
  if (!fs.existsSync(cache)) return;
  if (!fs.lstatSync(cache).isDirectory() || fs.realpathSync(cache) !== cache) {
    throw new Error('Refusing to clean a redirected .vscode-test directory');
  }

  const groups = new Map();
  for (const name of fs.readdirSync(cache)) {
    const match = stable.exec(name);
    if (!match) continue;
    const [, platform, version] = match;
    const dir = path.join(cache, name);
    if (!isInstall(dir, platform)) continue;
    if (!groups.has(platform)) groups.set(platform, []);
    groups.get(platform).push({ dir, version });
  }

  let running;
  for (const [platform, installs] of groups) {
    installs.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
    const [latest, ...older] = installs;
    console.log('Keep:', path.basename(latest.dir));
    for (const { dir } of older) {
      running ??= runningExecutables();
      if (running.some((exe) => isInside(dir, exe))) {
        console.log('In use:', path.basename(dir));
        continue;
      }
      if (!isInstall(latest.dir, platform) || !isInstall(dir, platform)) continue;
      if (!dryRun) fs.rmSync(dir, { recursive: true, maxRetries: 2 });
      console.log(dryRun ? 'Would remove:' : 'Removed:', path.basename(dir));
    }
  }
}

function isInside(dir, file) {
  const relative = path.relative(dir, file);
  return !path.isAbsolute(relative) && !relative.startsWith('..' + path.sep) && relative !== '..';
}

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(
    'Usage: npm run clean:vscode-test -- [--dry-run]\nKeep the newest complete stable desktop build per platform.',
  );
} else if (args.some((arg) => arg !== '--dry-run')) {
  console.error('Unknown option. Use -h for help.');
  process.exitCode = 1;
} else {
  try {
    clean(args.includes('--dry-run'));
  } catch (error) {
    console.warn('VS Code test cache cleanup failed:', error.message);
    // A locked cache must not turn passing desktop tests into a failure.
    if (process.env.npm_lifecycle_event !== 'posttest:desktop') process.exitCode = 1;
  }
}
