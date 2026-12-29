import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  HealthTracker,
  PONG_STALE_TICKS,
  ReverifyTracker,
  RouteGate,
  RouteGatePool,
  RouteMachine,
  altProfileId,
  ipProvesRouteChange,
  isDirectRoute,
  manualRouteValid,
  restorablePreviousRoute,
  routeKindLabel,
  sameIp,
  sanitizedPreviousRoute
} = require('../../electron/dist/network/routeGate.js');

function manual(proxyType, host, port) {
  return { kind: 'manual', proxyType, host, port, username: 'user' };
}

test('RouteMachine enforces fail-closed transitions and ignores stale verified/direct_ready', () => {
  const m = new RouteMachine();
  assert.equal(m.phase, 'off');
  assert.equal(m.trafficAllowed(), true);

  assert.equal(m.apply('begin_connect'), 'connecting');
  assert.equal(m.trafficAllowed(), false);
  assert.equal(m.apply('verified'), 'connected');
  assert.equal(m.trafficAllowed(), true);

  assert.equal(m.apply('begin_direct'), 'connecting');
  assert.equal(m.trafficAllowed(), false);
  assert.equal(m.apply('direct_ready'), 'off');
  assert.equal(m.trafficAllowed(), true);

  // Failure & retry
  m.apply('begin_connect');
  assert.equal(m.apply('failed'), 'failed');
  assert.equal(m.trafficAllowed(), false);
  // Stale events outside connecting never unblock.
  assert.equal(m.apply('verified'), 'failed');
  assert.equal(m.apply('direct_ready'), 'failed');
  assert.equal(m.trafficAllowed(), false);

  assert.equal(m.apply('begin_connect'), 'connecting');
  assert.equal(m.apply('verified'), 'connected');
  assert.equal(m.apply('failed'), 'failed');
  assert.equal(m.trafficAllowed(), false);

  // K37-09: explicit disconnect transitions cleanly to off from any active or failed phase.
  assert.equal(m.apply('disconnect'), 'off');
  assert.equal(m.phase, 'off');
  m.apply('begin_connect');
  assert.equal(m.apply('disconnect'), 'off');
  m.apply('begin_connect');
  m.apply('verified');
  assert.equal(m.apply('disconnect'), 'off');
});

test('HealthTracker tolerates ICMP stale pong until threshold and drops on process exit', () => {
  const t = new HealthTracker();
  for (let i = 0; i < PONG_STALE_TICKS - 1; i += 1) {
    assert.equal(t.observePong(false), 'keep');
  }
  assert.equal(t.observePong(false), 'cross_check');
  assert.equal(t.observePong(false), 'keep');
  assert.equal(t.observePong(true), 'keep');
  for (let i = 0; i < PONG_STALE_TICKS - 1; i += 1) {
    assert.equal(t.observePong(false), 'keep');
  }
  assert.equal(t.observeProcessExited(), 'drop');
});

test('ReverifyTracker drops after 3 consecutive failed probes and confirms direct IP twice before drop', () => {
  const t = new ReverifyTracker();
  assert.equal(t.observe('failed'), 'keep');
  assert.equal(t.observe('failed'), 'keep');
  assert.equal(t.observe('failed'), 'drop');
  assert.equal(t.observe('failed'), 'keep');
  assert.equal(t.observe('changed'), 'keep');
  assert.equal(t.observe('failed'), 'keep');
  assert.equal(t.observe('failed'), 'keep');
  assert.equal(t.observe('changed'), 'keep');
  assert.equal(t.observe('failed'), 'keep');

  assert.equal(t.observe('direct'), 'cross_check');
  assert.equal(t.observe('direct'), 'drop');

  t.reset();
  assert.equal(t.observe('direct'), 'cross_check');
  assert.equal(t.observe('changed'), 'keep');
  assert.equal(t.observe('direct'), 'cross_check');
});

test('sameIp and ipProvesRouteChange canonicalize IPv4, IPv6, and IPv4-mapped forms', () => {
  assert.equal(ipProvesRouteChange('1.2.3.4', '5.6.7.8'), true);
  assert.equal(ipProvesRouteChange('1.2.3.4', '1.2.3.4'), false);
  assert.equal(ipProvesRouteChange(null, '5.6.7.8'), false);
  assert.equal(ipProvesRouteChange(undefined, '5.6.7.8'), false);

  assert.equal(ipProvesRouteChange('2001:db8::1', '2001:0db8:0000:0000:0000:0000:0000:0001'), false);
  assert.equal(ipProvesRouteChange('1.2.3.4', '::ffff:1.2.3.4'), false);
  assert.equal(ipProvesRouteChange('::ffff:0102:0304', '1.2.3.4'), false);
  assert.equal(sameIp('2001:DB8::1', '2001:db8:0:0:0:0:0:1'), true);
  assert.equal(sameIp('1.2.3.4', '1.2.3.5'), false);
});

