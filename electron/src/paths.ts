// Pure path resolution helpers for dev and packaged Electron layouts.
// Kept free of Electron imports so node:test can verify compiled dist/paths.js directly.

import fs from 'node:fs';
import path from 'node:path';

export interface ResolveFrontendDirOptions {
  baseDir: string;
  isPackaged: boolean;
  appPath?: string;
}

export interface ResolveExtraResourcesDirOptions {
  baseDir: string;
  isPackaged: boolean;
  resourcesPath?: string;
}

export interface ResolveIconPathOptions {
  baseDir: string;
  resourcesPath?: string;
}

export interface ResolveAppDataLayoutOptions {
  isPackaged: boolean;
  env?: NodeJS.ProcessEnv;
  fallbackBaseDir?: string;
  appDataDir?: string;
  hasExplicitUserDataArg?: boolean;
}

export interface AppDataLayout {
  mode: 'override' | 'packaged' | 'dev';
  dataDir: string;
  userDataDir: string;
  sessionDataDir: string;
  legacyUserDataDir: string | null;
  shouldApplyUserDataPath: boolean;
}

export interface MigrateLegacyUserDataOptions {
  legacyDir: string;
  targetDir: string;
}

export interface MigrateLegacyUserDataResult {
  migrated: boolean;
  reason: 'missing-legacy' | 'already-initialized' | 'same-dir' | 'copied' | 'error';
  copiedEntries: number;
  skippedEntries: string[];
  error?: string;
}

export const LEGACY_MIGRATION_MARKER = '.migrated-from-legacy';

const TRANSIENT_LOCK_FILES = new Set([
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile'
]);

