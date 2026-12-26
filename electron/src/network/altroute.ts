// VLESS / VMess share-link parser, Xray client config builder, and SSH tunnel helpers.
// Adapted from muse-deck/src-tauri/src/altroute.rs and muse-deck/src-tauri/src/sshroute.rs
// (English-only, zero native emoji).
//
// Credentials (UUIDs, passwords, private keys) must never reach renderer state or logs.

import * as net from 'node:net';

export class AltRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AltRouteError';
  }
}

export interface XrayLink {
  protocol: 'vless' | 'vmess';
  name: string;
  host: string;
  port: number;
  uuid: string;
  alterId: number;
  cipher: string;
  flow: string;
  network: 'tcp' | 'ws' | 'grpc' | 'httpupgrade' | 'xhttp';
  headerType: '' | 'http';
  grpcService: string;
  grpcAuthority: string;
  grpcMulti: boolean;
  xhttpMode: string;
  security: 'tls' | 'reality' | 'none';
  sni: string;
  wsHost: string;
  wsPath: string;
  alpn: string;
  fingerprint: string;
  allowInsecure: boolean;
  realityPublicKey: string;
  realityShortId: string;
  realitySpiderX: string;
}

export interface SshSecret {
  password?: string | null;
  keyText?: string | null;
  keyPassphrase?: string | null;
}

export type HostKeyDecision = 'trust_first_use' | 'trusted' | 'changed';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ALLOWED_MODES = new Set(['', 'auto', 'packet-up', 'stream-up', 'stream-one', 'multi']);
const ALLOWED_FINGERPRINTS = new Set([
  '',
  'chrome',
  'firefox',
  'safari',
  'ios',
  'android',
  'edge',
  '360',
  'qq',
  'random',
  'randomized'
]);
const ALLOWED_VMESS_CIPHERS = new Set(['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero']);
const HOST_RE = /^[A-Za-z0-9._:-]+$/;
const USERNAME_RE = /^[A-Za-z0-9._@-]+$/;
const FINGERPRINT_RE = /SHA256:[A-Za-z0-9+/=]+/;

function validHost(host: string): boolean {
  return host.length > 0 && host.length <= 253 && HOST_RE.test(host) && !host.includes('..');
}

function validUuid(text: string): boolean {
  return UUID_RE.test(text);
}

function percentDecode(text: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (
      ch === '%' &&
      i + 2 < text.length &&
      /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))
    ) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch === '+') {
      bytes.push(0x20);
    } else {
      const encoded = Buffer.from(ch, 'utf8');
      for (const b of encoded) {
        bytes.push(b);
      }
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function queryParams(query: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const pair of query.split('&')) {
    if (!pair) {
      continue;
    }
    const eq = pair.indexOf('=');
    if (eq >= 0) {
      out.push([pair.slice(0, eq).toLowerCase(), percentDecode(pair.slice(eq + 1))]);
    } else {
      out.push([pair.toLowerCase(), '']);
    }
  }
  return out;
}

function getParam(params: Array<[string, string]>, key: string): string | undefined {
  for (const [k, v] of params) {
    if (k === key) {
      return v;
    }
  }
  return undefined;
}

function unsupported(what: string): string {
  return `This link uses ${what}, which RJ Musmul does not support yet. Supported: VLESS/VMess over TCP, WebSocket, gRPC, HTTPUpgrade, or XHTTP with TLS, REALITY (VLESS), or no TLS.`;
}

function parseNetwork(raw: string): XrayLink['network'] {
  switch (raw) {
    case 'tcp':
    case 'raw':
    case '':
      return 'tcp';
    case 'ws':
      return 'ws';
    case 'grpc':
      return 'grpc';
    case 'httpupgrade':
      return 'httpupgrade';
    case 'xhttp':
    case 'splithttp':
      return 'xhttp';
    default:
      throw new AltRouteError(unsupported(`transport "${raw}"`));
  }
}

