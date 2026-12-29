import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  RADAR_SIGNAL_PREFIX,
  RadarTracker,
  STUCK_AFTER_SECS,
  buildRadarInitScript,
  isRadarSignal,
  parseRadarSignal,
  radarHostAllowed,
  usageAbsent,
  usagePresent,
  usageUnknown
} = require('../../electron/dist/deck/radar.js');

test('parseRadarSignal enforces strict UsageHalf tri-state token shapes', () => {
  assert.equal(isRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}idle`), true);
  assert.equal(isRadarSignal('https://muse.ai/chat/123'), false);

  assert.deepEqual(
    parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w3-a1000`),
    { kind: 'usage', weeklyUsedPct: usagePresent(3), additionalMillions: usagePresent(1000) }
  );
  assert.deepEqual(
    parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}usage-wx-a250`),
    { kind: 'usage', weeklyUsedPct: usageUnknown(), additionalMillions: usagePresent(250) }
  );
  assert.deepEqual(
    parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w9-an`),
    { kind: 'usage', weeklyUsedPct: usagePresent(9), additionalMillions: usageAbsent() }
  );
  assert.deepEqual(
    parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}usage-wn-a250`),
    { kind: 'usage', weeklyUsedPct: usageAbsent(), additionalMillions: usagePresent(250) }
  );

  for (const bad of [
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w101-a1`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-wx-ax`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-wn-an`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-3-1000`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w3.5-a10`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w-1-a10`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}usage-w3-a99999999`
  ]) {
    assert.equal(parseRadarSignal(bad), null, bad);
  }
});

test('usage halves merge partial scans and clear proven-absent halves', () => {
  const tracker = new RadarTracker();
  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usagePresent(3), additionalMillions: usagePresent(1000) },
      10
    ),
    true
  );
  assert.deepEqual(tracker.usage('a'), { weeklyUsedPct: 3, additionalMillions: 1000 });
  assert.deepEqual(tracker.usage('b'), { weeklyUsedPct: null, additionalMillions: null });

  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usagePresent(9), additionalMillions: usageUnknown() },
      20
    ),
    true
  );
  assert.deepEqual(tracker.usage('a'), { weeklyUsedPct: 9, additionalMillions: 1000 });

  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usageUnknown(), additionalMillions: usagePresent(1000) },
      30
    ),
    false
  );
  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usagePresent(9), additionalMillions: usageAbsent() },
      40
    ),
    true
  );
  assert.deepEqual(tracker.usage('a'), { weeklyUsedPct: 9, additionalMillions: null });

  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usagePresent(9), additionalMillions: usageAbsent() },
      50
    ),
    false
  );
  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usageUnknown(), additionalMillions: usageUnknown() },
      60
    ),
    false
  );
  assert.deepEqual(tracker.usage('a'), { weeklyUsedPct: 9, additionalMillions: null });

  assert.equal(
    tracker.apply(
      'a',
      { kind: 'usage', weeklyUsedPct: usageAbsent(), additionalMillions: usagePresent(250) },
      70
    ),
    true
  );
  assert.deepEqual(tracker.usage('a'), { weeklyUsedPct: null, additionalMillions: 250 });
});

test('status tokens are whitelisted and host-gated', () => {
  assert.deepEqual(parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}working`), { kind: 'working' });
  assert.deepEqual(parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}working-quiet`), { kind: 'working-quiet' });
  assert.deepEqual(parseRadarSignal(`https://muse.ai${RADAR_SIGNAL_PREFIX}waiting-approval`), {
    kind: 'waiting-approval'
  });
  for (const bad of [
    `https://muse.ai${RADAR_SIGNAL_PREFIX}working/other-account`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}stuck`,
    `https://muse.ai${RADAR_SIGNAL_PREFIX}`,
    'https://muse.ai/chat/123'
  ]) {
    assert.equal(parseRadarSignal(bad), null, bad);
  }

  assert.equal(radarHostAllowed(`https://muse.ai${RADAR_SIGNAL_PREFIX}idle`, false), true);
  assert.equal(radarHostAllowed(`https://www.muse.ai${RADAR_SIGNAL_PREFIX}idle`, false), true);
  for (const bad of [
    `https://accounts.google.com${RADAR_SIGNAL_PREFIX}working`,
    `https://muse.ai.evil.example${RADAR_SIGNAL_PREFIX}working`,
    `http://muse.ai${RADAR_SIGNAL_PREFIX}working`,
    `http://127.0.0.1:8080${RADAR_SIGNAL_PREFIX}working`
  ]) {
    assert.equal(radarHostAllowed(bad, false), false, bad);
  }
  assert.equal(radarHostAllowed(`http://127.0.0.1:8080${RADAR_SIGNAL_PREFIX}working`, true), true);
});

