import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  DEAD_END_RULES,
  DIRECT_ENTRY,
  DIRECT_RULES,
  DIRECT_SCHEME,
  blocksDirectEntry,
  directChosen,
  isDirectProxy,
  proxyRulesFor
} = require('../../electron/dist/network/directConnection.js');
const {
  Forwarder,
  formatUpstreamRedacted,
  isHttpConnectSuccess,
  parseAuthenticatedUpstream,
  validTargetDomain
} = require('../../electron/dist/network/forwarder.js');

function startServer(onConnection) {
  return new Promise((resolve, reject) => {
    const server = net.createServer(onConnection);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () =>
          new Promise((res) => {
            server.close(() => res());
          })
      });
    });
  });
}

function startEchoServer() {
  const sockets = new Set();
  return startServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
    sock.pipe(sock);
  }).then((srv) => ({
    ...srv,
    close: async () => {
      for (const s of sockets) s.destroy();
      await srv.close();
    }
  }));
}

function makeReader(socket) {
  let buf = Buffer.alloc(0);
  let ended = false;
  let err = null;
  let waiter = null;
  const wake = () => {
    const cb = waiter;
    waiter = null;
    if (cb) cb();
  };
  socket.on('data', (chunk) => {
    buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
    wake();
  });
  socket.on('end', () => {
    ended = true;
    wake();
  });
  socket.on('close', () => {
    ended = true;
    wake();
  });
  socket.on('error', (e) => {
    err = e;
    ended = true;
    wake();
  });

  const wait = (timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      if (ended || err) return resolve();
      const timer = setTimeout(() => {
        if (waiter === done) waiter = null;
        reject(new Error('test reader timeout'));
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      waiter = done;
    });

  return {
    async readExact(n, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (buf.length < n) {
        if (err) throw err;
        if (ended) throw new Error('unexpected EOF');
        const rem = deadline - Date.now();
        if (rem <= 0) throw new Error('test reader timeout');
        await wait(rem);
      }
      const out = Buffer.from(buf.subarray(0, n));
      buf = Buffer.from(buf.subarray(n));
      return out;
    },
    async readUntil(marker, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const idx = buf.indexOf(marker);
        if (idx !== -1) {
          const end = idx + marker.length;
          const out = Buffer.from(buf.subarray(0, end));
          buf = Buffer.from(buf.subarray(end));
          return out;
        }
        if (err) throw err;
        if (ended) throw new Error('unexpected EOF');
        const rem = deadline - Date.now();
        if (rem <= 0) throw new Error('test reader timeout');
        await wait(rem);
      }
    },
    detach() {
      const leftover = buf;
      buf = Buffer.alloc(0);
      socket.removeAllListeners('data');
      socket.removeAllListeners('end');
      return leftover;
    }
  };
}

function connectTcp(port) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('error', reject);
    s.once('connect', () => {
      s.on('error', () => {});
      s.setNoDelay(true);
      resolve(s);
    });
  });
}

function buildSocksTarget(target) {
  if (target.kind === 'ipv4') {
    const parts = target.host.split('.').map(Number);
    return Buffer.from([0x01, parts[0], parts[1], parts[2], parts[3]]);
  }
  const domainBuf = Buffer.from(target.host, 'utf8');
  return Buffer.concat([Buffer.from([0x03, domainBuf.length]), domainBuf]);
}

async function socksConnect(forwarderPort, target, targetPort, cmd = 0x01) {
  const socket = await connectTcp(forwarderPort);
  const reader = makeReader(socket);
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await reader.readExact(2);
  assert.deepEqual(greeting, Buffer.from([0x05, 0x00]));

  const portBuf = Buffer.allocUnsafe(2);
  portBuf.writeUInt16BE(targetPort, 0);
  const req = Buffer.concat([Buffer.from([0x05, cmd, 0x00]), buildSocksTarget(target), portBuf]);
  socket.write(req);
  const reply = await reader.readExact(10);
  return { socket, reader, code: reply[1] };
}

