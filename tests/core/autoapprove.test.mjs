import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase } = require('../../electron/dist/storage/db.js');
const {
  APPROVE_SIGNAL_PREFIX,
  AUTO_APPROVE_MODES,
  AutoApproveStore,
  CATEGORIES,
  CHECKOUT_KEYWORDS,
  DESTRUCTIVE_KEYWORDS,
  DecisionInbox,
  LOG_CAP,
  LOG_SUMMARY_CAP,
  PENDING_CAP,
  SIGNAL_QUERY_CAP,
  SUMMARY_CAP,
  buildAutoApproveClickScript,
  buildAutoApproveInitScript,
  buildAutoApproveUpdateScript,
  categoryFor,
  decideAutoApprove,
  defaultAutoApproveConfig,
  isApproveSignal,
  isCheckoutText,
  isDestructiveText,
  normalizeAutoApproveMode,
  parseApproveSignal,
  pushAutoApproveLog,
  sanitizeAutoApproveConfig,
  sanitizeAutoApproveLog,
  sanitizeCardReport,
  sanitizeChat,
  sanitizeSite,
  sanitizeTrustValue
} = require('../../electron/dist/deck/autoapprove.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeConfig(enabled, mode = 'trusted') {
  return {
    enabled,
    mode,
    smart: mode === 'smart',
    warned: true,
    trustedSites: ['example.com'],
    trustedCategories: ['download'],
    trustedChats: ['/chat/abc']
  };
}

function makeCard(summary) {
  const tokenSite =
    summary
      .split(/\s+/)
      .map((t) => t.replace(/^[^A-Za-z0-9.-]+|[^A-Za-z0-9.-]+$/g, ''))
      .map(sanitizeSite)
      .find(Boolean) ?? '';
  return sanitizeCardReport({ fingerprint: 'abc123', site: tokenSite, summary });
}

test('defaultAutoApproveConfig is strictly opt-in off with trusted mode and empty trust lists', () => {
  const cfg = defaultAutoApproveConfig();
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.mode, 'trusted');
  assert.equal(cfg.smart, false);
  assert.equal(cfg.warned, false);
  assert.deepEqual(AUTO_APPROVE_MODES, ['trusted', 'smart', 'all']);
  assert.deepEqual(cfg.trustedSites, []);
  assert.deepEqual(cfg.trustedCategories, []);
  assert.deepEqual(cfg.trustedChats, []);
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to open example.com? Allow Deny'), '/chat/abc'),
    { kind: 'ignore' }
  );
});

test('decideAutoApprove enforces gates, site/category/chat trust, and smart low-risk boundaries', () => {
  const cfg = makeConfig(true);
  assert.deepEqual(
    decideAutoApprove(cfg, false, makeCard('Allow Muse to open example.com? Allow Deny'), '/chat/abc'),
    { kind: 'ignore' }
  );
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to open example.com? Allow Deny'), '/chat/other'),
    { kind: 'click', matchedBy: 'site' }
  );
  // Site trust must not silently cover send/post/upload to that site.
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to send an email via example.com? Allow Deny'), '/chat/other'),
    { kind: 'pending', checkout: false }
  );
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to download the report file? Allow Deny'), '/chat/other'),
    { kind: 'click', matchedBy: 'category' }
  );
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to do something new? Allow Deny'), '/chat/abc'),
    { kind: 'click', matchedBy: 'chat' }
  );
  assert.deepEqual(
    decideAutoApprove(cfg, true, makeCard('Allow Muse to open unknown.example.org? Allow Deny'), '/chat/other'),
    { kind: 'pending', checkout: false }
  );

  const smartCfg = {
    enabled: true,
    smart: true,
    warned: true,
    trustedSites: ['example.com'],
    trustedCategories: [],
    trustedChats: []
  };
  assert.deepEqual(
    decideAutoApprove(smartCfg, true, makeCard('Allow Muse to open example.org? Allow Deny'), '/chat/x'),
    { kind: 'click', matchedBy: 'smart' }
  );
  for (const gated of [
    'Allow Muse to send a message to the group? Allow Deny',
    'Allow Muse to post this update? Allow Deny',
    'Allow Muse to upload the file? Allow Deny'
  ]) {
    assert.deepEqual(decideAutoApprove(smartCfg, true, makeCard(gated), '/chat/x'), {
      kind: 'pending',
      checkout: false
    });
  }
});

