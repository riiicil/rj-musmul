// Content-addressed SHA-256 blob store for AI employee profile files.
// Stored under `<root>/<employeeId>/blobs/<sha256>`.
// Blobs are write-once; every read re-verifies the SHA-256 digest.
// Zero Electron imports.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHA_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^em_[A-Za-z0-9-]{1,64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export class BlobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlobError';
  }
}

export class BlobStore {
  constructor(private readonly root: string) {}

  employeeDir(employeeId: string): string {
    if (typeof employeeId !== 'string' || !ID_RE.test(employeeId)) {
      throw new BlobError('Invalid employee ID.');
    }
    return path.join(this.root, employeeId);
  }

  private blobDir(employeeId: string): string {
    return path.join(this.employeeDir(employeeId), 'blobs');
  }

  private file(employeeId: string, sha256: string): string {
    if (typeof sha256 !== 'string' || !SHA_RE.test(sha256)) {
      throw new BlobError('Invalid blob hash.');
    }
    return path.join(this.blobDir(employeeId), sha256);
  }

  has(employeeId: string, sha256: string): boolean {
    return fs.existsSync(this.file(employeeId, sha256));
  }

  put(employeeId: string, bytes: Uint8Array): { sha256: string; size: number } {
    const sha256 = sha256Hex(bytes);
    const target = this.file(employeeId, sha256);
    if (fs.existsSync(target) && fs.statSync(target).size === bytes.length) {
      return { sha256, size: bytes.length };
    }
    fs.mkdirSync(this.blobDir(employeeId), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, target);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { sha256, size: bytes.length };
  }

  get(employeeId: string, sha256: string): Buffer {
    const f = this.file(employeeId, sha256);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(f);
    } catch {
      throw new BlobError('Missing file bytes in local employee snapshot.');
    }
    if (sha256Hex(buf) !== sha256) {
      throw new BlobError('Local employee file blob is corrupted.');
    }
    return buf;
  }

  list(employeeId: string): string[] {
    const dir = this.blobDir(employeeId);
    try {
      return fs
        .readdirSync(dir)
        .filter((n) => SHA_RE.test(n))
        .sort();
    } catch {
      return [];
    }
  }

  remove(employeeId: string, sha256: string): void {
    fs.rmSync(this.file(employeeId, sha256), { force: true });
  }

  collect(employeeId: string, referenced: Iterable<string>): number {
    const keep = new Set(referenced);
    let removed = 0;
    for (const sha of this.list(employeeId)) {
      if (keep.has(sha)) continue;
      this.remove(employeeId, sha);
      removed += 1;
    }
    const dir = this.blobDir(employeeId);
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.tmp')) {
          fs.rmSync(path.join(dir, name), { force: true });
        }
      }
    } catch {
      // No blob folder exists yet.
    }
    return removed;
  }

  /** Lists employee blob directories that look like valid employee IDs; ignores anything else. */
  listEmployeeIds(): string[] {
    try {
      return fs
        .readdirSync(this.root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && ID_RE.test(d.name))
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  /** Removes employee blob directories that have no matching employee row. Returns how many were removed. */
  sweepOrphans(validIds: ReadonlySet<string>): number {
    let removed = 0;
    for (const id of this.listEmployeeIds()) {
      if (validIds.has(id)) continue;
      try {
        this.removeEmployee(id);
        removed += 1;
      } catch {
        // Best effort; a locked folder is retried on the next start.
      }
    }
    return removed;
  }

  removeEmployee(employeeId: string): void {
    fs.rmSync(this.employeeDir(employeeId), { recursive: true, force: true });
  }

  usage(employeeId: string): number {
    let total = 0;
    for (const sha of this.list(employeeId)) {
      total += fs.statSync(this.file(employeeId, sha)).size;
    }
    return total;
  }
}
