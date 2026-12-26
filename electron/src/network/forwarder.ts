// Local no-auth SOCKS5 forwarder with a switchable upstream and optional front-proxy chaining.
// Adapted from muse-deck/src-tauri/src/forwarder.rs and muse-switcher/windows/src-tauri/src/proxy_relay.rs.
//
// Starts in `blocked` mode: nothing flows until a route is verified.
// Switching the upstream increments the generation and destroys every tracked live socket so
// a connection opened on the old route can never linger into the new one.

import * as dns from 'node:dns';
import * as net from 'node:net';

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const MAX_HTTP_HEADER_BYTES = 16_384;
const CRLF_CRLF = Buffer.from('\r\n\r\n', 'ascii');

export interface FrontProxy {
  host: string;
  port: number;
}

export type Upstream =
  | { kind: 'blocked' }
  | { kind: 'direct' }
  | {
      kind: 'socks5';
      host: string;
      port: number;
      username?: string;
      password?: string;
      front?: FrontProxy;
    }
  | {
      kind: 'http';
      host: string;
      port: number;
      username?: string;
      password?: string;
      front?: FrontProxy;
    };

export interface ForwarderOptions {
  handshakeTimeoutMs?: number;
  connectTimeoutMs?: number;
}

type Target =
  | { kind: 'ipv4'; octets: Buffer; address: string }
  | { kind: 'ipv6'; octets: Buffer; address: string }
  | { kind: 'domain'; domain: string };

/**
 * A SOCKS domain target must be a plain hostname. Rejects spaces, CRLF, '@', controls,
 * leading dots/dashes, and empty labels so crafted values cannot smuggle headers into
 * upstream HTTP CONNECT requests.
 */
export function validTargetDomain(domain: string): boolean {
  if (domain.length === 0 || domain.length > 253) {
    return false;
  }
  if (domain.startsWith('.') || domain.startsWith('-') || domain.includes('..')) {
    return false;
  }
  return /^[A-Za-z0-9._-]+$/.test(domain);
}

function pctDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseFrontParam(raw: string | null): FrontProxy | undefined {
  if (!raw) {
    return undefined;
  }
  const sep = raw.lastIndexOf(':');
  if (sep <= 0) {
    return undefined;
  }
  const hostRaw = raw.slice(0, sep).trim();
  const portRaw = raw.slice(sep + 1).trim();
  if (!/^\d+$/.test(portRaw)) {
    return undefined;
  }
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined;
  }
  const host = hostRaw.replace(/^\[/, '').replace(/\]$/, '');
  if (!host || hasControlOrSpace(host)) {
    return undefined;
  }
  return { host, port };
}

/**
 * Parses an authenticated proxy URL (`socks5://`, `socks5h://`, `http://`) with optional
 * `?front=host:port` chaining. Returns null for credential-free or unsupported URLs.
 */
export function parseAuthenticatedUpstream(
  raw: string
): Extract<Upstream, { kind: 'socks5' | 'http' }> | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const schemeRaw = parsed.protocol.replace(/:$/, '').toLowerCase();
  let kind: 'socks5' | 'http';
  if (schemeRaw === 'socks5' || schemeRaw === 'socks5h') {
    kind = 'socks5';
  } else if (schemeRaw === 'http') {
    kind = 'http';
  } else {
    return null;
  }

  const username = pctDecode(parsed.username);
  const password = pctDecode(parsed.password);
  if (username.length === 0 && password.length === 0) {
    return null;
  }

  const host = parsed.hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (host.length === 0 || hasControlOrSpace(host)) {
    return null;
  }

  const defaultPort = kind === 'http' ? 8080 : 1080;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  const front = parseFrontParam(parsed.searchParams.get('front'));
  return {
    kind,
    host,
    port,
    username,
    password,
    ...(front ? { front } : {})
  };
}

/** Safe diagnostic string that never exposes upstream passwords. */
export function formatUpstreamRedacted(upstream: Upstream): string {
  if (upstream.kind === 'blocked' || upstream.kind === 'direct') {
    return upstream.kind;
  }
  const hostPart = upstream.host.includes(':') ? `[${upstream.host}]` : upstream.host;
  const userPart = upstream.username ? upstream.username : '';
  const passPart = upstream.password ? '<redacted>' : '';
  const authPart = userPart || passPart ? `${userPart}:${passPart}@` : '';
  const frontPart = upstream.front
    ? `?front=${upstream.front.host.includes(':') ? `[${upstream.front.host}]` : upstream.front.host}:${upstream.front.port}`
    : '';
  return `${upstream.kind}://${authPart}${hostPart}:${upstream.port}${frontPart}`;
}