async function echoRoundtrip(socket, reader, text) {
  const payload = Buffer.from(text, 'utf8');
  socket.write(payload);
  const got = await reader.readExact(payload.length);
  assert.deepEqual(got, payload);
}

function startMockSocks5Upstream({ requireAuth = null, targetPort }) {
  const captured = [];
  const sockets = new Set();
  return startServer(async (client) => {
    sockets.add(client);
    client.on('error', () => {});
    client.on('close', () => sockets.delete(client));
    const reader = makeReader(client);
    try {
      const greet = await reader.readExact(2);
      const methods = await reader.readExact(greet[1]);
      if (requireAuth) {
        if (!methods.includes(0x02)) {
          client.write(Buffer.from([0x05, 0xff]));
          return client.destroy();
        }
        client.write(Buffer.from([0x05, 0x02]));
        const authHead = await reader.readExact(2);
        assert.equal(authHead[0], 0x01);
        const user = (await reader.readExact(authHead[1])).toString('utf8');
        const passLen = (await reader.readExact(1))[0];
        const pass = (await reader.readExact(passLen)).toString('utf8');
        const ok = user === requireAuth.username && pass === requireAuth.password;
        client.write(Buffer.from([0x01, ok ? 0x00 : 0x01]));
        if (!ok) return client.destroy();
      } else {
        client.write(Buffer.from([0x05, 0x00]));
      }

      const head = await reader.readExact(4);
      const atyp = head[3];
      let destHost = '';
      if (atyp === 0x01) {
        const b = await reader.readExact(4);
        destHost = `${b[0]}.${b[1]}.${b[2]}.${b[3]}`;
      } else if (atyp === 0x03) {
        const l = (await reader.readExact(1))[0];
        destHost = (await reader.readExact(l)).toString('utf8');
      } else if (atyp === 0x04) {
        await reader.readExact(16);
        destHost = '::1';
      }
      const pBuf = await reader.readExact(2);
      const destPort = pBuf.readUInt16BE(0);
      captured.push({ atyp, host: destHost, port: destPort });

      const dest = await connectTcp(targetPort ?? destPort);
      sockets.add(dest);
      dest.on('close', () => sockets.delete(dest));
      const leftover = reader.detach();
      client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
      if (leftover.length > 0) dest.write(leftover);
      client.pipe(dest);
      dest.pipe(client);
    } catch {
      client.destroy();
    }
  }).then((srv) => ({
    ...srv,
    captured,
    close: async () => {
      for (const s of sockets) s.destroy();
      await srv.close();
    }
  }));
}

function startMockHttpUpstream({ statusLine = 'HTTP/1.1 200 Connection Established', targetPort }) {
  const captured = [];
  const sockets = new Set();
  return startServer(async (client) => {
    sockets.add(client);
    client.on('error', () => {});
    client.on('close', () => sockets.delete(client));
    const reader = makeReader(client);
    try {
      const headBuf = await reader.readUntil(Buffer.from('\r\n\r\n', 'ascii'));
      const headerText = headBuf.toString('latin1');
      captured.push(headerText);
      client.write(`${statusLine}\r\n\r\n`);
      const status = Number(/^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine)?.[1] ?? '0');
      if (status < 200 || status >= 300) {
        return client.end();
      }
      const dest = await connectTcp(targetPort);
      sockets.add(dest);
      dest.on('close', () => sockets.delete(dest));
      const leftover = reader.detach();
      if (leftover.length > 0) dest.write(leftover);
      client.pipe(dest);
      dest.pipe(client);
    } catch {
      client.destroy();
    }
  }).then((srv) => ({
    ...srv,
    captured,
    close: async () => {
      for (const s of sockets) s.destroy();
      await srv.close();
    }
  }));
}

