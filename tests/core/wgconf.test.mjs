import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WgConfError,
  buildWireproxyConf,
  isUsableWireproxyDns,
  isValidKey,
  parseEndpoint,
  parseWireguardConf,
  sanitizeName,
  summarizeWgConf
} from '../../electron/dist/network/wgconf.js';

// Throwaway test keys (valid 32-byte base64). Not real credentials.
const PRIV = 'uCTIK+56CPyCvwJxmU5dBfuyJvPuSXAq1FzHdnIxe1Q=';
const PUB = 'QP+A67Z2UBrMgvNIdHv8gPel5URWNLS4B3ZQ2hQIZlg=';
const PSK = 'UItQuvLsyh50ucXHfjF0bbR4IIpVBd74lwKc8uIPXXs=';

function makeConf(interfaceExtra = '', peerExtra = '', endpoint = 'au-syd.example.com:443') {
  return `[Interface]\nPrivateKey = ${PRIV}\nAddress = 10.200.200.2/32\n${interfaceExtra}\n[Peer]\nPublicKey = ${PUB}\n${peerExtra}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = ${endpoint}\n`;
}

test('parses Windscribe, Surfshark, NordVPN, Mullvad, and Proton shapes', () => {
  const windscribe = parseWireguardConf(
    makeConf('DNS = 10.255.255.1\nMTU = 1280', `PresharedKey = ${PSK}`, 'au-syd.windscribe.com:443')
  );
  assert.equal(windscribe.peer.endpoint.port, 443);
  assert.equal(windscribe.interface.mtu, 1280);
  assert.equal(summarizeWgConf(windscribe).fullTunnel, true);
  assert.equal(summarizeWgConf(windscribe).hasPresharedKey, true);

  const surfshark = parseWireguardConf(
    makeConf('DNS = 162.252.172.57, 149.154.159.92', '', 'au-syd.prod.surfshark.com:51820')
  );
  assert.equal(surfshark.interface.dns.length, 2);
  assert.equal(surfshark.peer.presharedKey, null);

  const nordvpn = parseWireguardConf(
    makeConf('DNS = 103.86.96.100, 103.86.99.100', 'PersistentKeepalive = 25', 'us8660.nordvpn.com:51820')
  );
  assert.equal(nordvpn.peer.persistentKeepalive, 25);

  const mullvad = parseWireguardConf(
    `[Interface]\nPrivateKey = ${PRIV}\nAddress = 10.64.0.2/32, fc00:bbbb:bbbb:bb01::1:2/128\nDNS = 10.64.0.1\n[Peer]\nPublicKey = ${PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = 185.213.154.66:51820\n`
  );
  assert.equal(mullvad.interface.address.length, 2);

  const proton = parseWireguardConf(
    `[Interface]\nPrivateKey = ${PRIV}\nAddress = 10.2.0.2/32\nDNS = 10.2.0.1\nMTU = 1280\n[Peer]\nPublicKey = ${PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = 185.159.157.131:51820\nPersistentKeepalive = 25\n`
  );
  assert.deepEqual(proton.interface.dns, ['10.2.0.1']);
  assert.equal(proton.peer.endpoint.port, 51820);
});

test('rejects dangerous script and routing keys', () => {
  for (const keyLine of [
    'PostUp = rm -rf /',
    'PreUp = evil',
    'PreDown = evil',
    'PostDown = evil',
    'Table = off',
    'SaveConfig = true'
  ]) {
    assert.throws(
      () => parseWireguardConf(makeConf(keyLine, '', 'example.com:51820')),
      (err) => err instanceof WgConfError && err.message.includes('rejected for safety')
    );
  }
});

test('rejects unknown keys/sections, duplicates, and bad keys without leaking values', () => {
  assert.throws(() => parseWireguardConf(makeConf('FwMark = 123', '', 'example.com:51820')), WgConfError);
  assert.throws(
    () => parseWireguardConf(`${makeConf()}\n[Socks5]\nBindAddress = 127.0.0.1:1080\n`),
    WgConfError
  );
  assert.throws(() => parseWireguardConf(''), WgConfError);
  assert.throws(() => parseWireguardConf(makeConf('DNS = 1.1.1.1\nDNS = 8.8.8.8')), WgConfError);
  assert.throws(
    () =>
      parseWireguardConf(
        `${makeConf()}\n[Peer]\nPublicKey = ${PUB}\nAllowedIPs = 0.0.0.0/0\nEndpoint = example.com:51820\n`
      ),
    WgConfError
  );
  assert.throws(
    () => parseWireguardConf(makeConf().replace(PRIV, 'secret-not-a-key')),
    (err) => err instanceof WgConfError && !err.message.includes('secret-not-a-key')
  );
  assert.equal(isValidKey(PRIV), true);
  assert.equal(isValidKey('not-a-key'), false);
  assert.equal(isValidKey('A'.repeat(42) + 'B='), false); // non-canonical padding bits
  assert.equal(isValidKey('AAAA'), false);
});