function hasIndexHtml(dir: string): boolean {
  if (!dir) {
    return false;
  }
  try {
    return fs.statSync(path.join(dir, 'index.html')).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dir: string): boolean {
  if (!dir) {
    return false;
  }
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath: string): boolean {
  if (!filePath) {
    return false;
  }
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the frontend directory containing `index.html`.
 * In packaged mode (`app.isPackaged === true`), prefer `<appPath>/frontend` inside ASAR.
 * In dev mode (`__dirname` = `electron/dist`), prefer `<repoRoot>/frontend` (`../../frontend`).
 */
export function resolveFrontendDir(opts: ResolveFrontendDirOptions): string {
  if (opts.isPackaged) {
    const candidates = [
      opts.appPath ? path.join(opts.appPath, 'frontend') : '',
      path.resolve(opts.baseDir, '..', 'frontend')
    ];
    return (
      candidates.find(hasIndexHtml) ??
      path.join(opts.appPath || path.resolve(opts.baseDir, '..'), 'frontend')
    );
  }

  const candidates = [
    path.resolve(opts.baseDir, '..', '..', 'frontend'),
    path.resolve(opts.baseDir, '..', 'frontend')
  ];
  return candidates.find(hasIndexHtml) ?? path.resolve(opts.baseDir, '..', '..', 'frontend');
}

/**
 * Resolve the resources directory containing `tools/` (and optional bundled assets).
 * In packaged mode, return `resourcesPath` directly.
 * In dev mode, prefer `electron/resources` where `scripts/fetch-wireproxy.mjs` installs binaries.
 */
export function resolveExtraResourcesDir(
  opts: ResolveExtraResourcesDirOptions
): string | undefined {
  if (opts.isPackaged) {
    return opts.resourcesPath || undefined;
  }

  const candidates = [
    path.resolve(opts.baseDir, '..', 'resources'),
    path.resolve(opts.baseDir, '..', '..', 'resources'),
    opts.resourcesPath || ''
  ].filter(Boolean);

  const withTools = candidates.find((dir) => isDirectory(path.join(dir, 'tools')));
  if (withTools) {
    return withTools;
  }

  const existing = candidates.find(isDirectory);
  if (existing) {
    return existing;
  }

  return opts.resourcesPath || undefined;
}

/**
 * Resolve the application window icon path across packaged and dev layouts.
 */
export function resolveIconPath(opts: ResolveIconPathOptions): string | undefined {
  const candidates = [
    opts.resourcesPath ? path.join(opts.resourcesPath, 'icons', 'app.ico') : '',
    path.resolve(opts.baseDir, '..', '..', 'resources', 'icons', 'app.ico'),
    path.resolve(opts.baseDir, '..', 'resources', 'icons', 'app.ico')
  ];
  return candidates.find(isFile);
}

/**
 * Resolve ordered system tray icon candidates (`app.ico` first, `app.png` fallback).
 */
export function resolveTrayIconCandidates(opts: ResolveIconPathOptions): string[] {
  const candidates = [
    opts.resourcesPath ? path.join(opts.resourcesPath, 'icons', 'app.ico') : '',
    path.resolve(opts.baseDir, '..', '..', 'resources', 'icons', 'app.ico'),
    path.resolve(opts.baseDir, '..', 'resources', 'icons', 'app.ico'),
    opts.resourcesPath ? path.join(opts.resourcesPath, 'icons', 'app.png') : '',
    path.resolve(opts.baseDir, '..', '..', 'resources', 'icons', 'app.png'),
    path.resolve(opts.baseDir, '..', 'resources', 'icons', 'app.png')
  ];
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const normalized = path.resolve(candidate).toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    if (isFile(candidate)) {
      seen.add(normalized);
      existing.push(candidate);
    }
  }
  return existing;
}

/**
 * Resolve unified data, userData, and sessionData directories across override,
 * packaged, and dev runs.
 *
 * - `RJ_MUSMUL_DATA_DIR` override -> `<override>` and `<override>/user-data`
 * - Packaged -> `%LOCALAPPDATA%\.rjmusmul` and `%LOCALAPPDATA%\.rjmusmul\electron-session`
 * - Dev -> `%LOCALAPPDATA%\.rjmusmul\dev` and `%LOCALAPPDATA%\.rjmusmul\electron-session-dev`
 *   (keeps dev DPAPI `os_crypt` Local State and vault.json isolated from packaged builds).
 */
export function resolveAppDataLayout(opts: ResolveAppDataLayoutOptions): AppDataLayout {
  const env = opts.env ?? process.env;
  const shouldApplyUserDataPath = !opts.hasExplicitUserDataArg;
  const override = (env.RJ_MUSMUL_DATA_DIR || '').trim();
  if (override) {
    const dataDir = path.resolve(override);
    const userDataDir = path.join(dataDir, 'user-data');
    return {
      mode: 'override',
      dataDir,
      userDataDir,
      sessionDataDir: userDataDir,
      legacyUserDataDir: null,
      shouldApplyUserDataPath
    };
  }

  const localBase = (env.LOCALAPPDATA || '').trim() || (opts.fallbackBaseDir || '').trim();
  const rootDir = path.join(localBase, '.rjmusmul');

  if (opts.isPackaged) {
    const userDataDir = path.join(rootDir, 'electron-session');
    const appDataBase = (env.APPDATA || '').trim() || (opts.appDataDir || '').trim();
    const legacyUserDataDir = appDataBase
      ? path.join(appDataBase, '@rj-musmul', 'electron')
      : null;
    return {
      mode: 'packaged',
      dataDir: rootDir,
      userDataDir,
      sessionDataDir: userDataDir,
      legacyUserDataDir,
      shouldApplyUserDataPath
    };
  }

  const devUserDataDir = path.join(rootDir, 'electron-session-dev');
  return {
    mode: 'dev',
    dataDir: path.join(rootDir, 'dev'),
    userDataDir: devUserDataDir,
    sessionDataDir: devUserDataDir,
    legacyUserDataDir: null,
    shouldApplyUserDataPath
  };
}

/**
 * One-time non-destructive copy of legacy packaged Electron userData into the
 * unified session directory. Never deletes the legacy directory.
 */
export function migrateLegacyUserDataIfNeeded(
  opts: MigrateLegacyUserDataOptions
): MigrateLegacyUserDataResult {
  const legacyDir = path.resolve(opts.legacyDir);
  const targetDir = path.resolve(opts.targetDir);

  if (legacyDir.toLowerCase() === targetDir.toLowerCase()) {
    return {
      migrated: false,
      reason: 'same-dir',
      copiedEntries: 0,
      skippedEntries: []
    };
  }

  if (!isDirectory(legacyDir)) {
    return {
      migrated: false,
      reason: 'missing-legacy',
      copiedEntries: 0,
      skippedEntries: []
    };
  }

  const alreadyInitialized =
    isFile(path.join(targetDir, LEGACY_MIGRATION_MARKER)) ||
    isFile(path.join(targetDir, 'Local State')) ||
    isDirectory(path.join(targetDir, 'Partitions'));
  if (alreadyInitialized) {
    return {
      migrated: false,
      reason: 'already-initialized',
      copiedEntries: 0,
      skippedEntries: []
    };
  }

  let copiedEntries = 0;
  const skippedEntries: string[] = [];
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const entries = fs.readdirSync(legacyDir, { withFileTypes: true });
    for (const entry of entries) {
      if (TRANSIENT_LOCK_FILES.has(entry.name)) {
        skippedEntries.push(entry.name);
        continue;
      }
      const srcPath = path.join(legacyDir, entry.name);
      const dstPath = path.join(targetDir, entry.name);
      try {
        fs.cpSync(srcPath, dstPath, {
          recursive: true,
          force: false,
          errorOnExist: false
        });
        copiedEntries += 1;
      } catch {
        skippedEntries.push(entry.name);
      }
    }

    const markerPath = path.join(targetDir, LEGACY_MIGRATION_MARKER);
    fs.writeFileSync(
      markerPath,
      JSON.stringify(
        {
          migratedAt: new Date().toISOString(),
          from: legacyDir,
          copiedEntries,
          skippedEntries
        },
        null,
        2
      ),
      'utf8'
    );

    return {
      migrated: true,
      reason: 'copied',
      copiedEntries,
      skippedEntries
    };
  } catch (err) {
    return {
      migrated: false,
      reason: 'error',
      copiedEntries,
      skippedEntries,
      error: String((err as Error)?.message ?? err)
    };
  }
}