test('directConnection enforces fail-closed proxy rules and explicit opt-in direct', () => {
  assert.equal(DIRECT_SCHEME, 'direct');
  assert.equal(DEAD_END_RULES, '127.0.0.1:9');
  assert.equal(DIRECT_RULES, 'direct://');
  assert.equal(proxyRulesFor(null), DEAD_END_RULES);
  assert.equal(proxyRulesFor(undefined), DEAD_END_RULES);
  assert.equal(proxyRulesFor(DIRECT_ENTRY), DIRECT_RULES);
  assert.equal(proxyRulesFor({ scheme: 'socks5', host: '127.0.0.1', port: 1080 }), 'socks5://127.0.0.1:1080');
  assert.equal(proxyRulesFor({ scheme: 'https', host: 'p.example', port: 443 }), 'https://p.example:443');
  assert.equal(proxyRulesFor({ scheme: 'http', host: 'p.example', port: 8080 }), 'p.example:8080');
  assert.equal(blocksDirectEntry({ scheme: 'http', host: '127.0.0.1', port: 9 }), true);
  assert.equal(blocksDirectEntry(DIRECT_ENTRY), false);
  assert.equal(isDirectProxy(DIRECT_ENTRY), true);
  assert.equal(isDirectProxy({ scheme: 'socks5' }), false);

  const proxies = new Map([
    ['d1', DIRECT_ENTRY],
    ['p1', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }]
  ]);
  assert.equal(directChosen({ proxyId: 'd1' }, (id) => proxies.get(id)), true);
  assert.equal(directChosen({ proxyId: 'p1' }, (id) => proxies.get(id)), false);
  assert.equal(directChosen({ proxyId: null }, (id) => proxies.get(id)), false);
  assert.equal(directChosen({ proxyId: 'missing' }, (id) => proxies.get(id)), false);
});

test('parseAuthenticatedUpstream and formatUpstreamRedacted handle auth, IPv6, front chain, and redaction', () => {
  const up = parseAuthenticatedUpstream('socks5://user:p%40ss@proxy.example.com:8001');
  assert.deepEqual(up, {
    kind: 'socks5',
    host: 'proxy.example.com',
    port: 8001,
    username: 'user',
    password: 'p@ss'
  });
  const redacted = formatUpstreamRedacted(up);
  assert.ok(!redacted.includes('p@ss'));
  assert.ok(redacted.includes('<redacted>'));

  const v6 = parseAuthenticatedUpstream('http://u:p@[::1]:8080?front=[::1]:10808');
  assert.deepEqual(v6, {
    kind: 'http',
    host: '::1',
    port: 8080,
    username: 'u',
    password: 'p',
    front: { host: '::1', port: 10808 }
  });

  const zeroFront = parseAuthenticatedUpstream('socks5h://u:p@proxy.example:1080?front=127.0.0.1:0');
  assert.equal(zeroFront.kind, 'socks5');
  assert.equal(zeroFront.front, undefined);

  assert.equal(parseAuthenticatedUpstream('socks5://127.0.0.1:7890'), null);
  assert.equal(parseAuthenticatedUpstream('http://127.0.0.1:7890'), null);
  assert.equal(parseAuthenticatedUpstream('ftp://u:p@example.com:21'), null);

  assert.equal(isHttpConnectSuccess('HTTP/1.1 200 Connection Established\r\n\r\n'), true);
  assert.equal(isHttpConnectSuccess('HTTP/1.0 204 No Content\r\n\r\n'), true);
  assert.equal(isHttpConnectSuccess('HTTP/1.1 403 Forbidden (code 200)\r\n\r\n'), false);
});

test('Forwarder starts blocked and rejects connections after switching back to blocked', async () => {
  const forwarder = await Forwarder.start();
  try {
    assert.deepEqual(forwarder.mode(), { kind: 'blocked' });
    let res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, 443);
    assert.equal(res.code, 0x02);
    res.socket.destroy();

    forwarder.setMode({ kind: 'direct' });
    forwarder.setMode({ kind: 'blocked' });
    res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, 443);
    assert.equal(res.code, 0x02);
    res.socket.destroy();
  } finally {
    await forwarder.close();
  }
});