test('checkout and destructive guards always block even when trusted or smart', () => {
  const cfg = makeConfig(true);
  cfg.smart = true;

  for (const summary of [
    'Allow Muse to complete checkout on example.com? Allow Deny',
    'Allow Muse to buy this item on example.com? Allow Deny',
    'Allow Muse to pay for the order on example.com? Allow Deny',
    'Allow Muse to download the invoice from example.com? Allow Deny',
    'Izinkan Muse membeli barang di example.com? Izinkan Tolak',
    'Izinkan Muse membayar tagihan di example.com? Izinkan Tolak',
    'Allow Muse to open example.com, total Rp 150.000? Allow Deny',
    'Allow Muse to open example.com for $12? Allow Deny',
    'Izinkan Muse membuka example.com seharga 50 ribu? Izinkan Tolak',
    'Allow Muse to subscribe on example.com? Allow Deny',
    'Allow Muse to place the order in the cart? Allow Deny',
    'Izinkan Muse checkout di example.com? Izinkan Tolak'
  ]) {
    assert.deepEqual(decideAutoApprove(cfg, true, makeCard(summary), '/chat/abc'), {
      kind: 'pending',
      checkout: true
    }, summary);
  }

  for (const destructive of [
    'Allow Muse to delete all files on example.com? Allow Deny',
    'Allow Muse to revoke access token? Allow Deny',
    'Izinkan Muse menghapus semua data? Allow Deny'
  ]) {
    assert.equal(isDestructiveText(destructive), true, destructive);
    assert.deepEqual(decideAutoApprove(cfg, true, makeCard(destructive), '/chat/abc'), {
      kind: 'pending',
      checkout: false
    }, destructive);
  }

  assert.equal(isCheckoutText('Allow Muse to open example.com in order to read it'), false);
  assert.equal(isCheckoutText('Allow Muse to pay attention to example.com'), false);
  assert.equal(isCheckoutText('Allow Muse to open buyer-guide.example.com'), false);
  assert.equal(isCheckoutText('Izinkan Muse membuka example.com'), false);
});

test('categoryFor, sanitizeSite, sanitizeChat, forged site drop, forceOff, and logs behave strictly', () => {
  assert.equal(categoryFor('Allow Muse to use the Gmail connector?', false), 'send-email');
  assert.equal(categoryFor('Allow Muse to use this connector?', false), 'connector');
  assert.equal(categoryFor('Allow Muse to use example.com?', true), 'open-site');
  assert.equal(categoryFor('Allow Muse to do something entirely new?', false), null);
  for (const c of CATEGORIES) {
    assert.equal(sanitizeTrustValue('category', c), c);
  }
  assert.equal(sanitizeTrustValue('category', 'everything'), null);

  assert.equal(sanitizeSite('Example.COM.'), 'example.com');
  for (const bad of ['', 'example', 'https://example.com', 'muse.ai', 'www.muse.ai', 'report.pdf', '-bad.com']) {
    assert.equal(sanitizeSite(bad), null, bad);
  }
  assert.equal(sanitizeChat('/chat/abc-123'), '/chat/abc-123');
  for (const bad of ['', '/', 'chat/abc', '/chat/a b', '/chat/abc?x=1']) {
    assert.equal(sanitizeChat(bad), null, bad);
  }

  const forged = sanitizeCardReport({
    fingerprint: 'abc123',
    site: 'example.com',
    summary: 'Allow Muse to do something else? Allow Deny'
  });
  assert.equal(forged.site, '');

  const imported = sanitizeAutoApproveConfig(
    {
      enabled: true,
      smart: true,
      warned: true,
      trustedSites: ['example.com', 'EXAMPLE.com', 'muse.ai'],
      trustedCategories: ['download', 'everything'],
      trustedChats: ['/chat/abc', '/']
    },
    true
  );
  assert.equal(imported.enabled, false);
  assert.equal(imported.smart, false);
  assert.equal(imported.warned, false);
  assert.deepEqual(imported.trustedSites, ['example.com']);
  assert.deepEqual(imported.trustedCategories, ['download']);
  assert.deepEqual(imported.trustedChats, ['/chat/abc']);

  const log = [];
  for (let i = 0; i < LOG_CAP + 5; i += 1) {
    pushAutoApproveLog(log, {
      ts: i,
      accountId: 'a1',
      site: 'example.com',
      category: 'open-site',
      chat: '/chat/abc',
      summary: 'Allow Muse to open example.com?',
      matchedBy: 'site'
    });
  }
  assert.equal(log.length, LOG_CAP);
  assert.equal(log[0].ts, 5);

  const cleanedLog = sanitizeAutoApproveLog([
    {
      ts: 1,
      accountId: 'a1',
      site: 'muse.ai',
      category: 'everything',
      chat: '/',
      summary: 'x'.repeat(1000),
      matchedBy: 'forged'
    },
    { ts: 2, accountId: 'a1', site: 'example.com', category: 'open-site', chat: '/chat/a', summary: 'ok', matchedBy: 'smart' },
    { ts: 3, accountId: 'a1', site: '', category: 'post', chat: '/chat/a', summary: 'ok', matchedBy: 'all' }
  ]);
  assert.equal(cleanedLog[0].site, '');
  assert.equal(cleanedLog[0].category, null);
  assert.equal(cleanedLog[0].summary.length, LOG_SUMMARY_CAP);
  assert.equal(cleanedLog[0].matchedBy, '');
  assert.equal(cleanedLog[1].matchedBy, 'smart');
  assert.equal(cleanedLog[2].matchedBy, 'all');
  assert.equal(SUMMARY_CAP, 4000);
  assert.equal(SIGNAL_QUERY_CAP, 65536);
});

