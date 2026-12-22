const { defineConfig } = require('@vscode/test-cli');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// onStartupFinished can activate the extension before the first Mocha test.
function desktop(native) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-plans-desktop-'));
  fs.mkdirSync(path.join(userData, 'User'));
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
    'coding-plans.vendors': [],
    ...(native ? { 'coding-plans.useNativeCustomEndpoint': true } : {}),
  }));
  process.once('exit', () => {
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* VS Code may still hold a lock. */ }
  });
  return {
    label: native ? 'desktop-native' : 'desktop',
    platform: 'desktop',
    files: 'out/test/suite/**/*.test.js',
    version: 'stable',
    extensionDevelopmentPath: __dirname,
    launchArgs: ['--disable-extensions', `--user-data-dir=${userData}`],
    env: { CODING_PLANS_TEST_MODE: native ? 'native' : 'extension' },
    mocha: {
      ui: 'tdd',
      timeout: 20000,
      color: true,
    },
  };
}

module.exports = defineConfig([desktop(false), desktop(true)]);
