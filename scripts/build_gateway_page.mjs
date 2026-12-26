import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const entry = path.join(repoRoot, 'electron', 'src', 'gateway', 'gatewayPage.ts');
const outfile = path.join(repoRoot, 'electron', 'dist', 'page', 'gatewayPage.iife.js');

const esbuild = require(path.join(repoRoot, 'electron', 'node_modules', 'esbuild'));

async function main() {
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
  });

  if (!fs.existsSync(outfile)) {
    throw new Error(`Expected output bundle missing: ${outfile}`);
  }
  const contents = fs.readFileSync(outfile, 'utf8');
  if (contents.trim().length === 0) {
    throw new Error(`Output bundle is empty: ${outfile}`);
  }
  if (!contents.includes('__msg')) {
    throw new Error(`Output bundle does not contain "__msg": ${outfile}`);
  }
  if (/\brequire\s*\(/.test(contents)) {
    throw new Error(`Output bundle unexpectedly contains Node require( calls: ${outfile}`);
  }

  console.log(`Built ${path.relative(repoRoot, outfile)} (${Buffer.byteLength(contents, 'utf8')} bytes, esbuild ${esbuild.version})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