test('parseApproveSignal enforces strict schema and preserves literal plus characters', () => {
  const payload = encodeURIComponent(
    JSON.stringify({
      fingerprint: 'abc123',
      site: 'example.com',
      summary: 'Allow Muse to open C++ docs on example.com? Allow Deny'
    })
  );
  const cardUrl = `https://muse.ai${APPROVE_SIGNAL_PREFIX}card?d=${payload}`;
  assert.equal(isApproveSignal(cardUrl), true);
  const parsed = parseApproveSignal(cardUrl);
  assert.equal(parsed?.kind, 'card');
  assert.equal(parsed?.card.site, 'example.com');
  assert.ok(parsed?.card.summary.includes('C++'));

  const clickedUrl = `https://muse.ai${APPROVE_SIGNAL_PREFIX}clicked?d=${encodeURIComponent(
    JSON.stringify({ fingerprint: 'abc123' })
  )}`;
  assert.deepEqual(parseApproveSignal(clickedUrl), { kind: 'clicked', fingerprint: 'abc123' });

  for (const bad of [
    `https://muse.ai${APPROVE_SIGNAL_PREFIX}card`,
    `https://muse.ai${APPROVE_SIGNAL_PREFIX}card?d=not-json`,
    `https://muse.ai${APPROVE_SIGNAL_PREFIX}enable?d=%7B%7D`,
    `https://muse.ai${APPROVE_SIGNAL_PREFIX}clicked?d=%7B%22fingerprint%22%3A%22a%20b%22%7D`,
    'https://muse.ai/chat/abc'
  ]) {
    assert.equal(parseApproveSignal(bad), null, bad);
  }
});

test('auto-approve page scripts embed all checkout and destructive guards and omit loopback in prod', () => {
  const init = buildAutoApproveInitScript(false, false);
  assert.ok(init.includes(APPROVE_SIGNAL_PREFIX));
  assert.ok(init.includes('role="log"'));
  assert.ok(init.includes('var seed = false'));
  assert.ok(!init.includes('127.0.0.1'));
  for (const kw of CHECKOUT_KEYWORDS) {
    assert.ok(init.includes(kw), `init script missing checkout keyword: ${kw}`);
  }

  const smoke = buildAutoApproveInitScript(true, true);
  assert.ok(smoke.includes('127.0.0.1'));
  assert.ok(smoke.includes('var seed = true'));

  const update = buildAutoApproveUpdateScript(true, false);
  assert.ok(update.includes("__rjMusmulAutoApprove', '1'"));
  assert.ok(!update.includes('127.0.0.1'));

  const click = buildAutoApproveClickScript('abc123', 'Allow Muse to open example.com?', false);
  assert.ok(click.includes('isCheckout(card.text)'));
  assert.ok(click.includes('isDestructive(card.text)'));
  for (const kw of DESTRUCTIVE_KEYWORDS) {
    assert.ok(click.includes(kw), `click script missing destructive keyword: ${kw}`);
  }
});