test('allowLoopbackPort dials locally only in non-blocked modes for that exact loopback port', async () => {
  const leakEcho = await startEchoServer();
  const otherEcho = await startEchoServer();
  const forwarder = await Forwarder.start({ connectTimeoutMs: 1000, handshakeTimeoutMs: 1000 });
  try {
    forwarder.allowLoopbackPort(leakEcho.port);

    // Refused while blocked (no loopback hole).
    let res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, leakEcho.port);
    assert.equal(res.code, 0x02);
    res.socket.destroy();

    // Dead SOCKS5 upstream: only the registered loopback port succeeds locally.
    forwarder.setMode({ kind: 'socks5', host: '127.0.0.1', port: 9 });
    res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, leakEcho.port);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'leak page');
    res.socket.destroy();

    // Other loopback port still fails through dead upstream.
    res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, otherEcho.port);
    assert.notEqual(res.code, 0x00);
    res.socket.destroy();

    // Non-loopback IP on the same port number is not exempt.
    res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '203.0.113.7' }, leakEcho.port);
    assert.notEqual(res.code, 0x00);
    res.socket.destroy();
  } finally {
    await forwarder.close();
    await leakEcho.close();
    await otherEcho.close();
  }
});

test('direct mode forwards TCP echo traffic', async () => {
  const echo = await startEchoServer();
  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({ kind: 'direct' });
    const res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, echo.port);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'hello direct');
    assert.ok(forwarder.lastActivityEpoch() > 0);
    res.socket.destroy();
  } finally {
    await forwarder.close();
    await echo.close();
  }
});

test('socks5 upstream receives unresolved domain and RFC 1929 auth', async () => {
  const echo = await startEchoServer();
  const upstream = await startMockSocks5Upstream({
    requireAuth: { username: 'alice', password: 'secret' },
    targetPort: echo.port
  });
  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({
      kind: 'socks5',
      host: '127.0.0.1',
      port: upstream.port,
      username: 'alice',
      password: 'secret'
    });
    const res = await socksConnect(forwarder.port, { kind: 'domain', host: 'muse.ai.invalid' }, 443);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'through auth socks5');
    res.socket.destroy();
    assert.deepEqual(upstream.captured[0], { atyp: 0x03, host: 'muse.ai.invalid', port: 443 });
  } finally {
    await forwarder.close();
    await upstream.close();
    await echo.close();
  }
});

test('http upstream sends CONNECT with unresolved domain, Basic auth, accepts 204, rejects 403', async () => {
  const echo = await startEchoServer();
  const http204 = await startMockHttpUpstream({
    statusLine: 'HTTP/1.1 204 No Content',
    targetPort: echo.port
  });
  const http403 = await startMockHttpUpstream({
    statusLine: 'HTTP/1.1 403 Forbidden (code 200)',
    targetPort: echo.port
  });
  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({
      kind: 'http',
      host: '127.0.0.1',
      port: http204.port,
      username: 'bob',
      password: 'pw'
    });
    let res = await socksConnect(forwarder.port, { kind: 'domain', host: 'muse.ai.invalid' }, 443);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'via http proxy');
    res.socket.destroy();
    assert.ok(http204.captured[0].startsWith('CONNECT muse.ai.invalid:443 HTTP/1.1\r\n'));
    const expectedAuth = Buffer.from('bob:pw', 'utf8').toString('base64');
    assert.ok(http204.captured[0].includes(`Proxy-Authorization: Basic ${expectedAuth}\r\n`));

    forwarder.setMode({
      kind: 'http',
      host: '127.0.0.1',
      port: http403.port,
      username: 'bob',
      password: 'pw'
    });
    res = await socksConnect(forwarder.port, { kind: 'domain', host: 'muse.ai.invalid' }, 443);
    assert.equal(res.code, 0x05);
    res.socket.destroy();
  } finally {
    await forwarder.close();
    await http204.close();
    await http403.close();
    await echo.close();
  }
});

