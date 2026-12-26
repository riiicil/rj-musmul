import fs from 'node:fs';
import path from 'node:path';

export interface VaultCipher {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(blob: Buffer): string;
}

export interface VaultStatus {
  level: 'os' | 'plain';
  backend: string;
  unreadable: number;
  entryCount: number;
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