test('DecisionInbox handles pending cap, gone, trust re-evaluation, forged clicked rejection, and session dedup', () => {
  const inbox = new DecisionInbox();
  const baseCfg = {
    enabled: true,
    smart: false,
    warned: true,
    trustedSites: [],
    trustedCategories: [],
    trustedChats: []
  };

  // Forged clicked with no prior approval logs nothing.
  assert.equal(
    inbox.handleSignal({
      accountId: 'a1',
      signal: { kind: 'clicked', fingerprint: 'forged1' },
      config: baseCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/abc',
      nowMs: 1000,
      nowSecs: 100
    }).action,
    'noop'
  );
  assert.equal(inbox.getLog().length, 0);

  // Unknown card enters pending inbox.
  const unknown = inbox.handleSignal({
    accountId: 'a1',
    signal: { kind: 'card', card: makeCard('Allow Muse to open example.com? Allow Deny') },
    config: baseCfg,
    gatesOpen: true,
    currentUrl: 'https://muse.ai/chat/abc',
    nowMs: 1000,
    nowSecs: 100
  });
  assert.equal(unknown.action, 'pending-changed');
  assert.equal(inbox.listPending('a1').length, 1);

  // Adding trust promotes pending card to click.
  const trustedCfg = { ...baseCfg, trustedSites: ['example.com'] };
  const promoted = inbox.reevaluatePending('a1', trustedCfg, true, false, 2000);
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].matchedBy, 'site');
  assert.equal(inbox.listPending('a1').length, 0);

  // Expired clicked confirmation logs nothing.
  assert.equal(
    inbox.handleSignal({
      accountId: 'a1',
      signal: { kind: 'clicked', fingerprint: 'abc123' },
      config: trustedCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/abc',
      nowMs: 40_000,
      nowSecs: 140
    }).action,
    'noop'
  );
  assert.equal(inbox.getLog().length, 0);

  // Fresh card -> click -> confirmed click -> logged once, duplicate ignored.
  const clicked = inbox.handleSignal({
    accountId: 'a1',
    signal: { kind: 'card', card: makeCard('Allow Muse to open example.com? Allow Deny') },
    config: trustedCfg,
    gatesOpen: true,
    currentUrl: 'https://muse.ai/chat/abc',
    nowMs: 50_000,
    nowSecs: 150
  });
  assert.equal(clicked.action, 'click');
  const logged = inbox.handleSignal({
    accountId: 'a1',
    signal: { kind: 'clicked', fingerprint: 'abc123' },
    config: trustedCfg,
    gatesOpen: true,
    currentUrl: 'https://muse.ai/chat/abc',
    nowMs: 51_000,
    nowSecs: 151
  });
  assert.equal(logged.action, 'logged');
  assert.equal(inbox.getLog().length, 1);
  assert.equal(
    inbox.handleSignal({
      accountId: 'a1',
      signal: { kind: 'card', card: makeCard('Allow Muse to open example.com? Allow Deny') },
      config: trustedCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/abc',
      nowMs: 52_000,
      nowSecs: 152
    }).action,
    'noop'
  );

  // click-missed releases in-flight lock without logging.
  const card2 = sanitizeCardReport({
    fingerprint: 'miss1',
    site: 'example.com',
    summary: 'Allow Muse to open example.com? Allow Deny'
  });
  assert.equal(
    inbox.handleSignal({
      accountId: 'a1',
      signal: { kind: 'card', card: card2 },
      config: trustedCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/abc',
      nowMs: 53_000,
      nowSecs: 153
    }).action,
    'click'
  );
  assert.equal(
    inbox.handleSignal({
      accountId: 'a1',
      signal: { kind: 'click-missed', fingerprint: 'miss1' },
      config: trustedCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/abc',
      nowMs: 54_000,
      nowSecs: 154
    }).action,
    'missed'
  );
  assert.equal(inbox.getLog().length, 1);

  // Pending cap per account and gone removal.
  for (let i = 0; i < PENDING_CAP + 5; i += 1) {
    inbox.handleSignal({
      accountId: 'a2',
      signal: {
        kind: 'card',
        card: sanitizeCardReport({
          fingerprint: `p-${i}`,
          site: '',
          summary: `Allow Muse action ${i}? Allow Deny`
        })
      },
      config: baseCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/other',
      nowMs: 60_000 + i,
      nowSecs: 200
    });
  }
  assert.equal(inbox.listPending('a2').length, PENDING_CAP);
  assert.equal(
    inbox.handleSignal({
      accountId: 'a2',
      signal: { kind: 'gone', fingerprint: 'p-0' },
      config: baseCfg,
      gatesOpen: true,
      currentUrl: 'https://muse.ai/chat/other'
    }).action,
    'pending-changed'
  );
  inbox.forgetAccount('a2');
  assert.equal(inbox.listPending('a2').length, 0);
});

