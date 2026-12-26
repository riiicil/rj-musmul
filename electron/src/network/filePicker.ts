// Safe text-file reader for OS open-file pickers (.conf, SSH private keys).
// Reads file contents strictly in the Main Process and never returns absolute
// filesystem paths or directory locations to the renderer.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { sanitizeName } from './wgconf';

export const MAX_PICKED_TEXT_BYTES = 64 * 1024;

export interface PickedTextFile {
  fileName: string;
  suggestedLabel: string;
  content: string;
}

export function readPickedTextFile(
  filePath: string,
  opts?: { maxBytes?: number }
): PickedTextFile {
  const maxBytes = opts?.maxBytes ?? MAX_PICKED_TEXT_BYTES;
  const resolved = String(filePath ?? '').trim();
  if (!resolved) {
    throw new Error('No file was selected.');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error('Selected file could not be accessed.');
  }
  if (!stat.isFile()) {
    throw new Error('Selected path is not a regular file.');
  }
  if (stat.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (stat.size > maxBytes) {
    throw new Error(`Selected file exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`);
  }

  const buf = fs.readFileSync(resolved);
  if (buf.length <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (buf.length > maxBytes) {
    throw new Error(`Selected file exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`);
  }
  if (buf.includes(0)) {
    throw new Error('Selected file appears to be binary rather than plain text.');
  }

  const fileName = path.basename(resolved);
  const stem = path.basename(resolved, path.extname(resolved));
  const cleaned = sanitizeName(stem, 'Imported Profile');
  return {
    fileName,
    suggestedLabel: cleaned,
    content: buf.toString('utf8')
  };
}