test('manualRouteValid and previous route restoration reject invalid/dangling/mismatched routes', () => {
  assert.equal(isDirectRoute({ kind: 'direct' }), true);
  assert.equal(routeKindLabel({ kind: 'vpn' }), 'vpn');
  assert.equal(altProfileId({ kind: 'xray', profileId: 'x1' }), 'x1');
  assert.equal(altProfileId({ kind: 'vpn' }), null);

  const noAlt = () => null;
  assert.equal(restorablePreviousRoute(null, false, noAlt), null);
  assert.deepEqual(restorablePreviousRoute(null, true, noAlt), { kind: 'vpn' });
  assert.equal(restorablePreviousRoute({ kind: 'direct' }, false, noAlt), null);
  assert.equal(restorablePreviousRoute({ kind: 'vpn' }, false, noAlt), null);
  assert.deepEqual(restorablePreviousRoute({ kind: 'vpn' }, true, noAlt), { kind: 'vpn' });
  assert.deepEqual(restorablePreviousRoute(manual('socks5', ' proxy.example ', 1080), false, noAlt), {
    kind: 'manual',
    proxyType: 'socks5',
    host: 'proxy.example',
    port: 1080,
    username: 'user'
  });

  for (const bad of [
    manual('https', 'proxy.example', 8080),
    manual('socks5', 'https://proxy.example', 1080),
    manual('socks5', 'proxy.example', 0),
    manual('socks5', '', 1080)
  ]) {
    assert.equal(manualRouteValid(bad.proxyType, bad.host, bad.port), false);
    assert.equal(sanitizedPreviousRoute(bad, true, noAlt), null);
    assert.deepEqual(restorablePreviousRoute(bad, true, noAlt), { kind: 'vpn' });
    assert.equal(restorablePreviousRoute(bad, false, noAlt), null);
  }

  const kinds = (id) => (id === 'x1' ? 'vless' : id === 's1' ? 'ssh' : null);
  assert.deepEqual(restorablePreviousRoute({ kind: 'xray', profileId: 'x1' }, false, kinds), {
    kind: 'xray',
    profileId: 'x1'
  });
  assert.deepEqual(restorablePreviousRoute({ kind: 'ssh', profileId: 's1' }, false, kinds), {
    kind: 'ssh',
    profileId: 's1'
  });
  assert.equal(restorablePreviousRoute({ kind: 'xray', profileId: 'gone' }, false, kinds), null);
  assert.deepEqual(restorablePreviousRoute({ kind: 'xray', profileId: 'gone' }, true, kinds), {
    kind: 'vpn'
  });
  assert.equal(restorablePreviousRoute({ kind: 'ssh', profileId: 'x1' }, false, kinds), null);
  assert.equal(restorablePreviousRoute({ kind: 'xray', profileId: 's1' }, false, kinds), null);
});

test('RouteGate prevents stale flips, serializes async sections, and alternates rapid toggles', async () => {
  const gate = new RouteGate();
  const direct = gate.requestDecided(() => true, () => {});
  gate.requestDecided(() => false, () => {});
  let flipped = false;
  assert.equal(
    gate.runIfCurrent(direct.generation, () => {
      flipped = true;
      return 'ran';
    }),
    null
  );
  assert.equal(flipped, false);

  // decide() returning null is a no-op.
  const before = gate.current();
  let registered = false;
  assert.equal(
    gate.requestDecided(
      () => null,
      () => {
        registered = true;
      }
    ),
    null
  );
  assert.equal(registered, false);
  assert.equal(gate.current(), before);

  // Async mutual exclusion between flip and request.
  const asyncGate = new RouteGate();
  const first = await asyncGate.requestDecidedAsync(
    () => 'direct',
    () => {}
  );
  const order = [];
  let releaseFlip;
  const flipHold = new Promise((res) => {
    releaseFlip = res;
  });
  const flipPromise = asyncGate.runIfCurrentAsync(first.generation, async () => {
    order.push('flip');
    await flipHold;
    return 'done';
  });
  const reqPromise = asyncGate.requestDecidedAsync(
    () => 'vpn',
    () => {
      order.push('request');
    }
  );
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(order, ['flip']);
  releaseFlip();
  assert.equal(await flipPromise, 'done');
  const next = await reqPromise;
  assert.deepEqual(order, ['flip', 'request']);
  assert.equal(asyncGate.isCurrent(next.generation), true);
  assert.equal(asyncGate.isCurrent(first.generation), false);

  // Rapid toggles alternate under serialized gate.
  const toggleGate = new RouteGate();
  let isVpn = true;
  const [t1, t2] = await Promise.all([
    toggleGate.requestDecidedAsync(
      () => !isVpn,
      (v) => {
        isVpn = v;
      }
    ),
    toggleGate.requestDecidedAsync(
      () => !isVpn,
      (v) => {
        isVpn = v;
      }
    )
  ]);
  assert.deepEqual([t1.value, t2.value].sort(), [false, true]);
  assert.equal(isVpn, true);

  // Concurrent async requests persist strictly in generation order.
  const orderGate = new RouteGate();
  const persisted = [];
  await Promise.all(
    Array.from({ length: 8 }, () =>
      orderGate.requestDecidedAsync(
        () => true,
        () => {
          persisted.push(orderGate.current());
        }
      )
    )
  );
  assert.deepEqual(persisted, [1, 2, 3, 4, 5, 6, 7, 8]);

  // requestDecidedIfCurrentAsync rejects stale generation.
  const staleRes = await orderGate.requestDecidedIfCurrentAsync(
    3,
    () => 'stale',
    () => {}
  );
  assert.equal(staleRes, null);

  // RouteGatePool isolates scopes cleanly.
  const pool = new RouteGatePool();
  const gGlobal = pool.get('global');
  const gAcc = pool.get('acc-1');
  assert.notEqual(gGlobal, gAcc);
  assert.equal(pool.get('global'), gGlobal);
  assert.equal(pool.delete('acc-1'), true);
  assert.equal(pool.delete('acc-1'), false);
});