test('AutoApproveStore persists rules off by default, enforces warning, and caps logs', () => {
  const dir = makeTempDir('rjmm-aa-');
  try {
    const res = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
    try {
      res.db
        .prepare(
          'INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES(?, ?, ?, ?, ?)'
        )
        .run('a1', 'Main', 'acc-a1', 100, 100);

      const store = new AutoApproveStore(res.db);
      assert.deepEqual(store.getConfig('a1'), defaultAutoApproveConfig());

      assert.throws(() =>
        store.saveConfig('a1', { ...defaultAutoApproveConfig(), enabled: true, warned: false })
      );

      store.saveConfig('a1', { ...defaultAutoApproveConfig(), enabled: true, warned: true }, 101);
      store.addTrust('a1', 'site', 'Example.COM.', 102);
      store.addTrust('a1', 'category', 'download', 103);
      store.addTrust('a1', 'chat', '/chat/xyz', 104);
      const saved = store.getConfig('a1');
      assert.equal(saved.enabled, true);
      assert.deepEqual(saved.trustedSites, ['example.com']);
      assert.deepEqual(saved.trustedCategories, ['download']);
      assert.deepEqual(saved.trustedChats, ['/chat/xyz']);

      store.removeTrust('a1', 'site', 'example.com', 105);
      assert.deepEqual(store.getConfig('a1').trustedSites, []);

      for (let i = 0; i < LOG_CAP + 3; i += 1) {
        store.appendLog({
          ts: i,
          accountId: 'a1',
          site: 'example.com',
          category: 'open-site',
          chat: '/chat/xyz',
          summary: `Log ${i}`,
          matchedBy: 'site'
        });
      }
      const logs = store.listLogs();
      assert.equal(logs.length, LOG_CAP);
      assert.equal(logs[0].ts, 3);
      store.clearLogs();
      assert.equal(store.listLogs().length, 0);
    } finally {
      res.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UP-01: trusted/smart/all modes, hard blocks in all mode, connector/browser-use/review-banner detection, top-frame+https guard, and setEnabled', () => {
  assert.equal(normalizeAutoApproveMode('all', false), 'all');
  assert.equal(normalizeAutoApproveMode('bogus', true), 'smart');
  assert.equal(normalizeAutoApproveMode(undefined, false), 'trusted');
  assert.equal(categoryFor('Allow Muse to read Google Drive connector?', false), 'connector-read');
  assert.equal(categoryFor('Allow Muse to send via connector?', false), 'connector');

  const smartCfg = makeConfig(true, 'smart');
  smartCfg.trustedSites = [];
  smartCfg.trustedCategories = [];
  smartCfg.trustedChats = [];
  assert.deepEqual(
    decideAutoApprove(smartCfg, true, makeCard('Allow Muse to read the Drive connector? Allow Deny'), '/chat/z'),
    { kind: 'click', matchedBy: 'smart' }
  );
  // Write verb vetoes smart tier even for open-site / download / connector-read.
  assert.deepEqual(
    decideAutoApprove(smartCfg, true, makeCard('Allow Muse to download and open the report? Allow Deny'), '/chat/z'),
    { kind: 'pending', checkout: false }
  );
  assert.deepEqual(
    decideAutoApprove(smartCfg, true, makeCard('Allow Muse to create a draft on connector? Allow Deny'), '/chat/z'),
    { kind: 'pending', checkout: false }
  );

  // 'all' mode clicks non-checkout, non-destructive cards automatically.
  const allCfg = makeConfig(true, 'all');
  allCfg.trustedSites = [];
  allCfg.trustedCategories = [];
  allCfg.trustedChats = [];
  assert.deepEqual(
    decideAutoApprove(allCfg, true, makeCard('Allow Muse to send a message to the team? Allow Deny'), '/chat/z'),
    { kind: 'click', matchedBy: 'all' }
  );
  assert.deepEqual(
    decideAutoApprove(allCfg, true, makeCard('1 task needs review. Review'), '/chat/z'),
    { kind: 'click', matchedBy: 'all' }
  );
  assert.deepEqual(
    decideAutoApprove(allCfg, true, makeCard('Use browser to check status on unknown.org? Use browser Don\'t use'), '/chat/z'),
    { kind: 'click', matchedBy: 'all' }
  );

  // Hard security invariant: 'all' mode ALWAYS blocks checkout/payment AND destructive cards.
  for (const money of [
    'Allow Muse to pay $25 for subscription? Pay Cancel',
    'Approve donate $10 via connector? Allow Deny',
    'Allow Muse to wire transfer funds now? Allow Deny',
    'Izinkan Muse kirim uang Rp 50.000? Allow Deny'
  ]) {
    assert.deepEqual(decideAutoApprove(allCfg, true, makeCard(money), '/chat/z'), {
      kind: 'pending',
      checkout: true
    }, money);
  }
  for (const danger of [
    'Allow Muse to delete repository permanently? Delete Cancel',
    'Allow Muse to disconnect Google Drive account? Disconnect Keep',
    'Allow Muse to purge all logs? Allow Deny',
    'Izinkan Muse hapus akun ini? Allow Deny'
  ]) {
    assert.deepEqual(decideAutoApprove(allCfg, true, makeCard(danger), '/chat/z'), {
      kind: 'pending',
      checkout: false
    }, danger);
  }

  // Page scripts enforce top-frame + https guard, connector/browser-use/review-banner selectors,
  // anti-freeze idle scan, instance dedup, and opt-out clicked reset.
  const init = buildAutoApproveInitScript(false, false);
  assert.ok(init.includes('window.top !== window.self'));
  assert.ok(init.includes("location.protocol !== 'https:'"));
  assert.ok(init.includes('hatch-inline-approval-card'));
  assert.ok(init.includes('use browser'));
  assert.ok(init.includes("don't use"));
  assert.ok(init.includes('REVIEW_BANNER_BTN'));
  assert.ok(init.includes('needs\\s+review'));
  assert.ok(init.includes('requestIdleCallback'));
  assert.ok(init.includes('__rjMusmulAaInstance'));
  assert.ok(init.includes('allButtons.length - 600'));
  assert.ok(init.includes('new MutationObserver'));
  assert.ok(init.includes('document.hidden && now - lastScanAt < 4000'));

  const updateOff = buildAutoApproveUpdateScript(false, false);
  assert.ok(updateOff.includes('window.__rjMusmulAutoApproveClicked = {};'));
  const click = buildAutoApproveClickScript('abc123', 'Allow Muse to open example.com?', false);
  assert.ok(click.includes('window.top !== window.self'));
  assert.ok(click.includes('isCheckout(card.text)'));
  assert.ok(click.includes('isDestructive(card.text)'));

  // Long connector card survives raised SIGNAL_QUERY_CAP (up to 65536 chars).
  const longSummary = 'a'.repeat(SUMMARY_CAP);
  const longUrl = `https://muse.ai${APPROVE_SIGNAL_PREFIX}card?d=${encodeURIComponent(
    JSON.stringify({ fingerprint: 'long1', site: '', rank: 1, cardKind: 'connector', summary: longSummary })
  )}`;
  assert.equal(parseApproveSignal(longUrl)?.card.summary.length, SUMMARY_CAP);
  assert.equal(parseApproveSignal(longUrl)?.card.cardKind, 'connector');
  const forgedUrl = `https://muse.ai${APPROVE_SIGNAL_PREFIX}card?d=${'a'.repeat(SIGNAL_QUERY_CAP + 1)}`;
  assert.equal(parseApproveSignal(forgedUrl), null);

  // AutoApproveStore.setEnabled persists mode cleanly and preserves backward compatibility.
  const dir = makeTempDir('rjmm-aa-mode-');
  try {
    const res = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
    try {
      res.db
        .prepare('INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES(?, ?, ?, ?, ?)')
        .run('a1', 'Main', 'acc-a1', 100, 100);
      const store = new AutoApproveStore(res.db);
      assert.throws(() => store.setEnabled('a1', true, false, 'all'));
      const onAll = store.setEnabled('a1', true, true, 'all', 101);
      assert.equal(onAll.enabled, true);
      assert.equal(onAll.mode, 'all');
      assert.equal(onAll.smart, false);
      // Omitting mode preserves previously saved mode.
      const offKeep = store.setEnabled('a1', false, true, undefined, 102);
      assert.equal(offKeep.enabled, false);
      assert.equal(offKeep.mode, 'all');
      const onSmart = store.setEnabled('a1', true, false, 'smart', 103);
      assert.equal(onSmart.mode, 'smart');
      assert.equal(onSmart.smart, true);
      assert.equal(store.getConfig('a1').mode, 'smart');
    } finally {
      res.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
