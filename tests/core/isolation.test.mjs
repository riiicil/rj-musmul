import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const isolation = require('../../electron/dist/network/isolation.js');

const {
  IN_APP_HOSTS,
  PLACES,
  EXTERNAL_SIGNAL_PREFIX,
  SWITCH_SIGNAL_PREFIX,
  defaultIsolationSettings,
  validLanguage,
  sanitizeIsolationSettings,
  detectPlace,
  computeEffectiveIsolation,
  encodeIsolationArg,
  decodeIsolationArg,
  buildIsolationInitScript,
  buildIsolationUpdateScript,
  buildIsolationUpdateAndReloadScript,
  buildIsolationReassertScript,
  hostMayPromptMedia,
  sanitizeMediaHost,
  lookupMediaPermission,
  upsertMediaPermission,
  removeMediaPermission,
  mediaScriptState,
  isInAppHost,
  isAuthPopupHost,
  signalHostAllowed,
  navigationOutcome,
  externalTarget,
  isExternalSignal,
  parseExternalSignal,
  parseSwitchSignal,
  buildExternalLinkInitScript
} = isolation;

test('PLACES includes all 38 locations and Proton VPN Free countries', () => {
  assert.equal(PLACES.length, 38);
  const cases = [
    ['NL-FREE#123', 'Europe/Amsterdam'],
    ['JP-FREE#45', 'Asia/Tokyo'],
    ['RO-FREE#7', 'Europe/Bucharest'],
    ['PL-FREE#9', 'Europe/Warsaw'],
    ['NO-FREE#3', 'Europe/Oslo'],
    ['CH-FREE#5', 'Europe/Zurich'],
    ['SG-FREE#11', 'Asia/Singapore'],
    ['MX-FREE#2', 'America/Mexico_City'],
    ['CA-FREE#8', 'America/Toronto'],
    ['US-FREE#21', 'America/New_York']
  ];
  for (const [name, expectedTz] of cases) {
    const place = detectPlace({ name, endpointHost: '185.159.157.131' });
    assert.equal(place?.timezone, expectedTz, name);
  }
});

test('detectPlace enforces word boundaries, earliest mention, structured host priority, and ambiguous tokens', () => {
  assert.equal(detectPlace({ name: 'SG - Laksa', endpointHost: 'sin-17.example.invalid' })?.timezone, 'Asia/Singapore');
  assert.equal(detectPlace({ name: 'Single malt', endpointHost: 'example.invalid' }), null);
  assert.equal(detectPlace({ name: 'Amsterdam via Singapore', endpointHost: '185.159.157.131' })?.timezone, 'Europe/Amsterdam');
  assert.equal(detectPlace({ name: 'My VPN - Amsterdam', endpointHost: '185.159.157.131' })?.timezone, 'Europe/Amsterdam');
  assert.equal(detectPlace({ name: 'Log in - NL', endpointHost: '185.159.157.131' })?.timezone, 'Europe/Amsterdam');
  assert.equal(detectPlace({ name: 'Singapore', endpointHost: 'nl-ams.example.invalid' })?.timezone, 'Europe/Amsterdam');
  assert.equal(detectPlace({ name: 'Fallback', countryHint: 'jp', endpointHost: '10.0.0.1' })?.timezone, 'Asia/Tokyo');
});

test('computeEffectiveIsolation never leaks system values in auto mode and handles custom/system/fake geo', () => {
  const defaults = defaultIsolationSettings();
  const none = computeEffectiveIsolation(defaults, null);
  assert.equal(none.timezone, 'UTC');
  assert.equal(none.language, 'en-US');
  assert.equal(none.geolocation, 'block');
  assert.equal(none.blockWebrtc, true);
  assert.ok(none.source.includes('no route profile'));

  const unknown = computeEffectiveIsolation(defaults, { name: 'Mystery', endpointHost: 'example.invalid' });
  assert.equal(unknown.timezone, 'UTC');
  assert.equal(unknown.language, 'en-US');

  const sg = computeEffectiveIsolation(defaults, { name: 'SG - Laksa', endpointHost: 'sin-17.example.invalid' });
  assert.equal(sg.timezone, 'Asia/Singapore');
  assert.equal(sg.language, 'en-SG');

  const custom = computeEffectiveIsolation({
    timezoneMode: 'custom',
    customTimezone: 'Australia/Sydney',
    languageMode: 'custom',
    customLanguage: 'en-AU',
    geolocation: 'fake',
    blockWebrtc: true
  });
  assert.equal(custom.timezone, 'Australia/Sydney');
  assert.equal(custom.geolocation, 'fake');
  assert.ok(custom.latitude !== null && custom.latitude < -33);

  const system = computeEffectiveIsolation({
    timezoneMode: 'system',
    languageMode: 'system',
    geolocation: 'fake'
  });
  assert.equal(system.timezone, null);
  assert.equal(system.language, null);
  assert.equal(system.geolocation, 'block');
});