function validateModeAndFingerprint(mode: string, fingerprint: string): void {
  if (!ALLOWED_MODES.has(mode)) {
    throw new AltRouteError(unsupported(`mode "${mode}"`));
  }
  if (!ALLOWED_FINGERPRINTS.has(fingerprint)) {
    throw new AltRouteError(unsupported(`TLS fingerprint "${fingerprint}"`));
  }
}

function splitHostPort(hostPort: string): { host: string; port: number } {
  const bad = (): AltRouteError =>
    new AltRouteError(
      'The server address in this link does not look right (expected host:port). Copy the whole link again from your provider.'
    );
  let host: string;
  let portText: string;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close < 0 || hostPort[close + 1] !== ':') {
      throw bad();
    }
    host = hostPort.slice(1, close);
    portText = hostPort.slice(close + 2);
  } else {
    const sep = hostPort.lastIndexOf(':');
    if (sep < 0) {
      throw bad();
    }
    host = hostPort.slice(0, sep);
    portText = hostPort.slice(sep + 1);
  }
  if (!validHost(host) || !/^\d+$/.test(portText)) {
    throw bad();
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw bad();
  }
  return { host, port };
}

function isPrivateOrLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === 'localhost') {
    return true;
  }
  const ver = net.isIP(lower);
  if (ver === 4) {
    const [a, b] = lower.split('.').map(Number);
    if (a === 10 || a === 127) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    return false;
  }
  if (ver === 6) {
    return lower === '::1' || lower === '0:0:0:0:0:0:0:1';
  }
  return false;
}

function decodeBase64Loose(text: string): Buffer | null {
  const cleaned = text.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    return null;
  }
  const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/=]+$/.test(normalized)) {
    return null;
  }
  let padded = normalized;
  while (padded.length % 4 !== 0) {
    padded += '=';
  }
  const buf = Buffer.from(padded, 'base64');
  return buf.length > 0 ? buf : null;
}

function splitUriParts(rest: string): { authority: string; query: string; fragment: string } {
  const hashIdx = rest.indexOf('#');
  const beforeFragment = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
  const fragment = hashIdx >= 0 ? percentDecode(rest.slice(hashIdx + 1)) : '';
  const qIdx = beforeFragment.indexOf('?');
  const authority = qIdx >= 0 ? beforeFragment.slice(0, qIdx) : beforeFragment;
  const query = qIdx >= 0 ? beforeFragment.slice(qIdx + 1) : '';
  return { authority, query, fragment };
}