test('RadarTracker handles transitions, streaming heartbeat, 30-min stuck floor, markViewed, and forget', () => {
  assert.equal(STUCK_AFTER_SECS, 1800);
  const tracker = new RadarTracker();

  assert.deepEqual(tracker.view('a1', 100), { status: 'unknown', since: null });
  assert.equal(tracker.apply('a1', { kind: 'idle' }, 100), true);
  assert.equal(tracker.apply('a1', { kind: 'idle' }, 140), false);
  assert.deepEqual(tracker.view('a1', 140), { status: 'idle', since: 100 });

  assert.equal(tracker.apply('a1', { kind: 'working' }, 1000), true);
  assert.equal(tracker.apply('a1', { kind: 'working-quiet' }, 2000), false);
  assert.equal(tracker.apply('a1', { kind: 'working-quiet' }, 2790), false);
  assert.deepEqual(tracker.view('a1', 2800), { status: 'working', since: 1000 });
  assert.deepEqual(tracker.view('a1', 2801), { status: 'stuck', since: 2800 });

  assert.deepEqual(tracker.takeNewlyStuck(2801), ['a1']);
  assert.deepEqual(tracker.takeNewlyStuck(2900), []);

  assert.equal(tracker.apply('a1', { kind: 'working' }, 3000), true);
  assert.deepEqual(tracker.view('a1', 3000), { status: 'working', since: 1000 });

  for (let t = 3600; t <= 30000; t += 1800) {
    tracker.apply('a1', { kind: 'working' }, t);
    assert.equal(tracker.view('a1', t + 1799).status, 'working');
  }

  assert.equal(tracker.apply('a1', { kind: 'done' }, 40000), true);
  assert.equal(tracker.markViewed('a1', 40100), true);
  assert.deepEqual(tracker.view('a1', 40100), { status: 'idle', since: 40100 });
  assert.equal(tracker.markViewed('a1', 40200), false);

  tracker.forget('a1');
  assert.deepEqual(tracker.view('a1', 100000), { status: 'unknown', since: null });
});

test('buildRadarInitScript carries detection, host gate, top-frame+https guard, and hidden-tab throttling contracts', () => {
  const prod = buildRadarInitScript(false);
  assert.ok(prod.includes(RADAR_SIGNAL_PREFIX));
  assert.ok(prod.includes('window.top !== window.self'));
  assert.ok(prod.includes("location.protocol !== 'https:'"));
  assert.ok(prod.includes('waiting-approval'));
  assert.ok(prod.includes('working-quiet'));
  assert.ok(prod.includes('muse.ai'));
  assert.ok(!prod.includes('127.0.0.1'));
  assert.ok(prod.includes("'none'"));
  assert.ok(prod.includes('document.hidden ? 15000 : 0'));
  assert.ok(prod.includes('scanNow - lastScanAt < minScanGap'));
  assert.ok(!prod.includes('if (document.hidden) return;'));
  assert.ok(prod.includes('setInterval(scan, 2000)'));
  assert.ok(prod.includes('usageDialogCandidates'));
  assert.ok(prod.includes('lastUsageScanAt'));

  const smoke = buildRadarInitScript(true);
  assert.ok(smoke.includes('127.0.0.1'));
});

test('UP-04: RadarTracker tracks hasUnreadReply on inactive busy -> done/idle transitions and clears on view/forget', () => {
  const tracker = new RadarTracker();

  // Active account finishing work must NOT set unread reply.
  assert.equal(tracker.hasUnreadReply('a1'), false);
  tracker.apply('a1', { kind: 'working' }, 10, { active: true });
  tracker.apply('a1', { kind: 'done' }, 20, { active: true });
  assert.equal(tracker.hasUnreadReply('a1'), false);

  // Inactive account finishing work sets unread reply, surviving subsequent idle ticks.
  tracker.apply('a2', { kind: 'working' }, 10, { active: false });
  assert.equal(tracker.hasUnreadReply('a2'), false);
  assert.equal(tracker.apply('a2', { kind: 'done' }, 20, { active: false }), true);
  assert.equal(tracker.hasUnreadReply('a2'), true);
  tracker.apply('a2', { kind: 'idle' }, 25, { active: false });
  assert.equal(tracker.hasUnreadReply('a2'), true);

  // Selecting / marking viewed clears unread reply even when status already returned to idle.
  assert.equal(tracker.markViewed('a2', 30), true);
  assert.equal(tracker.hasUnreadReply('a2'), false);

  // Direct working -> idle on inactive account also flags unread reply.
  tracker.apply('a3', { kind: 'working' }, 10, { active: false });
  tracker.apply('a3', { kind: 'idle' }, 20, { active: false });
  assert.equal(tracker.hasUnreadReply('a3'), true);
  tracker.forget('a3');
  assert.equal(tracker.hasUnreadReply('a3'), false);
});