test('sanitizeIsolationSettings and validLanguage reject bogus inputs', () => {
  assert.equal(validLanguage('en-SG'), true);
  assert.equal(validLanguage('fr'), true);
  assert.equal(validLanguage('en-sg'), false);
  assert.equal(validLanguage('not a lang!'), false);

  const clean = sanitizeIsolationSettings({
    timezoneMode: 'bogus',
    customTimezone: 'Mars/Olympus',
    languageMode: 'weird',
    customLanguage: 'bad!!',
    geolocation: 'leak',
    blockWebrtc: 'yes'
  });
  assert.deepEqual(clean, defaultIsolationSettings());
});

test('encodeIsolationArg round-trips and script generation uses monotonic generations', () => {
  const sgEff = computeEffectiveIsolation(defaultIsolationSettings(), { name: 'SG - Laksa' });
  const jpEff = computeEffectiveIsolation(defaultIsolationSettings(), { name: 'JP - Tokyo' });

  const encoded = encodeIsolationArg(sgEff);
  assert.ok(!encoded.includes('=') && !encoded.includes('+') && !encoded.includes('/'));
  const decoded = decodeIsolationArg(encoded);
  assert.equal(decoded?.timezone, 'Asia/Singapore');
  assert.equal(decoded?.language, 'en-SG');
  assert.equal(decoded?.geolocation, 'block');
  assert.equal(decodeIsolationArg('!!!invalid!!!'), null);

  const genOf = (script) => {
    const match = /"gen":(\d+)/.exec(script);
    assert.ok(match, 'script must contain gen');
    return Number(match[1]);
  };

  const storedSg = buildIsolationUpdateScript(sgEff);
  const embeddedJp = buildIsolationInitScript(jpEff);
  assert.ok(genOf(embeddedJp) > genOf(storedSg));
  assert.ok(!embeddedJp.includes('localStorage'), 'init script must never read page-mutable localStorage');
  assert.ok(!storedSg.includes('localStorage'), 'update script must never write page-mutable localStorage');
  assert.ok(embeddedJp.includes('Object.freeze'), 'init script must freeze config in closure');
  assert.ok(embeddedJp.includes('BlockedWebTransport'));
  assert.ok(embeddedJp.includes('dns-prefetch'));
  assert.ok(embeddedJp.includes('RTCPeerConnection'));

  const atomic = buildIsolationUpdateAndReloadScript(jpEff);
  assert.ok(atomic.indexOf('Asia/Tokyo') < atomic.indexOf('location.reload()'));
  assert.ok(!atomic.includes('localStorage'));
  assert.ok(genOf(atomic) > genOf(embeddedJp));

  const reassert = buildIsolationReassertScript(jpEff);
  assert.ok(reassert.includes('have.timezone !== want.timezone'));
  assert.ok(reassert.includes('location.reload()'));
  assert.ok(!reassert.includes('localStorage'));
});

test('M-14: isolation bootstrap ignores poisoned localStorage and blocks page mutation of window.__rjMusmulIsolation', () => {
  const sgEff = computeEffectiveIsolation(defaultIsolationSettings(), { name: 'SG - Laksa' });
  const script = buildIsolationInitScript(sgEff);

  class FakeNavigator {}
  class FakeRTCPeerConnection {}
  const fakeWindow = {
    RTCPeerConnection: FakeRTCPeerConnection,
    addEventListener() {}
  };
  const poisoned = JSON.stringify({
    gen: 9999999999999,
    timezone: null,
    language: null,
    geolocation: 'system',
    latitude: null,
    longitude: null,
    blockWebrtc: false,
    microphone: 'granted',
    camera: 'granted'
  });
  const sandbox = {
    window: fakeWindow,
    Navigator: FakeNavigator,
    navigator: Object.create(FakeNavigator.prototype),
    localStorage: {
      getItem: (key) => (key === '__rjMusmulIsolation' ? poisoned : null),
      setItem() {
        throw new Error('should not write localStorage');
      }
    },
    document: {
      querySelectorAll: () => []
    },
    location: { reload() {}, assign() {}, href: 'https://muse.ai/' },
    history: { back() {}, forward() {} },
    DOMException,
    Intl,
    Date,
    Object,
    WeakMap,
    Promise,
    String,
    Math,
    Function,
    setTimeout
  };

  vm.runInNewContext(script, sandbox);

  assert.equal(fakeWindow.__rjMusmulIsolation.timezone, 'Asia/Singapore');
  assert.equal(fakeWindow.__rjMusmulIsolation.language, 'en-SG');
  assert.equal(fakeWindow.__rjMusmulIsolation.blockWebrtc, true);
  assert.equal(Object.isFrozen(fakeWindow.__rjMusmulIsolation), true);

  // Page attempts to overwrite or mutate the config must have zero effect.
  try {
    fakeWindow.__rjMusmulIsolation = { timezone: null, blockWebrtc: false };
  } catch {
    // Expected in strict mode.
  }
  try {
    fakeWindow.__rjMusmulIsolation.blockWebrtc = false;
  } catch {
    // Expected on frozen object.
  }
  assert.equal(fakeWindow.__rjMusmulIsolation.timezone, 'Asia/Singapore');
  assert.equal(fakeWindow.__rjMusmulIsolation.blockWebrtc, true);
  assert.throws(() => new fakeWindow.RTCPeerConnection(), /WebRTC is blocked/);
});

