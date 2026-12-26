import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  'bahan',
  'scratch',
  'dist',
  'releases',
  'out',
  'tools',
  'runtime'
]);

const CHECK_EXTS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.html',
  '.css',
  '.md',
  '.json',
  '.ps1',
  '.yml',
  '.yaml'
]);

const EMOJI_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;

function walk(dir, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, results);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (CHECK_EXTS.has(ext) && entry.name !== 'pnpm-lock.yaml') {
        results.push(fullPath);
      }
    }
  }
  return results;
}

const files = walk(ROOT);
const violations = [];

for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (EMOJI_RE.test(lines[i])) {
      const rel = path.relative(ROOT, file);
      violations.push(`${rel}:${i + 1}`);
    }
  }
}

if (violations.length > 0) {
  console.error(`[EMOJI_ERROR] Found ${violations.length} line(s) containing native emoji:`);
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`[EMOJI_OK] Scanned ${files.length} file(s); 0 native emoji found.`);
