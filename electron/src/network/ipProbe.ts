// Zero-dependency public IP prober for fail-closed route verification.
// Probes direct baseline IP and exit IP through a local SOCKS5 forwarder using
// ATYP=0x03 (domain name) so DNS resolution stays on the tunnel/proxy side.
//
// Ported and adapted from bahan/muse-deck/src-tauri/src/ip.rs.
// English-only, zero native emoji.

import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import type { IpProber } from './hybridRouter';

export const DEFAULT_IP_PROBE_ENDPOINTS: readonly string[] = [
  'https://api.ipify.org',
  'https://api64.ipify.org',
  'https://icanhazip.com'
];

const MAX_RESPONSE_BYTES = 1024;
const DEFAULT_TIMEOUT_MS = 6000;

/**
 * Returns probe endpoints. Honors RJ_MUSMUL_IP_PROBE_URL only when it is a
 * plain http:// loopback URL (127.0.0.1 or localhost) for offline testing.
 */
export function resolveProbeEndpoints(
  envValue: string | undefined = process.env.RJ_MUSMUL_IP_PROBE_URL
): string[] {
  const raw = String(envValue ?? '').trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      if (parsed.protocol === 'http:' && isLoopback) {
        return [parsed.toString()];
      }
    } catch {
      // Ignore malformed override and fall back to default HTTPS endpoints.
    }
  }
  return [...DEFAULT_IP_PROBE_ENDPOINTS];
}

function parseValidIp(raw: string): string | null {
  const trimmed = raw.trim();
  return net.isIP(trimmed) !== 0 ? trimmed : null;
}

function fetchDirectOnce(endpoint: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      resolve(null);
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (val: string | null): void => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    const req = client.get(
      parsed,
      {
        headers: {
          Connection: 'close',
          'User-Agent': 'RJMusmul/0.1'
        }
      },
      (res) => {
        if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(parseValidIp(Buffer.concat(chunks).toString('utf8')));
        });
        res.on('error', () => finish(null));
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

export async function probeDirectIp(
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  endpoints: readonly string[] = resolveProbeEndpoints()
): Promise<string | null> {
  for (const endpoint of endpoints) {
    const ip = await fetchDirectOnce(endpoint, timeoutMs);
    if (ip) {
      return ip;
    }
  }
  return null;
}

function readExact(socket: net.Socket, count: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tryRead = (): void => {
      const data = socket.read(count) as Buffer | null;
      if (data && data.length === count) {
        cleanup();
        resolve(data);
      }
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error('Socket closed unexpectedly.'));
    };
    const cleanup = (): void => {
      socket.removeListener('readable', tryRead);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };
    socket.on('readable', tryRead);
    socket.once('error', onError);
    socket.once('close', onClose);
    tryRead();
  });
}

function decodeChunkedBody(buf: Buffer): Buffer | null {
  const out: Buffer[] = [];
  let offset = 0;
  let total = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) {
      return null;
    }
    const sizeHex = buf.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim();
    const size = Number.parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size < 0) {
      return null;
    }
    if (size === 0) {
      return Buffer.concat(out);
    }
    const start = lineEnd + 2;
    const end = start + size;
    if (end > buf.length) {
      return null;
    }
    total += size;
    if (total > MAX_RESPONSE_BYTES) {
      return null;
    }
    out.push(buf.subarray(start, end));
    offset = end + 2;
  }
  return Buffer.concat(out);
}

function extractHttpBody(raw: Buffer): string | null {
  const sep = raw.indexOf('\r\n\r\n');
  if (sep === -1) {
    return null;
  }
  const head = raw.subarray(0, sep).toString('latin1');
  const lines = head.split('\r\n');
  const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(lines[0] ?? '');
  if (!statusMatch) {
    return null;
  }
  const status = Number(statusMatch[1]);
  if (status < 200 || status >= 300) {
    return null;
  }
  let body = raw.subarray(sep + 4);
  if (/^transfer-encoding:\s*chunked\b/im.test(head)) {
    const decoded = decodeChunkedBody(body);
    if (!decoded) {
      return null;
    }
    body = decoded;
  }
  if (body.length > MAX_RESPONSE_BYTES) {
    return null;
  }
  return body.toString('utf8');
}