function parseVless(rest: string): XrayLink {
  const { authority, query, fragment } = splitUriParts(rest);
  const atIdx = authority.indexOf('@');
  if (atIdx < 0) {
    throw new AltRouteError(
      'This VLESS link is missing its ID or server address. Copy the whole link again from your provider.'
    );
  }
  const uuid = authority.slice(0, atIdx);
  const hostPort = authority.slice(atIdx + 1);
  if (!validUuid(uuid)) {
    throw new AltRouteError(
      'The ID inside this VLESS link is not a valid UUID. The link is probably truncated; copy it again in full.'
    );
  }
  const { host, port } = splitHostPort(hostPort);
  const params = queryParams(query);

  const encryption = (getParam(params, 'encryption') ?? 'none').toLowerCase();
  if (encryption !== 'none') {
    throw new AltRouteError(unsupported('VLESS encryption other than "none"'));
  }

  const network = parseNetwork((getParam(params, 'type') ?? 'tcp').toLowerCase());
  const securityRaw = (getParam(params, 'security') ?? 'none').toLowerCase();
  let security: XrayLink['security'];
  if (securityRaw === 'tls') {
    security = 'tls';
  } else if (securityRaw === 'reality') {
    security = 'reality';
  } else if (securityRaw === 'none' || securityRaw === '') {
    security = 'none';
  } else {
    throw new AltRouteError(unsupported(`security "${securityRaw}"`));
  }

  if (security === 'reality' && network !== 'tcp' && network !== 'xhttp') {
    throw new AltRouteError(unsupported(`REALITY over ${network.toUpperCase()}`));
  }

  const flow = (getParam(params, 'flow') ?? '').toLowerCase();
  if (flow.length > 0 && flow !== 'xtls-rprx-vision') {
    throw new AltRouteError(unsupported(`flow "${flow}"`));
  }
  if (flow.length > 0 && (network !== 'tcp' || security === 'none')) {
    throw new AltRouteError(
      'This VLESS link combines a flow with a non-TCP transport or no TLS, which cannot work. Ask your provider for a corrected link.'
    );
  }

  if (security === 'none' && !isPrivateOrLoopbackHost(host)) {
    throw new AltRouteError(
      'This VLESS link has no TLS or REALITY, which Xray refuses for a public server. Ask your provider for a TLS or REALITY link.'
    );
  }

  const realityPublicKey = getParam(params, 'pbk') ?? '';
  if (security === 'reality' && realityPublicKey.length === 0) {
    throw new AltRouteError(
      'This REALITY link is missing its public key (pbk). Copy the whole link again from your provider.'
    );
  }

  const headerRaw = (getParam(params, 'headertype') ?? 'none').toLowerCase();
  let headerType: '' | 'http' = '';
  if (headerRaw === 'none' || headerRaw === '') {
    headerType = '';
  } else if (headerRaw === 'http' && network === 'tcp') {
    headerType = 'http';
  } else {
    throw new AltRouteError(unsupported(`header camouflage "${headerRaw}"`));
  }

  const mode = getParam(params, 'mode') ?? 'auto';
  const fingerprint = getParam(params, 'fp') ?? '';
  validateModeAndFingerprint(mode, fingerprint);

  const rawPath = getParam(params, 'path') ?? '/';
  const allowInsecureRaw = getParam(params, 'allowinsecure');

  return {
    protocol: 'vless',
    name: fragment,
    host,
    port,
    uuid,
    alterId: 0,
    cipher: 'auto',
    flow,
    network,
    headerType,
    grpcService: getParam(params, 'servicename') ?? '',
    grpcAuthority: getParam(params, 'authority') ?? '',
    grpcMulti: getParam(params, 'mode') === 'multi',
    xhttpMode: mode,
    security,
    sni: getParam(params, 'sni') ?? '',
    wsHost: getParam(params, 'host') ?? '',
    wsPath: rawPath.length === 0 ? '/' : rawPath,
    alpn: getParam(params, 'alpn') ?? '',
    fingerprint,
    allowInsecure: allowInsecureRaw === '1' || allowInsecureRaw === 'true',
    realityPublicKey,
    realityShortId: getParam(params, 'sid') ?? '',
    realitySpiderX: getParam(params, 'spx') ?? ''
  };
}