test('handles CRLF, BOM, inline comments, bare CIDRs, IPv6 endpoints, and IPv6-only warning', () => {
  const raw =
    `\uFEFF# config\r\n[Interface]\r\nPrivateKey=${PRIV}\r\nAddress = 10.200.200.2 # home\r\nDNS = 10.255.255.1\r\n\r\n` +
    `[Peer]\r\nPublicKey = ${PUB}\r\nPresharedKey = ${PSK} ; shared\r\nAllowedIPs = 0.0.0.0/0\r\nEndpoint = au-syd.example.com.:443\r\n`;
  const parsed = parseWireguardConf(raw);
  assert.deepEqual(parsed.interface.address, ['10.200.200.2/32']);
  assert.equal(summarizeWgConf(parsed).fullTunnel, true);

  assert.equal(parseEndpoint('[2001:db8::1]:443').port, 443);
  assert.throws(() => parseEndpoint('example.com'), WgConfError);
  assert.throws(() => parseEndpoint('example.com:0'), WgConfError);
  assert.throws(() => parseEndpoint('example.com:70000'), WgConfError);
  assert.throws(() => parseEndpoint('-bad-.com:443'), WgConfError);

  const v6Only = parseWireguardConf(makeConf().replace('0.0.0.0/0, ::/0', '::/0'));
  assert.equal(summarizeWgConf(v6Only).fullTunnel, false);
});

test('buildWireproxyConf binds localhost with single CheckAlive and interval 15', () => {
  const parsed = parseWireguardConf(makeConf('DNS = 10.255.255.1', '', 'example.com:443'));
  const conf = buildWireproxyConf(parsed, 25344);
  assert.ok(conf.includes('BindAddress = 127.0.0.1:25344'));
  assert.ok(conf.includes('DNS = 10.255.255.1'));
  assert.ok(conf.includes('CheckAlive = 1.1.1.1'));
  assert.ok(conf.includes('CheckAliveInterval = 15'));
  assert.ok(conf.includes('PersistentKeepalive = 25'));
  assert.throws(() => buildWireproxyConf(parsed, 0), WgConfError);
});

test('UP-02: buildWireproxyConf hardens DNS so wireproxy never falls back to system resolver', () => {
  assert.equal(isUsableWireproxyDns('1.1.1.1'), true);
  assert.equal(isUsableWireproxyDns('2606:4700:4700::1111'), true);
  assert.equal(isUsableWireproxyDns('127.0.0.1'), false);
  assert.equal(isUsableWireproxyDns('0.0.0.0'), false);
  assert.equal(isUsableWireproxyDns('::1'), false);
  assert.equal(isUsableWireproxyDns('::'), false);
  assert.equal(isUsableWireproxyDns('dns.example.com'), false);

  const noDns = parseWireguardConf(makeConf('', '', 'example.com:443'));
  assert.ok(buildWireproxyConf(noDns, 25344).includes('DNS = 1.1.1.1'));

  const hostnameAndLoopbackDns = parseWireguardConf(
    makeConf('DNS = corp.internal, 127.0.0.1, 0.0.0.0', '', 'example.com:443')
  );
  assert.ok(buildWireproxyConf(hostnameAndLoopbackDns, 25344).includes('DNS = 1.1.1.1'));

  const mixedDns = parseWireguardConf(
    makeConf('DNS = corp.internal, 127.0.0.1, 10.2.0.1', '', 'example.com:443')
  );
  const mixedOut = buildWireproxyConf(mixedDns, 25344);
  assert.ok(mixedOut.includes('DNS = 10.2.0.1'));
  assert.ok(!mixedOut.includes('corp.internal'));
  assert.ok(!mixedOut.includes('DNS = 127.0.0.1'));

  const v6Only = parseWireguardConf(
    `[Interface]\nPrivateKey = ${PRIV}\nAddress = fc00::2/128\n[Peer]\nPublicKey = ${PUB}\nAllowedIPs = ::/0\nEndpoint = example.com:443\n`
  );
  assert.ok(buildWireproxyConf(v6Only, 25344).includes('DNS = 2606:4700:4700::1111'));
});

test('sanitizeName strips traversal and control chars and caps length', () => {
  assert.equal(sanitizeName('../../etc/passwd', 'Account'), 'etc passwd');
  assert.equal(sanitizeName('  Work   account \n', 'Account'), 'Work account');
  assert.equal(sanitizeName('', 'Account'), 'Account');
  assert.equal(sanitizeName('x'.repeat(100), 'Account').length, 40);
});
