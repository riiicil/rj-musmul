import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const checkOnly = process.argv.includes('--check');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const rootPkgPath = path.join(ROOT, 'package.json');
const rootPkg = readJson(rootPkgPath);
const targetVersion = rootPkg.version;

if (!targetVersion || typeof targetVersion !== 'string') {
  console.error('[VERSION_ERROR] Missing valid "version" in root package.json');
  process.exit(1);
}

const targets = [path.join(ROOT, 'electron', 'package.json')];
let drifted = false;

for (const targetPath of targets) {
  if (!fs.existsSync(targetPath)) {
    continue;
  }
  const pkg = readJson(targetPath);
  const rel = path.relative(ROOT, targetPath);
  if (pkg.version !== targetVersion) {
    if (checkOnly) {
      console.error(`[VERSION_DRIFT] ${rel} has "${pkg.version}", expected "${targetVersion}"`);
      drifted = true;
    } else {
      pkg.version = targetVersion;
      fs.writeFileSync(targetPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
      console.log(`[VERSION_SYNC] Updated ${rel} -> ${targetVersion}`);
    }
  }
}

if (drifted) {
  process.exit(1);
}

console.log(`[VERSION_OK] Canonical version ${targetVersion} verified.`);