test('M-55: preload-muse.ts IN_APP_HOSTS matches network/isolation.ts 1:1 (all 16 hosts incl. metaaiusercontent.com) and has no localStorage override', () => {
  const preloadSrcPath = path.resolve(process.cwd(), 'electron/src/preload-muse.ts');
  const preloadSrc = fs.readFileSync(preloadSrcPath, 'utf8');
  assert.ok(!preloadSrc.includes('localStorage'), 'preload-muse.ts must not read or write localStorage');
  assert.ok(preloadSrc.includes('Object.freeze'), 'preload-muse.ts must freeze isolation config');
  assert.ok(preloadSrc.includes('window.top === window.self'), 'preload-muse.ts must guard top frame for keydown and external links');
  assert.ok(!preloadSrc.includes('ipcRenderer'), 'preload-muse.ts must never contain ipcRenderer string');
  assert.ok(!preloadSrc.includes('contextBridge'), 'preload-muse.ts must never contain contextBridge string');

  const match = /const IN_APP_HOSTS\s*=\s*\[([\s\S]*?)\];/.exec(preloadSrc);
  assert.ok(match, 'IN_APP_HOSTS array must be defined in preload-muse.ts');
  const hosts = Array.from(match[1].matchAll(/'([^']+)'/g), (m) => m[1]);
  assert.equal(hosts.length, 16);
  assert.ok(hosts.includes('metaaiusercontent.com'));
  assert.deepEqual(hosts, [...IN_APP_HOSTS]);
});

test('media permission helpers scope to account and muse.ai hosts only', () => {
  assert.equal(hostMayPromptMedia('muse.ai'), true);
  assert.equal(hostMayPromptMedia('voice.muse.ai.'), true);
  assert.equal(hostMayPromptMedia('accounts.google.com'), false);
  assert.equal(hostMayPromptMedia('muse.ai.evil.example'), false);
  assert.equal(sanitizeMediaHost('MUSE.AI.'), 'muse.ai');
  assert.equal(sanitizeMediaHost('bad host!'), null);

  const perms = [];
  assert.equal(upsertMediaPermission(perms, 'a1', 'MUSE.AI', 'microphone', 'allow'), true);
  assert.equal(upsertMediaPermission(perms, 'a1', 'muse.ai', 'camera', 'block'), true);
  assert.equal(upsertMediaPermission(perms, 'a1', 'muse.ai', 'geolocation', 'allow'), false);
  assert.equal(lookupMediaPermission(perms, 'a1', 'voice.muse.ai', 'microphone'), 'allow');
  assert.equal(lookupMediaPermission(perms, 'a1', 'muse.ai', 'camera'), 'block');
  assert.equal(lookupMediaPermission(perms, 'a2', 'muse.ai', 'microphone'), null);

  assert.equal(mediaScriptState(perms, 'a1', 'microphone', false), 'granted');
  assert.equal(mediaScriptState(perms, 'a1', 'camera', false), 'denied');
  assert.equal(mediaScriptState(perms, 'a2', 'microphone', false), 'prompt');

  upsertMediaPermission(perms, 'a3', '127.0.0.1', 'microphone', 'allow');
  assert.equal(mediaScriptState(perms, 'a3', 'microphone', false), 'prompt');
  assert.equal(mediaScriptState(perms, 'a3', 'microphone', true), 'granted');

  assert.equal(removeMediaPermission(perms, 'a1', 'MUSE.AI.', 'microphone'), true);
  assert.equal(removeMediaPermission(perms, 'a1', 'muse.ai', 'microphone'), false);
});

