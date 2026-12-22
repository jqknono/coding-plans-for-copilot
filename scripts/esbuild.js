const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');

function collectFilesWithSuffix(rootDir, suffix) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const results = [];
  const pending = [rootDir];
  while (pending.length > 0) {
    const currentPath = pending.pop();
    for (const entry of fs.readdirSync(currentPath, { withFileTypes: true })) {
      const entryPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }

      if (entry.isFile() && entryPath.endsWith(suffix)) {
        results.push(entryPath);
      }
    }
  }

  return results.sort();
}

// The caller owns the output directory. A staged VSIX build leaves out/ intact.
async function build({ outDir, production, watch = false }) {
  const nodeEntries = ['src/extension.node.ts'];
  if (!production) {
    nodeEntries.push('src/test/runTest.ts', ...collectFilesWithSuffix(path.join(repoRoot, 'src', 'test'), '.test.ts'));
  }
  const common = {
    absWorkingDir: repoRoot,
    bundle: true,
    format: 'cjs',
    outdir: outDir,
    outbase: 'src',
    external: ['vscode'],
    sourcemap: !production,
    minify: production,
    sourcesContent: false,
    logLevel: 'info',
  };
  const options = [
    { ...common, entryPoints: nodeEntries, platform: 'node', target: 'node18' },
    { ...common, entryPoints: ['src/extension.web.ts'], platform: 'browser', target: 'es2020' },
  ];
  if (watch) {
    const contexts = await Promise.all(options.map((config) => esbuild.context(config)));
    await Promise.all(contexts.map((context) => context.watch()));
    console.log('esbuild node and web watches started');
    return;
  }
  // Don't let a failed build trigger stage cleanup while its sibling still writes.
  const results = await Promise.allSettled(options.map((config) => esbuild.build(config)));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) { throw failure.reason; }
}

async function main() {
  if (process.argv.includes('-h') || process.argv.includes('--help')) {
    console.log('Usage: node ./scripts/esbuild.js [--production] [--watch]');
    console.log('Builds Node.js and Web into out/. Only development builds include tests.');
    return;
  }
  const outDir = path.join(repoRoot, 'out');
  const watch = process.argv.includes('--watch');
  if (!watch) { fs.rmSync(outDir, { recursive: true, force: true }); }
  await build({ outDir, production: process.argv.includes('--production'), watch });
}

module.exports = { build };
if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