function parseVmessUrl(rest: string): XrayLink {
  const { authority, query, fragment } = splitUriParts(rest);
  const atIdx = authority.indexOf('@');
  if (atIdx < 0) {
    throw new AltRouteError(
      'This VMess link is missing its ID or server address. Copy the whole link again from your provider.'
    );
  }
  const uuid = authority.slice(0, atIdx);
  const hostPort = authority.slice(atIdx + 1);
  if (!validUuid(uuid)) {
    throw new AltRouteError(
      'The ID inside this VMess link is not a valid UUID. The link is probably truncated; copy it again in full.'
    );
  }
  const { host, port } = splitHostPort(hostPort);
  const params = queryParams(query);

  const network = parseNetwork((getParam(params, 'type') ?? 'tcp').toLowerCase());
  const securityRaw = (getParam(params, 'security') ?? 'none').toLowerCase();
  let security: XrayLink['security'];
  if (securityRaw === 'tls') {
    security = 'tls';
  } else if (securityRaw === 'none' || securityRaw === '') {
    security = 'none';
  } else {
    throw new AltRouteError(unsupported(`security "${securityRaw}"`));
  }

  const headerRaw = (getParam(params, 'headertype') ?? 'none').toLowerCase();
  let headerType: '' | 'http' = '';
  if (headerRaw === 'none' || headerRaw === '') {
    headerType = '';
  } else if (headerRaw === 'http' && network === 'tcp') {
    headerType = 'http';
  } else {
    throw new AltRouteError(unsupported(`header camouflage "${headerRaw}"`));
  }

  const cipher = (getParam(params, 'encryption') ?? getParam(params, 'scy') ?? 'auto').toLowerCase();
  if (!ALLOWED_VMESS_CIPHERS.has(cipher)) {
    throw new AltRouteError(unsupported(`cipher "${cipher}"`));
  }

  const aidRaw = getParam(params, 'aid');
  let alterId = 0;
  if (aidRaw !== undefined && aidRaw.length > 0) {
    if (!/^\d+$/.test(aidRaw)) {
      throw new AltRouteError(
        'This VMess link has an invalid alterId. Copy the whole link again from your provider.'
      );
    }
    alterId = Number(aidRaw);
  }

  const mode = getParam(params, 'mode') ?? 'auto';
  const fingerprint = getParam(params, 'fp') ?? '';
  validateModeAndFingerprint(mode, fingerprint);

  const rawPath = getParam(params, 'path') ?? '/';
  const allowInsecureRaw = getParam(params, 'allowinsecure');

  return {
    protocol: 'vmess',
    name: fragment,
    host,
    port,
    uuid,
    alterId,
    cipher,
    flow: '',
    network,
    headerType,
    grpcService: getParam(params, 'servicename') ?? '',
    grpcAuthority: getParam(params, 'authority') ?? '',
    grpcMulti: getParam(params, 'mode') === 'multi',
    xhttpMode: mode,
    security,
    sni: getParam(params, 'sni') ?? '',
    wsHost: getParam(params, 'host') ?? '',
    wsPath: rawPath.length === 0 ? '/' : rawPath,
    alpn: getParam(params, 'alpn') ?? '',
    fingerprint,
    allowInsecure: allowInsecureRaw === '1' || allowInsecureRaw === 'true',
    realityPublicKey: '',
    realityShortId: '',
    realitySpiderX: ''
  };
}