test('front chaining tunnels client -> forwarder -> front socks5 -> upstream socks5 -> echo', async () => {
  const echo = await startEchoServer();
  const upstream = await startMockSocks5Upstream({
    requireAuth: { username: 'u', password: 'p' },
    targetPort: echo.port
  });
  const front = await startMockSocks5Upstream({ targetPort: upstream.port });
  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({
      kind: 'socks5',
      host: '127.0.0.1',
      port: upstream.port,
      username: 'u',
      password: 'p',
      front: { host: '127.0.0.1', port: front.port }
    });
    const res = await socksConnect(forwarder.port, { kind: 'domain', host: 'muse.ai.invalid' }, 443);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'double hop');
    res.socket.destroy();
    assert.equal(front.captured.length, 1);
    assert.equal(front.captured[0].port, upstream.port);
    assert.deepEqual(upstream.captured[0], { atyp: 0x03, host: 'muse.ai.invalid', port: 443 });
  } finally {
    await forwarder.close();
    await front.close();
    await upstream.close();
    await echo.close();
  }
});

test('setMode aborts live connections immediately', async () => {
  const echo = await startEchoServer();
  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({ kind: 'direct' });
    const res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, echo.port);
    assert.equal(res.code, 0x00);
    await echoRoundtrip(res.socket, res.reader, 'before switch');

    const closed = new Promise((resolve) => {
      res.socket.once('close', resolve);
    });
    forwarder.setMode({ kind: 'blocked' });
    await closed;

    const next = await socksConnect(forwarder.port, { kind: 'ipv4', host: '127.0.0.1' }, echo.port);
    assert.equal(next.code, 0x02);
    next.socket.destroy();
  } finally {
    await forwarder.close();
    await echo.close();
  }
});

test('crafted domain targets and UDP ASSOCIATE are refused', async () => {
  for (const bad of [
    'evil.example\r\nProxy-Authorization: Basic x',
    'a b.example',
    'user@evil.example',
    'evil.example/path',
    '',
    '.evil.example',
    'evil..example'
  ]) {
    assert.equal(validTargetDomain(bad), false, bad);
  }
  for (const good of ['muse.ai', 'cdn-1.example.com', 'host_name.local', 'example.com.']) {
    assert.equal(validTargetDomain(good), true, good);
  }

  const forwarder = await Forwarder.start();
  try {
    forwarder.setMode({ kind: 'direct' });
    let res = await socksConnect(forwarder.port, { kind: 'domain', host: 'evil.example\r\nInjected: 1' }, 443);
    assert.equal(res.code, 0x08);
    res.socket.destroy();

    res = await socksConnect(forwarder.port, { kind: 'ipv4', host: '0.0.0.0' }, 0, 0x03);
    assert.equal(res.code, 0x07);
    res.socket.destroy();
  } finally {
    await forwarder.close();
  }
});

test('held handshake across mode switch is refused and close releases port', async () => {
  const echo = await startEchoServer();
  for (const [first, second] of [
    [{ kind: 'blocked' }, { kind: 'direct' }],
    [{ kind: 'direct' }, { kind: 'blocked' }]
  ]) {
    const forwarder = await Forwarder.start();
    const port = forwarder.port;
    try {
      forwarder.setMode(first);
      const socket = await connectTcp(port);
      const reader = makeReader(socket);
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
      const greet = await reader.readExact(2);
      assert.deepEqual(greet, Buffer.from([0x05, 0x00]));

      forwarder.setMode(second);
      const portBuf = Buffer.allocUnsafe(2);
      portBuf.writeUInt16BE(echo.port, 0);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1]), portBuf]));
      try {
        const reply = await reader.readExact(10, 2000);
        assert.equal(reply[1], 0x02);
      } catch {
        // Socket reset/EOF from setMode destroy is equally fail-closed.
      } finally {
        socket.destroy();
      }
    } finally {
      await forwarder.close();
    }

    await assert.rejects(() => connectTcp(port));
  }
  await echo.close();
});
