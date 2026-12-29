// Strict WireGuard `.conf` parser and wireproxy config generator.
// Adapted from muse-deck/src-tauri/src/wgconf.rs (English-only, zero native emoji).
//
// Whitelists attributes and rejects script/routing keys (PostUp, Table, ...) so a
// config file can never smuggle commands into the app. Error messages never contain
// key values.

import * as net from 'node:net';

export class WgConfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WgConfError';
  }
}

export interface Endpoint {
  host: string;
  port: number;
  raw: string;
}

export interface Interface {
  privateKey: string;
  address: string[];
  dns: string[];
  mtu: number | null;
}

export interface Peer {
  publicKey: string;
  presharedKey: string | null;
  endpoint: Endpoint;
  allowedIps: string[];
  persistentKeepalive: number;
}

export interface WgConf {
  interface: Interface;
  peer: Peer;
}

/** Non-secret summary safe to expose to renderer or logs. */
export interface ConfSummary {
  endpointHost: string;
  endpointPort: number;
  addressCount: number;
  hasPresharedKey: boolean;
  fullTunnel: boolean;
}

const INTERFACE_KEYS = new Set(['privatekey', 'address', 'dns', 'mtu', 'listenport']);
const PEER_KEYS = new Set([
  'publickey',
  'presharedkey',
  'allowedips',
  'endpoint',
  'persistentkeepalive'
]);
const DANGEROUS_KEYS = new Set([
  'preup',
  'postup',
  'predown',
  'postdown',
  'table',
  'saveconfig'
]);

const BASE64_STRICT_RE = /^[A-Za-z0-9+/]{43}=$/;

export function isValidKey(value: string): boolean {
  const v = value.trim();
  if (v.length !== 44 || !BASE64_STRICT_RE.test(v)) {
    return false;
  }
  const bytes = Buffer.from(v, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === v;
}

function isHostname(s: string): boolean {
  if (s.length === 0 || s.length > 253) {
    return false;
  }
  const trimmed = s.endsWith('.') ? s.slice(0, -1) : s;
  if (trimmed.length === 0) {
    return false;
  }
  const labels = trimmed.split('.');
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !/^[A-Za-z0-9-]+$/.test(label)
    ) {
      return false;
    }
  }
  return true;
}

function parseCidrList(value: string, field: string): string[] {
  const items = value
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  if (items.length === 0) {
    throw new WgConfError(`${field} is empty.`);
  }
  const normalized: string[] = [];
  for (const item of items) {
    const slash = item.lastIndexOf('/');
    const addr = slash >= 0 ? item.slice(0, slash) : item;
    const prefixText = slash >= 0 ? item.slice(slash + 1) : null;
    const ipVer = net.isIP(addr);
    if (ipVer === 0) {
      throw new WgConfError(`${field} "${item}" is not a valid IP/CIDR address.`);
    }
    const max = ipVer === 6 ? 128 : 32;
    let prefix = max;
    if (prefixText !== null) {
      if (!/^\d+$/.test(prefixText)) {
        throw new WgConfError(`${field} "${item}" has a non-numeric prefix.`);
      }
      prefix = Number(prefixText);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
        throw new WgConfError(`${field} "${item}" is not a valid IP/CIDR address.`);
      }
    }
    normalized.push(`${addr}/${prefix}`);
  }
  return normalized;
}

export function parseEndpoint(value: string): Endpoint {
  const v = value.trim();
  let host: string;
  let portStr: string;

  if (v.startsWith('[')) {
    const close = v.indexOf(']');
    if (close < 0 || v[close + 1] !== ':') {
      throw new WgConfError('IPv6 endpoint must look like [address]:port.');
    }
    host = v.slice(1, close);
    portStr = v.slice(close + 2);
    if (net.isIPv6(host) === false) {
      throw new WgConfError('The IPv6 address in Endpoint is not valid.');
    }
  } else {
    const idx = v.lastIndexOf(':');
    if (idx < 0) {
      throw new WgConfError('Endpoint must look like host:port (example: au-syd.example.com:443).');
    }
    host = v.slice(0, idx);
    portStr = v.slice(idx + 1);
    if (net.isIPv4(host) === false && !isHostname(host)) {
      throw new WgConfError(`Endpoint host "${host}" is not valid.`);
    }
  }

  if (!/^\d+$/.test(portStr)) {
    throw new WgConfError('Endpoint port is not a number.');
  }
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WgConfError('Endpoint port is outside 1-65535.');
  }
  return { host, port, raw: v };
}

function stripInlineComment(line: string): string {
  let out = line;
  const hashIdx = out.indexOf(' #');
  if (hashIdx >= 0) {
    out = out.slice(0, hashIdx);
  }
  const semiIdx = out.indexOf(' ;');
  if (semiIdx >= 0) {
    out = out.slice(0, semiIdx);
  }
  return out;
}

/**
 * Parse WireGuard `.conf` text into a structured config.
 * Contains private key material; never send the result to renderer or logs.
 */