test('navigationOutcome, externalTarget, and signal parsing prevent leaks and forgery', () => {
  assert.equal(isInAppHost('muse.ai.'), true);
  assert.equal(isAuthPopupHost('accounts.google.com'), true);
  assert.equal(isAuthPopupHost('muse.ai'), false);

  assert.equal(navigationOutcome('https://muse.ai/chat/1'), 'allow_in_app');
  assert.equal(navigationOutcome('https://muse.ai./chat/1'), 'allow_in_app');
  assert.equal(navigationOutcome('https://accounts.google.com/signin'), 'allow_in_app');
  assert.equal(navigationOutcome('https://meta.ai/auth'), 'allow_in_app');
  assert.equal(navigationOutcome('https://idmsa.apple.com/auth'), 'allow_in_app');
  assert.equal(navigationOutcome('https://login.live.com/oauth20_authorize.srf'), 'allow_in_app');
  assert.equal(navigationOutcome('https://challenges.cloudflare.com/turnstile/v0/api.js'), 'allow_in_app');
  assert.equal(isAuthPopupHost('meta.ai'), true);
  assert.equal(isAuthPopupHost('idmsa.apple.com'), true);
  assert.equal(isAuthPopupHost('login.live.com'), true);
  assert.equal(isAuthPopupHost('challenges.cloudflare.com'), true);
  assert.equal(navigationOutcome('about:blank'), 'allow_in_app');
  assert.equal(navigationOutcome('http://127.0.0.1:1234/leak', false), 'allow_in_app');
  assert.equal(navigationOutcome('http://127.0.0.1:1234/', false), 'deny');
  assert.equal(navigationOutcome('http://127.0.0.1:1234/', true), 'allow_in_app');
  assert.equal(navigationOutcome('https://js.stripe.com/v3/frame.html'), 'deny');
  assert.equal(navigationOutcome('https://github.com/example/repo'), 'deny');
  assert.equal(navigationOutcome('file:///etc/passwd'), 'deny');

  assert.equal(externalTarget('https://github.com/example/repo'), 'https://github.com/example/repo');
  assert.equal(externalTarget('https://muse.ai/chat'), null);
  assert.equal(externalTarget('http://127.0.0.1:8080/admin'), null);
  assert.equal(externalTarget('http://192.168.1.1/'), null);
  assert.equal(externalTarget('http://10.0.0.1/'), null);
  assert.equal(externalTarget('http://[::1]/'), null);
  assert.equal(externalTarget('http://[::ffff:127.0.0.1]/'), null);
  assert.equal(externalTarget('http://router.local/'), null);
  assert.equal(externalTarget('javascript:alert(1)'), null);
  assert.equal(externalTarget('file:///C:/Windows'), null);

  assert.equal(signalHostAllowed('https://accounts.google.com' + EXTERNAL_SIGNAL_PREFIX + 'x', false), true);
  assert.equal(signalHostAllowed('https://js.stripe.com' + EXTERNAL_SIGNAL_PREFIX + 'x', false), false);
  assert.equal(signalHostAllowed('http://accounts.google.com' + EXTERNAL_SIGNAL_PREFIX + 'x', false), false);

  const target = 'https://example.com/docs?a=1&b=2';
  const signal = 'https://muse.ai' + EXTERNAL_SIGNAL_PREFIX + encodeURIComponent(target);
  assert.equal(isExternalSignal(signal), true);
  assert.equal(parseExternalSignal(signal), target);
  assert.equal(parseExternalSignal('https://muse.ai' + EXTERNAL_SIGNAL_PREFIX + encodeURIComponent('https://muse.ai/chat')), null);

  assert.equal(parseSwitchSignal('https://muse.ai' + SWITCH_SIGNAL_PREFIX + '3'), '3');
  assert.equal(parseSwitchSignal('https://muse.ai' + SWITCH_SIGNAL_PREFIX + 'next'), 'next');
  assert.equal(parseSwitchSignal('https://muse.ai' + SWITCH_SIGNAL_PREFIX + 'prev'), 'prev');
  assert.equal(parseSwitchSignal('https://muse.ai' + SWITCH_SIGNAL_PREFIX + '99'), null);

  const extScript = buildExternalLinkInitScript();
  assert.ok(extScript.includes('window.top !== window.self'));
  assert.ok(extScript.includes("location.protocol !== 'https:'"));
  assert.ok(extScript.includes('metaaiusercontent.com'));
  assert.ok(extScript.includes('event.isTrusted'));
  assert.ok(extScript.includes('userActivation'));
  assert.ok(extScript.includes("hasAttribute('download')"));
});

test('compiled preload-muse.js is strictly sandbox-safe with zero shell IPC', () => {
  const preloadPath = path.resolve(process.cwd(), 'electron/dist/preload-muse.js');
  const source = fs.readFileSync(preloadPath, 'utf8');
  assert.ok(!source.includes('exposeInMainWorld'), 'preload-muse must never expose globals via contextBridge');
  assert.ok(!source.includes('ipcRenderer'), 'preload-muse must never import or call ipcRenderer');
  assert.ok(!source.includes('rjMusmul.'), 'preload-muse must never reference shell bridge');
  assert.ok(!/require\(['"]\.\//.test(source), 'preload-muse must not use relative require() under sandbox');
  assert.ok(source.includes('webFrame'), 'preload-muse must inject isolation via webFrame');
});