/** Accepts HTTP/1.0 or HTTP/1.1 CONNECT responses with any 2xx status code. */
export function isHttpConnectSuccess(responseHeader: string): boolean {
  const firstLine = responseHeader.split('\r\n', 1)[0] ?? '';
  const match = /^HTTP\/1\.[01]\s+(\d{3})(?:\s|$)/.exec(firstLine);
  if (!match) {
    return false;
  }
  const status = Number(match[1]);
  return status >= 200 && status < 300;
}

function formatIpv4(octets: Buffer): string {
  return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
}

function formatIpv6(octets: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(octets.readUInt16BE(i).toString(16));
  }
  return groups.join(':');
}

function isLoopbackIpv6(octets: Buffer): boolean {
  // ::1
  let allZeroPrefix = true;
  for (let i = 0; i < 15; i += 1) {
    if (octets[i] !== 0) {
      allZeroPrefix = false;
      break;
    }
  }
  if (allZeroPrefix && octets[15] === 1) {
    return true;
  }
  // ::ffff:127.x.x.x
  for (let i = 0; i < 10; i += 1) {
    if (octets[i] !== 0) {
      return false;
    }
  }
  return octets[10] === 0xff && octets[11] === 0xff && octets[12] === 127;
}

function isLoopbackTarget(target: Target): boolean {
  if (target.kind === 'ipv4') {
    return target.octets[0] === 127;
  }
  if (target.kind === 'ipv6') {
    return isLoopbackIpv6(target.octets);
  }
  const normalized = target.domain.replace(/\.+$/, '').toLowerCase();
  return normalized === 'localhost' || normalized.endsWith('.localhost');
}

function targetToSocksAddr(target: Target, port: number): Buffer {
  const portBuf = Buffer.allocUnsafe(2);
  portBuf.writeUInt16BE(port, 0);
  if (target.kind === 'ipv4') {
    return Buffer.concat([Buffer.from([0x01]), target.octets, portBuf]);
  }
  if (target.kind === 'ipv6') {
    return Buffer.concat([Buffer.from([0x04]), target.octets, portBuf]);
  }
  const domainBuf = Buffer.from(target.domain, 'utf8');
  return Buffer.concat([Buffer.from([0x03, domainBuf.length]), domainBuf, portBuf]);
}

function parseIpv4Bytes(host: string): Buffer | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const out = Buffer.allocUnsafe(4);
  for (let i = 0; i < 4; i += 1) {
    if (!/^\d+$/.test(parts[i])) {
      return null;
    }
    const n = Number(parts[i]);
    if (n < 0 || n > 255) {
      return null;
    }
    out[i] = n;
  }
  return out;
}

