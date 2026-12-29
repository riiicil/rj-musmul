import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface VaultCipher {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(blob: Buffer): string;
}

export interface AsyncVaultCipher {
  available(): Promise<boolean>;
  encrypt(value: string): Promise<Buffer>;
  decrypt(blob: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>;
}

export interface VaultStatus {
  level: 'os' | 'plain';
  backend: string;
  unreadable: number;
  entryCount: number;
}

export interface VaultHealthReport {
  ok: boolean;
  level: 'os' | 'plain';
  backend: string;
  entryCount: number;
  encryptedCount: number;
  plainCount: number;
  unreadableRefs: number;
  unknownFormatRefs: number;
  canWrite: boolean;
  cipherRoundTripOk: boolean;
  upgradedCount: number;
  error: string | null;
  checkedAt: number;
}

export class SecretUnreadableError extends Error {
  readonly code = 'secret_unreadable';
  constructor(public readonly ref: string) {
    super(
      'Stored secret cannot be decrypted: the OS keychain is unavailable in this session or the vault belongs to another user profile.'
    );
    this.name = 'SecretUnreadableError';
  }
}

const ENCRYPTED_PREFIX = 'dpapi:';
const PLAIN_PREFIX = 'plain:';

export class Vault {
  private data: Record<string, string> = {};
  private unreadable = new Set<string>();

