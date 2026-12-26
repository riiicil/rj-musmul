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
