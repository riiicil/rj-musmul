import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { Forwarder } = require('../../electron/dist/network/forwarder.js');
const {
  DEFAULT_IP_PROBE_ENDPOINTS,
  probeDirectIp,
  probeThroughForwarder,
  resolveProbeEndpoints
} = require('../../electron/dist/network/ipProbe.js');

function startEchoServer(bodyText) {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' });
      res.end(bodyText);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}/ip`
      });
    });
  });
}

test('resolveProbeEndpoints accepts loopback http override and rejects external or https overrides', () => {
  assert.deepEqual(
    resolveProbeEndpoints('http://127.0.0.1:41234/ip'),
    ['http://127.0.0.1:41234/ip']
  );
  assert.deepEqual(
    resolveProbeEndpoints('http://localhost:41234/ip'),
    ['http://localhost:41234/ip']
  );
  assert.deepEqual(
    resolveProbeEndpoints('https://127.0.0.1:41234/ip'),
    [...DEFAULT_IP_PROBE_ENDPOINTS]
  );
  assert.deepEqual(
    resolveProbeEndpoints('http://evil.example/ip'),
    [...DEFAULT_IP_PROBE_ENDPOINTS]
  );
});

test('probeDirectIp parses valid IPv4/IPv6 responses and rejects non-IP bodies', async () => {
  const v4 = await startEchoServer('203.0.113.7\n');
  const v6 = await startEchoServer('2001:db8::42\n');
  const bad = await startEchoServer('not-an-ip-address');
  try {
    assert.equal(await probeDirectIp(2000, [v4.url]), '203.0.113.7');
    assert.equal(await probeDirectIp(2000, [v6.url]), '2001:db8::42');
    assert.equal(await probeDirectIp(2000, [bad.url]), null);
  } finally {
    v4.server.close();
    v6.server.close();
    bad.server.close();
  }
});

test('probeThroughForwarder blocks when forwarder is blocked and succeeds when direct loopback is allowed', async () => {
  const echo = await startEchoServer('198.51.100.88\n');
  const echoPort = Number(new URL(echo.url).port);
  const fwd = await Forwarder.start();
  try {
    // Default blocked mode must return null.
    assert.equal(await probeThroughForwarder(fwd.proxyUrl(), 2000, [echo.url]), null);

    // Direct mode with explicitly registered loopback port returns echoed IP.
    fwd.allowLoopbackPort(echoPort);
    fwd.setMode({ kind: 'direct' });
    assert.equal(
      await probeThroughForwarder(fwd.proxyUrl(), 2000, [echo.url]),
      '198.51.100.88'
    );
  } finally {
    await fwd.close();
    echo.server.close();
  }
});