export function parseWireguardConf(text: string): WgConf {
  if (text.trim().length === 0) {
    throw new WgConfError('The config file is empty.');
  }
  if (Buffer.byteLength(text, 'utf8') > 64 * 1024) {
    throw new WgConfError('The config file is too large (max 64 KB).');
  }

  const interfaces: Map<string, string>[] = [];
  const peers: Map<string, string>[] = [];
  let current: Map<string, string> | null = null;

  const withoutBom = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = withoutBom.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = stripInlineComment(lines[i]).trim();
    if (raw.length === 0 || raw.startsWith('#') || raw.startsWith(';')) {
      continue;
    }
    if (raw.startsWith('[') && raw.endsWith(']') && raw.length > 2) {
      const sectionRaw = raw.slice(1, -1);
      const sectionName = sectionRaw.toLowerCase();
      if (sectionName === 'interface') {
        const map = new Map<string, string>();
        interfaces.push(map);
        current = map;
      } else if (sectionName === 'peer') {
        const map = new Map<string, string>();
        peers.push(map);
        current = map;
      } else {
        throw new WgConfError(
          `Section [${sectionRaw}] is not recognized. A WireGuard config only has [Interface] and [Peer].`
        );
      }
      continue;
    }

    const eq = raw.indexOf('=');
    if (eq < 0 || !current) {
      throw new WgConfError(
        `Line ${i + 1} is not a "Key = value" line inside [Interface]/[Peer].`
      );
    }

    const key = raw.slice(0, eq).trim().toLowerCase();
    const value = raw.slice(eq + 1).trim();
    if (DANGEROUS_KEYS.has(key)) {
      throw new WgConfError(
        `"${key}" is rejected for safety (script/routing commands must not be embedded in a config).`
      );
    }
    if (current.has(key)) {
      throw new WgConfError(`Key "${key}" appears twice in one section.`);
    }
    current.set(key, value);
  }

  if (interfaces.length !== 1) {
    throw new WgConfError('The config must have exactly one [Interface] section.');
  }
  if (peers.length !== 1) {
    throw new WgConfError(
      'The config must have exactly one [Peer] section (one location per profile).'
    );
  }

  const iface = interfaces[0];
  const peer = peers[0];

  for (const key of iface.keys()) {
    if (!INTERFACE_KEYS.has(key)) {
      throw new WgConfError(`Key "${key}" in [Interface] is not recognized and is rejected.`);
    }
  }
  for (const key of peer.keys()) {
    if (!PEER_KEYS.has(key)) {
      throw new WgConfError(`Key "${key}" in [Peer] is not recognized and is rejected.`);
    }
  }

  const privateKeyRaw = iface.get('privatekey');
  if (privateKeyRaw === undefined) {
    throw new WgConfError('[Interface] has no PrivateKey.');
  }
  if (!isValidKey(privateKeyRaw)) {
    throw new WgConfError(
      'PrivateKey is not valid (must be 44-character base64, 32 bytes). Make sure the .conf file is complete and unmodified.'
    );
  }

  const addressRaw = iface.get('address');
  if (addressRaw === undefined) {
    throw new WgConfError('[Interface] has no Address.');
  }
  const address = parseCidrList(addressRaw, 'Address');

  const dns: string[] = [];
  const dnsRaw = iface.get('dns');
  if (dnsRaw !== undefined) {
    for (const d of dnsRaw
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x.length > 0)) {
      if (net.isIP(d) === 0 && !isHostname(d)) {
        throw new WgConfError(`DNS "${d}" is not valid.`);
      }
      dns.push(d);
    }
  }

  let mtu: number | null = null;
  const mtuRaw = iface.get('mtu');
  if (mtuRaw !== undefined) {
    if (!/^\d+$/.test(mtuRaw)) {
      throw new WgConfError('MTU must be a number between 576 and 9000.');
    }
    const parsedMtu = Number(mtuRaw);
    if (!Number.isInteger(parsedMtu) || parsedMtu < 576 || parsedMtu > 9000) {
      throw new WgConfError('MTU must be a number between 576 and 9000.');
    }
    mtu = parsedMtu;
  }

  const publicKeyRaw = peer.get('publickey');
  if (publicKeyRaw === undefined) {
    throw new WgConfError('[Peer] has no PublicKey.');
  }
  if (!isValidKey(publicKeyRaw)) {
    throw new WgConfError('PublicKey is not valid (must be 44-character base64, 32 bytes).');
  }

  let presharedKey: string | null = null;
  const pskRaw = peer.get('presharedkey');
  if (pskRaw !== undefined) {
    if (!isValidKey(pskRaw)) {
      throw new WgConfError('PresharedKey is not valid (must be 44-character base64, 32 bytes).');
    }
    presharedKey = pskRaw.trim();
  }

  const endpointRaw = peer.get('endpoint');
  if (endpointRaw === undefined) {
    throw new WgConfError('[Peer] has no Endpoint (the VPN server address).');
  }
  const endpoint = parseEndpoint(endpointRaw);

  const allowedRaw = peer.get('allowedips');
  if (allowedRaw === undefined) {
    throw new WgConfError('[Peer] has no AllowedIPs.');
  }
  const allowedIps = parseCidrList(allowedRaw, 'AllowedIPs');

  let persistentKeepalive = 25;
  const kaRaw = peer.get('persistentkeepalive');
  if (kaRaw !== undefined) {
    if (!/^\d+$/.test(kaRaw)) {
      throw new WgConfError('PersistentKeepalive must be a number between 0 and 65535.');
    }
    const parsedKa = Number(kaRaw);
    if (!Number.isInteger(parsedKa) || parsedKa < 0 || parsedKa > 65535) {
      throw new WgConfError('PersistentKeepalive must be a number between 0 and 65535.');
    }
    persistentKeepalive = parsedKa;
  }

  return {
    interface: {
      privateKey: privateKeyRaw.trim(),
      address,
      dns,
      mtu
    },
    peer: {
      publicKey: publicKeyRaw.trim(),
      presharedKey,
      endpoint,
      allowedIps,
      persistentKeepalive
    }
  };
}