  constructor(
    private readonly file: string,
    private readonly cipher: VaultCipher,
    private readonly backend: string = process.platform === 'win32' ? 'dpapi' : 'os-keychain'
  ) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        this.data = raw as Record<string, string>;
      }
    } catch {
      this.data = {};
    }
  }

  get secure(): boolean {
    return this.cipher.available();
  }

  status(): VaultStatus {
    return {
      level: this.secure ? 'os' : 'plain',
      backend: this.backend,
      unreadable: this.unreadable.size,
      entryCount: Object.keys(this.data).length
    };
  }

  set(ref: string, value: string): void {
    const encoded = this.cipher.available()
      ? ENCRYPTED_PREFIX + this.cipher.encrypt(value).toString('base64')
      : PLAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64');
    this.data[ref] = encoded;
    this.unreadable.delete(ref);
    this.flush();
  }

  get(ref: string): string | null {
    const entry = this.data[ref];
    if (!entry) {
      return null;
    }
    if (entry.startsWith(PLAIN_PREFIX)) {
      return Buffer.from(entry.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
    }
    if (!entry.startsWith(ENCRYPTED_PREFIX)) {
      return null;
    }
    try {
      const decoded = this.cipher.decrypt(
        Buffer.from(entry.slice(ENCRYPTED_PREFIX.length), 'base64')
      );
      this.unreadable.delete(ref);
      return decoded;
    } catch {
      this.unreadable.add(ref);
      throw new SecretUnreadableError(ref);
    }
  }

  delete(ref: string): void {
    delete this.data[ref];
    this.unreadable.delete(ref);
    this.flush();
  }

  protectPlain(): number {
    if (!this.cipher.available()) {
      return 0;
    }
    let upgraded = 0;
    for (const [key, entry] of Object.entries(this.data)) {
      if (!entry.startsWith(PLAIN_PREFIX)) {
        continue;
      }
      const value = Buffer.from(entry.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
      this.data[key] = ENCRYPTED_PREFIX + this.cipher.encrypt(value).toString('base64');
      upgraded += 1;
    }
    if (upgraded > 0) {
      this.flush();
    }
    return upgraded;
  }

  values(): string[] {
    const out: string[] = [];
    for (const key of Object.keys(this.data)) {
      try {
        const value = this.get(key);
        if (value) {
          out.push(value);
        }
      } catch {
        // Counted by get().
      }
    }
    return out;
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

export class AsyncVault {
  private data: Record<string, string> = {};
  private unreadable = new Set<string>();
  private isAvailable = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly cipher: AsyncVaultCipher,
    private readonly backend: string = process.platform === 'win32' ? 'dpapi' : 'os-keychain'
  ) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        this.data = raw as Record<string, string>;
      }
    } catch {
      this.data = {};
    }
  }

  private enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async init(): Promise<void> {
    this.isAvailable = await this.cipher.available();
  }

  get secure(): boolean {
    return this.isAvailable;
  }

  status(): VaultStatus {
    return {
      level: this.isAvailable ? 'os' : 'plain',
      backend: this.backend,
      unreadable: this.unreadable.size,
      entryCount: Object.keys(this.data).length
    };
  }

  keys(): string[] {
    return Object.keys(this.data);
  }

  set(ref: string, value: string): Promise<void> {
    return this.enqueue(async () => {
      const encoded = this.isAvailable
        ? ENCRYPTED_PREFIX + (await this.cipher.encrypt(value)).toString('base64')
        : PLAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64');
      this.data[ref] = encoded;
      this.unreadable.delete(ref);
      this.flush();
    });
  }

  async get(ref: string): Promise<string | null> {
    const entry = this.data[ref];
    if (!entry) {
      return null;
    }
    if (entry.startsWith(PLAIN_PREFIX)) {
      return Buffer.from(entry.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
    }
    if (!entry.startsWith(ENCRYPTED_PREFIX)) {
      return null;
    }
    try {
      const decrypted = await this.cipher.decrypt(
        Buffer.from(entry.slice(ENCRYPTED_PREFIX.length), 'base64')
      );
      this.unreadable.delete(ref);
      if (decrypted.shouldReEncrypt && this.isAvailable) {
        await this.enqueue(async () => {
          // Skip stale re-encryption if a newer set/delete mutated this ref meanwhile.
          if (this.data[ref] !== entry) {
            return;
          }
          this.data[ref] =
            ENCRYPTED_PREFIX + (await this.cipher.encrypt(decrypted.result)).toString('base64');
          this.flush();
        });
      }
      return decrypted.result;
    } catch {
      this.unreadable.add(ref);
      throw new SecretUnreadableError(ref);
    }
  }

  delete(ref: string): Promise<void> {
    return this.enqueue(() => {
      delete this.data[ref];
      this.unreadable.delete(ref);
      this.flush();
    });
  }

  protectPlain(): Promise<number> {
    return this.enqueue(async () => {
      if (!this.isAvailable) {
        return 0;
      }
      let upgraded = 0;
      for (const [key, entry] of Object.entries(this.data)) {
        if (!entry.startsWith(PLAIN_PREFIX)) {
          continue;
        }
        const value = Buffer.from(entry.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
        this.data[key] = ENCRYPTED_PREFIX + (await this.cipher.encrypt(value)).toString('base64');
        upgraded += 1;
      }
      if (upgraded > 0) {
        this.flush();
      }
      return upgraded;
    });
  }

  async probeHealth(opts?: { retryEncryptPlain?: boolean }): Promise<VaultHealthReport> {
    return this.enqueue(async () => {
      const checkedAt = Date.now();
      let error: string | null = null;
      try {
        this.isAvailable = await this.cipher.available();
      } catch (err) {
        this.isAvailable = false;
        error = err instanceof Error ? err.message : String(err);
      }

      let upgradedCount = 0;
      if (opts?.retryEncryptPlain && this.isAvailable) {
        for (const [key, entry] of Object.entries(this.data)) {
          if (!entry.startsWith(PLAIN_PREFIX)) {
            continue;
          }
          try {
            const value = Buffer.from(entry.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
            this.data[key] = ENCRYPTED_PREFIX + (await this.cipher.encrypt(value)).toString('base64');
            upgradedCount += 1;
          } catch (err) {
            if (!error) {
              error = err instanceof Error ? err.message : String(err);
            }
          }
        }
        if (upgradedCount > 0) {
          this.flush();
        }
      }

      let cipherRoundTripOk = false;
      if (this.isAvailable) {
        try {
          const probe = `rjmm-vault-probe-${crypto.randomBytes(8).toString('hex')}`;
          const encrypted = await this.cipher.encrypt(probe);
          const decrypted = await this.cipher.decrypt(encrypted);
          cipherRoundTripOk = decrypted.result === probe;
          if (!cipherRoundTripOk && !error) {
            error = 'OS keychain round-trip verification returned mismatched data.';
          }
        } catch (err) {
          cipherRoundTripOk = false;
          if (!error) {
            error = err instanceof Error ? err.message : String(err);
          }
        }
      }

      let encryptedCount = 0;
      let plainCount = 0;
      let unreadableRefs = 0;
      let unknownFormatRefs = 0;
      for (const [key, entry] of Object.entries(this.data)) {
        if (typeof entry !== 'string') {
          unknownFormatRefs += 1;
          this.unreadable.add(key);
          continue;
        }
        if (entry.startsWith(PLAIN_PREFIX)) {
          plainCount += 1;
          this.unreadable.delete(key);
          continue;
        }
        if (!entry.startsWith(ENCRYPTED_PREFIX)) {
          unknownFormatRefs += 1;
          this.unreadable.add(key);
          continue;
        }
        try {
          await this.cipher.decrypt(Buffer.from(entry.slice(ENCRYPTED_PREFIX.length), 'base64'));
          encryptedCount += 1;
          this.unreadable.delete(key);
        } catch {
          unreadableRefs += 1;
          this.unreadable.add(key);
        }
      }

      let canWrite = false;
      const probeFile = `${this.file}.probe`;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(probeFile, '', { mode: 0o600 });
        canWrite = true;
      } catch (err) {
        canWrite = false;
        if (!error) {
          error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        try {
          fs.rmSync(probeFile, { force: true });
        } catch {
          // Ignore cleanup errors for temp probe file.
        }
      }

      const ok =
        unreadableRefs === 0 &&
        unknownFormatRefs === 0 &&
        canWrite &&
        (!this.isAvailable || cipherRoundTripOk);

      return {
        ok,
        level: this.isAvailable ? 'os' : 'plain',
        backend: this.backend,
        entryCount: Object.keys(this.data).length,
        encryptedCount,
        plainCount,
        unreadableRefs,
        unknownFormatRefs,
        canWrite,
        cipherRoundTripOk,
        upgradedCount,
        error,
        checkedAt
      };
    });
  }

  async exportAll(): Promise<{ entries: Record<string, string>; unreadableRefs: string[] }> {
    const entries: Record<string, string> = {};
    const unreadableRefs: string[] = [];
    for (const key of Object.keys(this.data)) {
      try {
        const value = await this.get(key);
        if (value !== null) {
          entries[key] = value;
        }
      } catch {
        unreadableRefs.push(key);
      }
    }
    return { entries, unreadableRefs };
  }

  replaceAll(entries: Record<string, string>): Promise<void> {
    return this.enqueue(async () => {
      const next: Record<string, string> = {};
      for (const [ref, value] of Object.entries(entries)) {
        next[ref] = this.isAvailable
          ? ENCRYPTED_PREFIX + (await this.cipher.encrypt(value)).toString('base64')
          : PLAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64');
      }
      this.data = next;
      this.unreadable.clear();
      this.flush();
    });
  }

  mergeScoped(removeRefs: Iterable<string>, entries: Record<string, string>): Promise<void> {
    return this.enqueue(async () => {
      const encodedEntries: Array<[string, string]> = [];
      for (const [ref, value] of Object.entries(entries)) {
        const encoded = this.isAvailable
          ? ENCRYPTED_PREFIX + (await this.cipher.encrypt(value)).toString('base64')
          : PLAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64');
        encodedEntries.push([ref, encoded]);
      }
      const nextKeys = new Set(encodedEntries.map(([ref]) => ref));
      for (const oldRef of removeRefs) {
        if (!oldRef || nextKeys.has(oldRef)) {
          continue;
        }
        delete this.data[oldRef];
        this.unreadable.delete(oldRef);
      }
      for (const [ref, encoded] of encodedEntries) {
        this.data[ref] = encoded;
        this.unreadable.delete(ref);
      }
      this.flush();
    });
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
