import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AltRouteError,
  buildSshTunnelArgs,
  buildXrayConfig,
  hostKeyDecision,
  parseSocks5ConnectHeader,
  parseSshHostKeyFingerprint,
  parseXrayLink,
  sshSecretUsesKey,
  summarizeXrayLink,
  validateSshFields
} from '../../electron/dist/network/altroute.js';

const UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';

test('parses VLESS links across TCP, WS, gRPC, HTTPUpgrade, XHTTP, TLS, and REALITY', () => {
  const wsTls = parseXrayLink(
    `vless://${UUID}@edge.example.com:443?type=ws&security=tls&sni=cdn.example.com&host=cdn.example.com&path=%2Fws&fp=chrome#SG%20WS`
  );
  assert.equal(wsTls.protocol, 'vless');
  assert.equal(wsTls.network, 'ws');
  assert.equal(wsTls.security, 'tls');
  assert.equal(wsTls.wsPath, '/ws');
  assert.equal(wsTls.name, 'SG WS');
  assert.ok(!summarizeXrayLink(wsTls).includes(UUID));

  const reality = parseXrayLink(
    `vless://${UUID}@1.2.3.4:443?type=tcp&security=reality&flow=xtls-rprx-vision&pbk=abc123key&sid=deadbeef&sni=example.com&fp=firefox#Reality`
  );
  assert.equal(reality.security, 'reality');
  assert.equal(reality.flow, 'xtls-rprx-vision');
  const xrayReality = buildXrayConfig(reality, 10809);
  assert.deepEqual(xrayReality.inbounds, [
    {
      listen: '127.0.0.1',
      port: 10809,
      protocol: 'socks',
      settings: { auth: 'noauth', udp: false }
    }
  ]);

  const grpc = parseXrayLink(
    `vless://${UUID}@grpc.example.com:443?type=grpc&security=tls&serviceName=svc&mode=multi&authority=auth.example.com`
  );
  assert.equal(grpc.network, 'grpc');
  assert.equal(grpc.grpcService, 'svc');
  assert.equal(grpc.grpcMulti, true);

  const upgrade = parseXrayLink(
    `vless://${UUID}@up.example.com:443?type=httpupgrade&security=tls&path=/up&host=up.example.com`
  );
  assert.equal(upgrade.network, 'httpupgrade');

  const xhttp = parseXrayLink(
    `vless://${UUID}@xh.example.com:443?type=xhttp&security=reality&pbk=pubk&mode=packet-up&path=/xh`
  );
  assert.equal(xhttp.network, 'xhttp');
  assert.equal(xhttp.xhttpMode, 'packet-up');

  const tcpHttp = parseXrayLink(
    `vless://${UUID}@127.0.0.1:8080?type=tcp&security=none&headerType=http&host=a.example.com&path=/test`
  );
  assert.equal(tcpHttp.security, 'none');
  assert.equal(tcpHttp.headerType, 'http');
});

test('rejects invalid VLESS combinations and insecure public VLESS links', () => {
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:80?type=tcp&security=none`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=ws&security=reality&pbk=abc`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=ws&security=tls&flow=xtls-rprx-vision`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=tcp&security=tls&encryption=mlkem`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=kcp&security=tls`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=tcp&security=tls&mode=weird`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=tcp&security=tls&fp=unknownfp`),
    AltRouteError
  );
  assert.throws(
    () => parseXrayLink(`vless://${UUID}@1.2.3.4:443?type=tcp&security=reality`),
    AltRouteError
  );
  assert.throws(() => parseXrayLink('http://example.com'), AltRouteError);
});