export function summarizeWgConf(parsed: WgConf): ConfSummary {
  return {
    endpointHost: parsed.peer.endpoint.host,
    endpointPort: parsed.peer.endpoint.port,
    addressCount: parsed.interface.address.length,
    hasPresharedKey: parsed.peer.presharedKey !== null,
    fullTunnel: parsed.peer.allowedIps.includes('0.0.0.0/0')
  };
}

/**
 * Returns true when a DNS entry is a routable IP literal suitable for wireproxy
 * (rejects hostnames, loopback, and unspecified addresses so lookups cannot fall
 * back to the OS resolver).
 */
export function isUsableWireproxyDns(raw: string): boolean {
  const value = String(raw ?? '').trim();
  const ver = net.isIP(value);
  if (ver === 4) {
    return value !== '0.0.0.0' && !value.startsWith('127.');
  }
  if (ver === 6) {
    const lower = value.toLowerCase();
    return lower !== '::' && lower !== '::1' && !/^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(lower);
  }
  return false;
}

/**
 * Generate a wireproxy config exposing userspace WireGuard as a loopback-only SOCKS5
 * proxy. Uses a single CheckAlive target at a 15 s interval to minimize false ICMP stalls,
 * and always emits an IP-literal DNS resolver so wireproxy never falls back to the OS resolver.
 */
export function buildWireproxyConf(parsed: WgConf, socksPort: number): string {
  if (!Number.isInteger(socksPort) || socksPort < 1 || socksPort > 65535) {
    throw new WgConfError('Local SOCKS5 port is not valid.');
  }
  const lines: string[] = [];
  lines.push('[Interface]');
  lines.push(`Address = ${parsed.interface.address.join(', ')}`);
  lines.push(`PrivateKey = ${parsed.interface.privateKey}`);
  const usableDns = parsed.interface.dns.filter(isUsableWireproxyDns);
  if (usableDns.length === 0) {
    const hasIpv4 = parsed.interface.address.some((addr) => !addr.includes(':'));
    lines.push(`DNS = ${hasIpv4 ? '1.1.1.1' : '2606:4700:4700::1111'}`);
  } else {
    lines.push(`DNS = ${usableDns.join(', ')}`);
  }
  if (parsed.interface.mtu !== null) {
    lines.push(`MTU = ${parsed.interface.mtu}`);
  }
  lines.push('CheckAlive = 1.1.1.1');
  lines.push('CheckAliveInterval = 15');
  lines.push('');
  lines.push('[Peer]');
  lines.push(`PublicKey = ${parsed.peer.publicKey}`);
  if (parsed.peer.presharedKey !== null) {
    lines.push(`PresharedKey = ${parsed.peer.presharedKey}`);
  }
  lines.push(`AllowedIPs = ${parsed.peer.allowedIps.join(', ')}`);
  lines.push(`Endpoint = ${parsed.peer.endpoint.raw}`);
  lines.push(`PersistentKeepalive = ${parsed.peer.persistentKeepalive}`);
  lines.push('');
  lines.push('[Socks5]');
  lines.push(`BindAddress = 127.0.0.1:${socksPort}`);
  lines.push('');
  return lines.join('\n');
}

/** Safe profile/account name: strips traversal, control chars, and caps length at 40 code points. */
export function sanitizeName(name: string, fallback: string): string {
  let cleaned = '';
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || '/\\:*?"<>|'.includes(ch)) {
      cleaned += ' ';
    } else {
      cleaned += ch;
    }
  }
  while (cleaned.includes('..')) {
    cleaned = cleaned.replace(/\.\./g, ' ');
  }
  cleaned = cleaned.trim().split(/\s+/).filter(Boolean).join(' ');
  const points = Array.from(cleaned);
  if (points.length > 40) {
    cleaned = points.slice(0, 40).join('').trim();
  }
  return cleaned.length === 0 ? fallback : cleaned;
}