function parseIpv6Bytes(host: string): Buffer | null {
  if (!net.isIPv6(host)) {
    return null;
  }
  let normalized = host;
  const v4Match = /:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(normalized);
  if (v4Match) {
    const v4 = parseIpv4Bytes(v4Match[1]);
    if (!v4) {
      return null;
    }
    const hi = v4.readUInt16BE(0).toString(16);
    const lo = v4.readUInt16BE(2).toString(16);
    normalized = normalized.slice(0, v4Match.index + 1) + `${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 2 && missing < 0) || (halves.length === 1 && left.length !== 8)) {
    return null;
  }
  const groups = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) {
    return null;
  }
  const out = Buffer.allocUnsafe(16);
  for (let i = 0; i < 8; i += 1) {
    out.writeUInt16BE(parseInt(groups[i], 16), i * 2);
  }
  return out;
}

function hostToTarget(host: string): Target {
  const clean = host.replace(/^\[/, '').replace(/\]$/, '');
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    const bytes = parseIpv4Bytes(clean);
    if (bytes) {
      return { kind: 'ipv4', octets: bytes, address: clean };
    }
  }
  if (ipVer === 6) {
    const bytes = parseIpv6Bytes(clean);
    if (bytes) {
      return { kind: 'ipv6', octets: bytes, address: clean };
    }
  }
  return { kind: 'domain', domain: clean };
}

function targetHttpAuthority(target: Target, port: number): string {
  if (target.kind === 'ipv6') {
    return `[${target.address}]:${port}`;
  }
  if (target.kind === 'ipv4') {
    return `${target.address}:${port}`;
  }
  return `${target.domain}:${port}`;
}

function socksReplyBuffer(code: number): Buffer {
  return Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
}

function writeAll(socket: net.Socket, data: Buffer | string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) {
      reject(new Error('socket destroyed'));
      return;
    }
    socket.write(data, (err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

class SocketReader {
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private failure: Error | null = null;
  private waiter: (() => void) | null = null;

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData);
    socket.on('end', this.onEnd);
    socket.on('close', this.onClose);
    socket.on('error', this.onError);
  }

  private notify(): void {
    const cb = this.waiter;
    this.waiter = null;
    if (cb) {
      cb();
    }
  }

  private readonly onData = (chunk: Buffer): void => {
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    this.notify();
  };

  private readonly onEnd = (): void => {
    this.ended = true;
    this.notify();
  };

  private readonly onClose = (): void => {
    this.ended = true;
    this.notify();
  };

  private readonly onError = (err: Error): void => {
    this.failure = err;
    this.ended = true;
    this.notify();
  };

  private wait(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ended || this.failure) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (this.waiter === done) {
          this.waiter = null;
        }
        reject(new Error('socket read timeout'));
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      this.waiter = done;
    });
  }

  async readExact(length: number, timeoutMs: number): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs;
    while (this.buffer.length < length) {
      if (this.failure) {
        throw this.failure;
      }
      if (this.ended) {
        throw new Error('unexpected EOF');
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('socket read timeout');
      }
      await this.wait(remaining);
    }
    const out = this.buffer.subarray(0, length);
    this.buffer = Buffer.from(this.buffer.subarray(length));
    return Buffer.from(out);
  }

  async readUntil(marker: Buffer, maxBytes: number, timeoutMs: number): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const idx = this.buffer.indexOf(marker);
      if (idx !== -1) {
        const end = idx + marker.length;
        if (end > maxBytes) {
          throw new Error('header exceeds maximum size');
        }
        const out = Buffer.from(this.buffer.subarray(0, end));
        this.buffer = Buffer.from(this.buffer.subarray(end));
        return out;
      }
      if (this.buffer.length > maxBytes) {
        throw new Error('header exceeds maximum size');
      }
      if (this.failure) {
        throw this.failure;
      }
      if (this.ended) {
        throw new Error('unexpected EOF');
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('socket read timeout');
      }
      await this.wait(remaining);
    }
  }

  detach(): Buffer {
    this.socket.off('data', this.onData);
    this.socket.off('end', this.onEnd);
    this.socket.off('close', this.onClose);
    this.socket.off('error', this.onError);
    this.waiter = null;
    const leftover = this.buffer;
    this.buffer = Buffer.alloc(0);
    return leftover;
  }
}

function attachSafeErrorHandler(socket: net.Socket): void {
  socket.on('error', () => {
    // Destroyed or reset sockets are expected during route switches.
  });
}

function connectTcpSingle(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('tcp connect timeout'));
      }
    }, timeoutMs);

    const onConnect = (): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.off('error', onError);
        attachSafeErrorHandler(socket);
        socket.setNoDelay(true);
        resolve(socket);
      }
    };

    const onError = (err: Error): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.off('connect', onConnect);
        socket.destroy();
        reject(err);
      }
    };

    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

async function dialHost(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  const cleanHost = host.replace(/^\[/, '').replace(/\]$/, '');
  if (net.isIP(cleanHost) !== 0) {
    return connectTcpSingle(cleanHost, port, timeoutMs);
  }
  const deadline = Date.now() + timeoutMs;
  const addresses = await dns.promises.lookup(cleanHost, { all: true, verbatim: true });
  if (addresses.length === 0) {
    throw new Error('no resolved addresses');
  }
  let lastError: unknown = new Error('no address reachable');
  for (const entry of addresses) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }
    try {
      return await connectTcpSingle(entry.address, port, remaining);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function consumeSocksBoundAddress(reader: SocketReader, atyp: number, timeoutMs: number): Promise<void> {
  if (atyp === 0x01) {
    await reader.readExact(6, timeoutMs);
  } else if (atyp === 0x03) {
    const lenBuf = await reader.readExact(1, timeoutMs);
    await reader.readExact(lenBuf[0] + 2, timeoutMs);
  } else if (atyp === 0x04) {
    await reader.readExact(18, timeoutMs);
  } else {
    throw new Error('upstream SOCKS5 invalid bound address type');
  }
}

async function socks5ConnectOnStream(
  socket: net.Socket,
  reader: SocketReader,
  target: Target,
  targetPort: number,
  username: string,
  password: string,
  timeoutMs: number
): Promise<void> {
  const wantAuth = username.length > 0 || password.length > 0;
  if (wantAuth) {
    await writeAll(socket, Buffer.from([0x05, 0x02, 0x00, 0x02]));
  } else {
    await writeAll(socket, Buffer.from([0x05, 0x01, 0x00]));
  }
  const choice = await reader.readExact(2, timeoutMs);
  if (choice[0] !== 0x05) {
    throw new Error('upstream SOCKS5 greeting invalid');
  }
  if (choice[1] === 0x02) {
    if (!wantAuth) {
      throw new Error('upstream SOCKS5 requires credentials');
    }
    const userBuf = Buffer.from(username, 'utf8');
    const passBuf = Buffer.from(password, 'utf8');
    if (userBuf.length > 255 || passBuf.length > 255) {
      throw new Error('proxy credentials too long');
    }
    const authPacket = Buffer.concat([
      Buffer.from([0x01, userBuf.length]),
      userBuf,
      Buffer.from([passBuf.length]),
      passBuf
    ]);
    await writeAll(socket, authPacket);
    const status = await reader.readExact(2, timeoutMs);
    if (status[1] !== 0x00) {
      throw new Error('upstream SOCKS5 authentication failed');
    }
  } else if (choice[1] !== 0x00) {
    throw new Error('upstream SOCKS5 auth method rejected');
  }

  const reqPacket = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), targetToSocksAddr(target, targetPort)]);
  await writeAll(socket, reqPacket);
  const head = await reader.readExact(4, timeoutMs);
  if (head[0] !== 0x05 || head[1] !== 0x00) {
    throw new Error('upstream SOCKS5 connect refused');
  }
  await consumeSocksBoundAddress(reader, head[3], timeoutMs);
}

async function openUpstreamSocket(
  host: string,
  port: number,
  front: FrontProxy | undefined,
  connectTimeoutMs: number,
  handshakeTimeoutMs: number
): Promise<{ socket: net.Socket; reader: SocketReader }> {
  if (!front) {
    const socket = await dialHost(host, port, connectTimeoutMs);
    return { socket, reader: new SocketReader(socket) };
  }
  const socket = await dialHost(front.host, front.port, connectTimeoutMs);
  const reader = new SocketReader(socket);
  try {
    await socks5ConnectOnStream(socket, reader, hostToTarget(host), port, '', '', handshakeTimeoutMs);
    return { socket, reader };
  } catch (err) {
    reader.detach();
    socket.destroy();
    throw err;
  }
}

export class Forwarder {
  readonly port: number;
  private readonly server: net.Server;
  private readonly handshakeTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly connections = new Map<number, Set<net.Socket>>();
  private currentMode: Upstream = { kind: 'blocked' };
  private currentGeneration = 0;
  private allowedLoopback: number | null = null;
  private lastActivity = 0;
  private nextId = 1;
  private closed = false;

  private constructor(server: net.Server, port: number, options?: ForwarderOptions) {
    this.server = server;
    this.port = port;
    this.handshakeTimeoutMs = options?.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.connectTimeoutMs = options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.server.on('connection', (client) => {
      this.onConnection(client);
    });
  }

  /** Bind on an ephemeral localhost port and start accepting in `blocked` mode. */
  static async start(options?: ForwarderOptions): Promise<Forwarder> {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListen);
        reject(err);
      };
      const onListen = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListen);
      server.listen(0, '127.0.0.1');
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Could not determine local forwarder port.');
    }
    return new Forwarder(server, addr.port, options);
  }

  proxyUrl(): string {
    return `socks5://127.0.0.1:${this.port}`;
  }

  mode(): Upstream {
    return this.currentMode.kind === 'socks5' || this.currentMode.kind === 'http'
      ? {
          ...this.currentMode,
          ...(this.currentMode.front ? { front: { ...this.currentMode.front } } : {})
        }
      : { ...this.currentMode };
  }

  generation(): number {
    return this.currentGeneration;
  }

  lastActivityEpoch(): number {
    return this.lastActivity;
  }

  /** Register the single loopback port allowed in non-blocked modes (e.g. leak-test server). */
  allowLoopbackPort(port: number): void {
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      this.allowedLoopback = port;
    }
  }

  /** Switch the upstream, advance generation, and immediately destroy every live socket. */
  setMode(mode: Upstream): void {
    this.currentMode =
      mode.kind === 'socks5' || mode.kind === 'http'
        ? { ...mode, ...(mode.front ? { front: { ...mode.front } } : {}) }
        : { ...mode };
    this.currentGeneration += 1;
    const allSets = Array.from(this.connections.values());
    this.connections.clear();
    for (const set of allSets) {
      for (const sock of set) {
        sock.destroy();
      }
    }
  }

  /** Block new/live connections and close the listening server cleanly. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.setMode({ kind: 'blocked' });
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private registerSocket(id: number, socket: net.Socket): void {
    let set = this.connections.get(id);
    if (!set) {
      set = new Set<net.Socket>();
      this.connections.set(id, set);
    }
    set.add(socket);
  }

  private unregister(id: number): void {
    this.connections.delete(id);
  }

  private onConnection(client: net.Socket): void {
    attachSafeErrorHandler(client);
    client.setNoDelay(true);
    this.lastActivity = Math.floor(Date.now() / 1000);
    // Capture epoch and register socket synchronously on accept so a mode switch
    // arriving during handshake aborts or refuses this connection.
    const connGen = this.currentGeneration;
    const connId = this.nextId;
    this.nextId += 1;
    this.registerSocket(connId, client);

    void this.handleConnection(client, connId, connGen);
  }

  private async handleConnection(client: net.Socket, connId: number, connGen: number): Promise<void> {
    const clientReader = new SocketReader(client);
    let upstream: net.Socket | null = null;
    let upstreamReader: SocketReader | null = null;

    try {
      // SOCKS5 greeting (no-auth only; bound strictly to 127.0.0.1).
      const greeting = await clientReader.readExact(2, this.handshakeTimeoutMs);
      if (greeting[0] !== 0x05) {
        return;
      }
      const methods = await clientReader.readExact(greeting[1], this.handshakeTimeoutMs);
      if (!methods.includes(0x00)) {
        await writeAll(client, Buffer.from([0x05, 0xff]));
        return;
      }
      await writeAll(client, Buffer.from([0x05, 0x00]));

      // SOCKS5 request.
      const request = await clientReader.readExact(4, this.handshakeTimeoutMs);
      if (request[0] !== 0x05) {
        return;
      }
      const command = request[1];
      const atyp = request[3];

      let target: Target;
      if (atyp === 0x01) {
        const octets = await clientReader.readExact(4, this.handshakeTimeoutMs);
        target = { kind: 'ipv4', octets, address: formatIpv4(octets) };
      } else if (atyp === 0x03) {
        const lenBuf = await clientReader.readExact(1, this.handshakeTimeoutMs);
        const nameBuf = await clientReader.readExact(lenBuf[0], this.handshakeTimeoutMs);
        const domain = nameBuf.toString('utf8');
        if (!validTargetDomain(domain)) {
          await writeAll(client, socksReplyBuffer(0x08));
          return;
        }
        target = { kind: 'domain', domain };
      } else if (atyp === 0x04) {
        const octets = await clientReader.readExact(16, this.handshakeTimeoutMs);
        target = { kind: 'ipv6', octets, address: formatIpv6(octets) };
      } else {
        await writeAll(client, socksReplyBuffer(0x08));
        return;
      }

      const portBuf = await clientReader.readExact(2, this.handshakeTimeoutMs);
      const targetPort = portBuf.readUInt16BE(0);

      if (command !== 0x01) {
        // Only CONNECT is permitted. UDP ASSOCIATE and BIND are refused so UDP/QUIC cannot bypass the route.
        await writeAll(client, socksReplyBuffer(0x07));
        return;
      }

      if (this.currentGeneration !== connGen) {
        await writeAll(client, socksReplyBuffer(0x02));
        return;
      }

      const mode = this.currentMode;
      const allowLoopback =
        this.allowedLoopback !== null && this.allowedLoopback === targetPort && isLoopbackTarget(target);

      try {
        if (mode.kind === 'blocked') {
          await writeAll(client, socksReplyBuffer(0x02));
          return;
        } else if (allowLoopback || mode.kind === 'direct') {
          const dialTarget =
            target.kind === 'domain' ? target.domain : target.address;
          upstream = await dialHost(dialTarget, targetPort, this.connectTimeoutMs);
        } else if (mode.kind === 'socks5') {
          const opened = await openUpstreamSocket(
            mode.host,
            mode.port,
            mode.front,
            this.connectTimeoutMs,
            this.handshakeTimeoutMs
          );
          upstream = opened.socket;
          upstreamReader = opened.reader;
          await socks5ConnectOnStream(
            upstream,
            upstreamReader,
            target,
            targetPort,
            mode.username ?? '',
            mode.password ?? '',
            this.handshakeTimeoutMs
          );
        } else {
          const opened = await openUpstreamSocket(
            mode.host,
            mode.port,
            mode.front,
            this.connectTimeoutMs,
            this.handshakeTimeoutMs
          );
          upstream = opened.socket;
          upstreamReader = opened.reader;
          const authority = targetHttpAuthority(target, targetPort);
          const headers = [
            `CONNECT ${authority} HTTP/1.1`,
            `Host: ${authority}`,
            'Proxy-Connection: keep-alive'
          ];
          const user = mode.username ?? '';
          const pass = mode.password ?? '';
          if (user.length > 0 || pass.length > 0) {
            const creds = Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
            headers.push(`Proxy-Authorization: Basic ${creds}`);
          }
          await writeAll(upstream, `${headers.join('\r\n')}\r\n\r\n`);
          const responseHead = await upstreamReader.readUntil(
            CRLF_CRLF,
            MAX_HTTP_HEADER_BYTES,
            this.handshakeTimeoutMs
          );
          if (!isHttpConnectSuccess(responseHead.toString('latin1'))) {
            throw new Error('upstream HTTP proxy refused CONNECT');
          }
        }
      } catch {
        if (upstreamReader) {
          upstreamReader.detach();
          upstreamReader = null;
        }
        if (upstream) {
          upstream.destroy();
          upstream = null;
        }
        try {
          await writeAll(client, socksReplyBuffer(0x05));
        } catch {
          // Client already closed.
        }
        return;
      }

      // Register upstream BEFORE rechecking generation so a concurrent setMode() either
      // destroys this upstream or advances generation so we abort right below.
      this.registerSocket(connId, upstream);
      if (this.currentGeneration !== connGen) {
        if (upstreamReader) {
          upstreamReader.detach();
          upstreamReader = null;
        }
        upstream.destroy();
        upstream = null;
        try {
          await writeAll(client, socksReplyBuffer(0x02));
        } catch {
          // Client already destroyed by setMode().
        }
        return;
      }

      const clientLeftover = clientReader.detach();
      const upstreamLeftover = upstreamReader ? upstreamReader.detach() : Buffer.alloc(0);
      upstreamReader = null;

      await writeAll(client, socksReplyBuffer(0x00));
      upstream.setNoDelay(true);

      if (clientLeftover.length > 0 && !upstream.destroyed) {
        upstream.write(clientLeftover);
      }
      if (upstreamLeftover.length > 0 && !client.destroyed) {
        client.write(upstreamLeftover);
      }

      const activeUpstream = upstream;
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = (): void => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        client.once('close', done);
        activeUpstream.once('close', done);
        client.pipe(activeUpstream);
        activeUpstream.pipe(client);
      });
    } catch {
      // Handshake/protocol failure: close quietly without leaking internals.
    } finally {
      clientReader.detach();
      if (upstreamReader) {
        upstreamReader.detach();
      }
      if (upstream && !upstream.destroyed) {
        upstream.destroy();
      }
      if (!client.destroyed) {
        client.destroy();
      }
      this.unregister(connId);
    }
  }
}