test('parses VMess classic base64 JSON (unpadded) and URL forms', () => {
  const payload = Buffer.from(
    JSON.stringify({
      v: '2',
      ps: 'JP VMess',
      add: 'jp.example.com',
      port: '443',
      id: UUID,
      aid: 0,
      scy: 'auto',
      net: 'ws',
      type: 'none',
      host: 'jp.example.com',
      path: '/vm',
      tls: 'tls'
    })
  )
    .toString('base64')
    .replace(/=+$/, '');
  const jsonLink = parseXrayLink(`vmess://${payload}`);
  assert.equal(jsonLink.protocol, 'vmess');
  assert.equal(jsonLink.name, 'JP VMess');
  assert.equal(jsonLink.network, 'ws');
  assert.equal(jsonLink.security, 'tls');
  assert.ok(!summarizeXrayLink(jsonLink).includes(UUID));

  const urlLink = parseXrayLink(
    `vmess://${UUID}@jp.example.com:443?type=ws&security=tls&host=jp.example.com&path=/vm&encryption=aes-128-gcm#JP-URL`
  );
  assert.equal(urlLink.protocol, 'vmess');
  assert.equal(urlLink.cipher, 'aes-128-gcm');
  assert.equal(urlLink.name, 'JP-URL');

  const cfg = buildXrayConfig(urlLink, 10810);
  assert.equal(cfg.outbounds[0].protocol, 'vmess');
  assert.equal(cfg.outbounds[0].settings.vnext[0].users[0].security, 'aes-128-gcm');
});

test('validates SSH fields, TOFU decisions, fingerprint parsing, SOCKS5 headers, and hardened argv', () => {
  validateSshFields('vps.example.com', 22, 'root');
  validateSshFields('203.0.113.9', 2222, 'deploy');
  assert.throws(() => validateSshFields('https://vps.example.com', 22, 'root'), AltRouteError);
  assert.throws(() => validateSshFields('vps.example.com', 0, 'root'), AltRouteError);
  assert.throws(() => validateSshFields('vps.example.com', 22, 'ro ot'), AltRouteError);

  assert.equal(sshSecretUsesKey({ password: 'pw' }), false);
  assert.equal(sshSecretUsesKey({ keyText: '-----BEGIN OPENSSH PRIVATE KEY-----' }), true);

  assert.equal(hostKeyDecision(null, 'SHA256:abc'), 'trust_first_use');
  assert.equal(hostKeyDecision('SHA256:abc', 'SHA256:abc'), 'trusted');
  assert.equal(hostKeyDecision('SHA256:abc', 'SHA256:xyz'), 'changed');

  assert.equal(
    parseSshHostKeyFingerprint('256 SHA256:AbCdEf+123/456= root@vps (ED25519)'),
    'SHA256:AbCdEf+123/456='
  );
  assert.equal(parseSshHostKeyFingerprint('no fingerprint here'), null);

  const domainBuf = Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, 11]),
    Buffer.from('example.com', 'utf8'),
    Buffer.from([0x01, 0xbb])
  ]);
  assert.deepEqual(parseSocks5ConnectHeader(domainBuf), {
    host: 'example.com',
    port: 443,
    consumed: 18
  });

  const ipv4Buf = Buffer.from([0x05, 0x01, 0x00, 0x01, 203, 0, 113, 7, 0, 80]);
  assert.deepEqual(parseSocks5ConnectHeader(ipv4Buf), {
    host: '203.0.113.7',
    port: 80,
    consumed: 10
  });

  const ipv6Buf = Buffer.alloc(22);
  ipv6Buf[0] = 0x05;
  ipv6Buf[1] = 0x01;
  ipv6Buf[3] = 0x04;
  ipv6Buf[19] = 0x01;
  ipv6Buf.writeUInt16BE(22, 20);
  assert.deepEqual(parseSocks5ConnectHeader(ipv6Buf), {
    host: '::1',
    port: 22,
    consumed: 22
  });

  assert.equal(parseSocks5ConnectHeader(Buffer.from([0x05, 0x03, 0x00, 0x01])), null);

  const args = buildSshTunnelArgs({
    host: 'vps.example.com',
    port: 2222,
    username: 'deploy',
    socksPort: 10855,
    identityFile: '/tmp/ssh-key-123.pem',
    knownHostsFile: '/tmp/ssh-known-hosts-123.txt'
  });
  assert.ok(args.includes('127.0.0.1:10855'));
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.includes('ExitOnForwardFailure=yes'));
  assert.ok(args.includes('ServerAliveInterval=30'));
  assert.ok(args.includes('-i'));
  assert.equal(args[args.length - 1], 'deploy@vps.example.com');
});