function fetchViaSocks5Once(
  socksHost: string,
  socksPort: number,
  endpoint: string,
  timeoutMs: number
): Promise<string | null> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL(endpoint);
    } catch {
      resolve(null);
      return;
    }

    const isTls = target.protocol === 'https:';
    if (!isTls && target.protocol !== 'http:') {
      resolve(null);
      return;
    }

    const targetHost = target.hostname;
    const targetPort = target.port ? Number(target.port) : isTls ? 443 : 80;
    const hostBytes = Buffer.from(targetHost, 'utf8');
    if (hostBytes.length === 0 || hostBytes.length > 255 || !Number.isInteger(targetPort)) {
      resolve(null);
      return;
    }

    let settled = false;
    let rawSocket: net.Socket | null = null;
    let activeStream: net.Socket | tls.TLSSocket | null = null;

    const timer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    const finish = (value: string | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        activeStream?.destroy();
      } catch {
        // Ignore teardown errors.
      }
      try {
        rawSocket?.destroy();
      } catch {
        // Ignore teardown errors.
      }
      resolve(value);
    };

    rawSocket = net.connect({ host: socksHost, port: socksPort });
    rawSocket.on('error', () => finish(null));

    rawSocket.once('connect', async () => {
      try {
        if (!rawSocket) {
          finish(null);
          return;
        }
        // SOCKS5 no-auth greeting.
        rawSocket.write(Buffer.from([0x05, 0x01, 0x00]));
        const greeting = await readExact(rawSocket, 2);
        if (greeting[0] !== 0x05 || greeting[1] !== 0x00) {
          finish(null);
          return;
        }

        // SOCKS5 CONNECT with ATYP=0x03 (domain name, resolved remotely).
        const reqBuf = Buffer.alloc(7 + hostBytes.length);
        reqBuf[0] = 0x05;
        reqBuf[1] = 0x01;
        reqBuf[2] = 0x00;
        reqBuf[3] = 0x03;
        reqBuf[4] = hostBytes.length;
        hostBytes.copy(reqBuf, 5);
        reqBuf.writeUInt16BE(targetPort, 5 + hostBytes.length);
        rawSocket.write(reqBuf);

        const head = await readExact(rawSocket, 4);
        if (head[0] !== 0x05 || head[1] !== 0x00) {
          finish(null);
          return;
        }
        const atyp = head[3];
        if (atyp === 0x01) {
          await readExact(rawSocket, 6);
        } else if (atyp === 0x04) {
          await readExact(rawSocket, 18);
        } else if (atyp === 0x03) {
          const lenBuf = await readExact(rawSocket, 1);
          await readExact(rawSocket, lenBuf[0] + 2);
        } else {
          finish(null);
          return;
        }

        const stream: net.Socket | tls.TLSSocket = isTls
          ? tls.connect({ socket: rawSocket, servername: targetHost })
          : rawSocket;
        activeStream = stream;

        const sendHttp = (): void => {
          const reqPath = `${target.pathname || '/'}${target.search || ''}`;
          const hostHeader = target.port ? `${targetHost}:${targetPort}` : targetHost;
          const httpReq =
            `GET ${reqPath} HTTP/1.1\r\n` +
            `Host: ${hostHeader}\r\n` +
            `User-Agent: RJMusmul/0.1\r\n` +
            `Connection: close\r\n\r\n`;
          stream.write(httpReq);
        };

        const chunks: Buffer[] = [];
        let total = 0;
        const maxWire = 8192;
        stream.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxWire) {
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () => {
          const body = extractHttpBody(Buffer.concat(chunks));
          finish(body !== null ? parseValidIp(body) : null);
        });
        stream.on('error', () => finish(null));

        if (isTls) {
          (stream as tls.TLSSocket).once('secureConnect', sendHttp);
        } else {
          sendHttp();
        }
      } catch {
        finish(null);
      }
    });
  });
}

export async function probeThroughForwarder(
  proxyUrl: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  endpoints: readonly string[] = resolveProbeEndpoints()
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'socks5:' && parsed.protocol !== 'socks5h:') {
    return null;
  }
  const socksPort = Number(parsed.port);
  if (!Number.isInteger(socksPort) || socksPort < 1 || socksPort > 65535) {
    return null;
  }
  const socksHost = parsed.hostname;
  if (socksHost !== '127.0.0.1' && socksHost !== 'localhost') {
    return null;
  }

  for (const endpoint of endpoints) {
    const ip = await fetchViaSocks5Once(socksHost, socksPort, endpoint, timeoutMs);
    if (ip) {
      return ip;
    }
  }
  return null;
}

export function createIpProber(timeoutMs: number = DEFAULT_TIMEOUT_MS): IpProber {
  return {
    probeDirectIp: () => probeDirectIp(timeoutMs),
    probeThroughForwarder: (proxyUrl: string) => probeThroughForwarder(proxyUrl, timeoutMs)
  };
}