function parseVmess(rest: string): XrayLink {
  const beforeQuery = rest.split('?', 1)[0] ?? rest;
  if (beforeQuery.includes('@')) {
    return parseVmessUrl(rest);
  }

  const payload = (rest.split('#', 1)[0] ?? rest).trim();
  const decoded = decodeBase64Loose(payload);
  if (!decoded) {
    throw new AltRouteError(
      'This VMess link could not be decoded. It is probably truncated; copy the whole link again from your provider.'
    );
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(decoded.toString('utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('not an object');
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    throw new AltRouteError(
      'This VMess link does not contain the expected settings. Copy the whole link again from your provider.'
    );
  }

  const getStr = (key: string): string => {
    const val = parsed[key];
    if (typeof val === 'string') {
      return val;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
    return '';
  };

  const host = getStr('add');
  const portRaw = getStr('port');
  const port = /^\d+$/.test(portRaw) ? Number(portRaw) : 0;
  const uuid = getStr('id');
  if (!validHost(host) || port < 1 || port > 65535 || !validUuid(uuid)) {
    throw new AltRouteError(
      'This VMess link is missing a valid server address, port, or ID. Copy the whole link again from your provider.'
    );
  }

  const network = parseNetwork(getStr('net').toLowerCase());
  const headerRaw = getStr('type').toLowerCase();
  let headerType: '' | 'http' = '';
  if (headerRaw === '' || headerRaw === 'none') {
    headerType = '';
  } else if (headerRaw === 'http' && network === 'tcp') {
    headerType = 'http';
  } else {
    throw new AltRouteError(unsupported(`header camouflage "${headerRaw}"`));
  }

  const tlsRaw = getStr('tls').toLowerCase();
  let security: XrayLink['security'];
  if (tlsRaw === 'tls') {
    security = 'tls';
  } else if (tlsRaw === '' || tlsRaw === 'none') {
    security = 'none';
  } else {
    throw new AltRouteError(unsupported(`security "${tlsRaw}"`));
  }

  const scyRaw = getStr('scy').toLowerCase();
  const cipher = scyRaw.length === 0 ? 'auto' : scyRaw;
  if (!ALLOWED_VMESS_CIPHERS.has(cipher)) {
    throw new AltRouteError(unsupported(`cipher "${cipher}"`));
  }

  const aidRaw = getStr('aid');
  let alterId = 0;
  if (aidRaw.length > 0) {
    if (!/^\d+$/.test(aidRaw)) {
      throw new AltRouteError(
        'This VMess link has an invalid alterId. Copy the whole link again from your provider.'
      );
    }
    alterId = Number(aidRaw);
  }

  const mode = getStr('mode');
  const fingerprint = getStr('fp');
  validateModeAndFingerprint(mode, fingerprint);

  const rawPath = getStr('path');
  const allowInsecureStr = getStr('allowInsecure');
  const allowInsecure =
    allowInsecureStr === '1' ||
    allowInsecureStr === 'true' ||
    parsed.allowInsecure === true;

  return {
    protocol: 'vmess',
    name: getStr('ps'),
    host,
    port,
    uuid,
    alterId,
    cipher,
    flow: '',
    network,
    headerType,
    grpcService: network === 'grpc' ? rawPath : '',
    grpcAuthority: getStr('host'),
    grpcMulti: mode === 'multi',
    xhttpMode: mode.length === 0 ? 'auto' : mode,
    security,
    sni: getStr('sni'),
    wsHost: getStr('host'),
    wsPath: rawPath.length === 0 ? '/' : rawPath,
    alpn: getStr('alpn'),
    fingerprint,
    allowInsecure,
    realityPublicKey: '',
    realityShortId: '',
    realitySpiderX: ''
  };
}

/** Parse a `vless://` or `vmess://` share link into a structured XrayLink. */
export function parseXrayLink(text: string): XrayLink {
  const trimmed = text.trim();
  if (trimmed.length > 8192) {
    throw new AltRouteError(
      'That link is far too long to be a VLESS/VMess share link. Paste only the single link your provider gave you.'
    );
  }
  if (trimmed.startsWith('vless://')) {
    return parseVless(trimmed.slice('vless://'.length));
  }
  if (trimmed.startsWith('vmess://')) {
    return parseVmess(trimmed.slice('vmess://'.length));
  }
  throw new AltRouteError(
    'That does not look like a VLESS or VMess link. It should start with vless:// or vmess://.'
  );
}

/** Non-secret one-line summary safe for UI and logs. Never contains UUID or raw link. */
export function summarizeXrayLink(link: XrayLink): string {
  const proto = link.protocol === 'vless' ? 'VLESS' : 'VMess';
  let transport: string;
  switch (link.network) {
    case 'ws':
      transport = 'WebSocket';
      break;
    case 'grpc':
      transport = 'gRPC';
      break;
    case 'httpupgrade':
      transport = 'HTTPUpgrade';
      break;
    case 'xhttp':
      transport = 'XHTTP';
      break;
    default:
      transport = link.headerType === 'http' ? 'TCP+HTTP header' : 'TCP';
      break;
  }
  let sec: string;
  if (link.security === 'tls') {
    sec = link.allowInsecure ? 'TLS (certificate check off in link)' : 'TLS';
  } else if (link.security === 'reality') {
    sec = 'REALITY';
  } else {
    sec = 'no TLS';
  }
  return `${proto} | ${transport} + ${sec}`;
}

/**
 * Build an Xray client JSON config with a single loopback SOCKS5 inbound (auth: noauth, udp: false)
 * and one VLESS/VMess outbound. Domain names are forwarded unresolved for remote DNS resolution.
 */
export function buildXrayConfig(link: XrayLink, socksPort: number): Record<string, unknown> {
  if (!Number.isInteger(socksPort) || socksPort < 1 || socksPort > 65535) {
    throw new AltRouteError('Local SOCKS5 port is not valid.');
  }

  const user =
    link.protocol === 'vless'
      ? { id: link.uuid, encryption: 'none', flow: link.flow }
      : { id: link.uuid, alterId: link.alterId, security: link.cipher };

  const stream: Record<string, unknown> = {
    network: link.network,
    security: link.security
  };

  if (link.network === 'ws') {
    const ws: Record<string, unknown> = { path: link.wsPath };
    if (link.wsHost.length > 0) {
      ws.host = link.wsHost;
    }
    stream.wsSettings = ws;
  } else if (link.network === 'grpc') {
    const grpc: Record<string, unknown> = {
      serviceName: link.grpcService,
      multiMode: link.grpcMulti
    };
    if (link.grpcAuthority.length > 0) {
      grpc.authority = link.grpcAuthority;
    }
    stream.grpcSettings = grpc;
  } else if (link.network === 'httpupgrade') {
    const upgrade: Record<string, unknown> = { path: link.wsPath };
    if (link.wsHost.length > 0) {
      upgrade.host = link.wsHost;
    }
    stream.httpupgradeSettings = upgrade;
  } else if (link.network === 'xhttp') {
    const xhttp: Record<string, unknown> = {
      path: link.wsPath,
      mode: link.xhttpMode
    };
    if (link.wsHost.length > 0) {
      xhttp.host = link.wsHost;
    }
    stream.xhttpSettings = xhttp;
  } else if (link.headerType === 'http') {
    const request: Record<string, unknown> = { path: [link.wsPath] };
    if (link.wsHost.length > 0) {
      request.headers = { Host: [link.wsHost] };
    }
    stream.tcpSettings = {
      header: { type: 'http', request }
    };
  }

  if (link.security === 'tls') {
    const serverName =
      link.sni.length > 0
        ? link.sni
        : link.wsHost.length > 0
          ? link.wsHost
          : link.host;
    const tls: Record<string, unknown> = {
      serverName,
      allowInsecure: link.allowInsecure
    };
    if (link.alpn.length > 0) {
      tls.alpn = link.alpn
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    }
    if (link.fingerprint.length > 0) {
      tls.fingerprint = link.fingerprint;
    }
    stream.tlsSettings = tls;
  } else if (link.security === 'reality') {
    const serverName = link.sni.length > 0 ? link.sni : link.host;
    const reality: Record<string, unknown> = {
      serverName,
      fingerprint: link.fingerprint.length > 0 ? link.fingerprint : 'chrome',
      publicKey: link.realityPublicKey,
      shortId: link.realityShortId
    };
    if (link.realitySpiderX.length > 0) {
      reality.spiderX = link.realitySpiderX;
    }
    stream.realitySettings = reality;
  }

  return {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        listen: '127.0.0.1',
        port: socksPort,
        protocol: 'socks',
        settings: { auth: 'noauth', udp: false }
      }
    ],
    outbounds: [
      {
        protocol: link.protocol,
        settings: {
          vnext: [
            {
              address: link.host,
              port: link.port,
              users: [user]
            }
          ]
        },
        streamSettings: stream
      }
    ]
  };
}

// ---------------------------------------------------------------------------
// SSH route helpers
// ---------------------------------------------------------------------------

export function sshSecretUsesKey(secret: SshSecret): boolean {
  return typeof secret.keyText === 'string' && secret.keyText.trim().length > 0;
}

/** Validate non-secret SSH fields before storage or spawn. */
export function validateSshFields(host: string, port: number, username: string): void {
  const cleanHost = host.trim();
  if (!validHost(cleanHost)) {
    throw new AltRouteError(
      'Enter the VPS host as a hostname or IP address, without spaces or a scheme.'
    );
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AltRouteError('Enter a valid SSH port (usually 22).');
  }
  const cleanUser = username.trim();
  if (cleanUser.length === 0 || cleanUser.length > 64 || !USERNAME_RE.test(cleanUser)) {
    throw new AltRouteError('Enter a valid SSH username for this VPS.');
  }
}

/** Trust-on-first-use host-key policy. */
export function hostKeyDecision(
  stored: string | null | undefined,
  observed: string
): HostKeyDecision {
  if (!stored) {
    return 'trust_first_use';
  }
  return stored === observed ? 'trusted' : 'changed';
}

/** Extract a `SHA256:...` fingerprint token from ssh-keygen or ssh stderr output. */
export function parseSshHostKeyFingerprint(line: string): string | null {
  const match = FINGERPRINT_RE.exec(line);
  return match ? match[0] : null;
}

function formatIpv6Bytes(octets: Buffer): string {
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(octets.readUInt16BE(i));
  }
  // Compress the longest run of two or more zeros (RFC 5952).
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (groups[i] === 0) {
      if (curStart < 0) {
        curStart = i;
        curLen = 1;
      } else {
        curLen += 1;
      }
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const left = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
  const right = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
  return `${left}::${right}`;
}

/** Parse one SOCKS5 CONNECT request header (post-greeting). Keeps domain names unresolved. */
export function parseSocks5ConnectHeader(
  header: Buffer
): { host: string; port: number; consumed: number } | null {
  if (header.length < 4 || header[0] !== 0x05 || header[1] !== 0x01) {
    return null;
  }
  const atyp = header[3];
  if (atyp === 0x01) {
    if (header.length < 10) {
      return null;
    }
    const host = `${header[4]}.${header[5]}.${header[6]}.${header[7]}`;
    const port = header.readUInt16BE(8);
    return { host, port, consumed: 10 };
  }
  if (atyp === 0x03) {
    if (header.length < 5) {
      return null;
    }
    const len = header[4];
    const total = 5 + len + 2;
    if (header.length < total) {
      return null;
    }
    const host = header.subarray(5, 5 + len).toString('utf8');
    const port = header.readUInt16BE(5 + len);
    return { host, port, consumed: total };
  }
  if (atyp === 0x04) {
    if (header.length < 22) {
      return null;
    }
    const host = formatIpv6Bytes(header.subarray(4, 20));
    const port = header.readUInt16BE(20);
    return { host, port, consumed: 22 };
  }
  return null;
}

/**
 * Build hardened system `ssh` CLI arguments for dynamic loopback SOCKS5 forwarding.
 * Never places passwords in argv; enforces strict known_hosts pinning and keepalives.
 */
export function buildSshTunnelArgs(opts: {
  host: string;
  port: number;
  username: string;
  socksPort: number;
  identityFile?: string;
  knownHostsFile: string;
}): string[] {
  validateSshFields(opts.host, opts.port, opts.username);
  if (!Number.isInteger(opts.socksPort) || opts.socksPort < 1 || opts.socksPort > 65535) {
    throw new AltRouteError('Local SOCKS5 port is not valid.');
  }
  const args = [
    '-N',
    '-D',
    `127.0.0.1:${opts.socksPort}`,
    '-p',
    String(opts.port),
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    `UserKnownHostsFile=${opts.knownHostsFile}`
  ];
  if (opts.identityFile && opts.identityFile.length > 0) {
    args.push('-i', opts.identityFile);
  }
  args.push(`${opts.username.trim()}@${opts.host.trim()}`);
  return args;
}
