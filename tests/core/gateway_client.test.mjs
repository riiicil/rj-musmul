import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);

const {
  ProtoError,
  bytes,
  concat,
  decodeFields,
  fieldBytes,
  fieldString,
  fieldVarint,
  hex,
  num,
  str,
  varint
} = require('../../electron/dist/gateway/proto.js');

const {
  HandshakeError,
  initiatorHandshake,
  responderHandshake
} = require('../../electron/dist/gateway/noise.js');

const {
  GatewayClient,
  MAX_FRAME_PAYLOAD,
  SOCKET_OPEN_MS,
  VM_UNSURE_SOCKET_MS,
  vmConnectFirst
} = require('../../electron/dist/gateway/client.js');

const {
  normaliseEvent,
  normaliseHistory,
  normaliseSessionList,
  sessionSaysDone,
  stripAttachmentMarkers,
  turnLooksDone,
  workspacePath
} = require('../../electron/dist/gateway/events.js');

const {
  publicMuseText,
  readMuseChoices
} = require('../../electron/dist/gateway/museChoices.js');

const {
  classifyGatewaySignal,
  isDirect
} = require('../../electron/dist/gateway/httpProtocol.js');

const {
  ChannelError,
  ElectronHttpChannel,
  GatewayChannelManager,
  resolveGatewayPageScriptPath
} = require('../../electron/dist/gateway/httpChannel.js');

const {
  HybridNetworkRouter
} = require('../../electron/dist/network/hybridRouter.js');

function fakeGateway(opts) {
  let server = null;
  const states = opts.vmStates ? [...opts.vmStates] : null;
  let socketFails = opts.socketFails ?? 0;
  let socketHangs = opts.socketHangs ?? 0;
  let socketSilent = opts.socketSilent ?? 0;

  const env = {
    fetch: async (url, init) => {
      opts.calls?.push({ url, body: init?.body });
      if (url.startsWith('/api/session')) {
        const vm_state = states ? (states.length > 1 ? states.shift() : states[0]) : 'live';
        return {
          ok: true,
          status: 200,
          json: async () => ({
            endpoint_url: 'https://vm-123.metaaivm.com',
            vm_id: 'vm-123',
            vm_state
          })
        };
      }
      if (url === '/api/hatch/vm/wake') {
        return opts.wakeNeverAnswers
          ? new Promise(() => undefined)
          : { ok: true, status: 200, json: async () => ({}) };
      }
      if (url.startsWith('/api/hatch/token')) {
        const status = opts.tokenStatus ?? 200;
        return {
          ok: status === 200,
          status,
          json: async () => ({ token: 'SECRET-TOKEN' })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    openSocket: (url) => {
      assert.match(url, /wss:\/\/hatch\.metaaivm\.com\/v1\/noise\?/);
      opts.calls?.push({ url: 'socket' });
      if (socketFails > 0) {
        socketFails--;
        const dead = {
          binaryType: '',
          readyState: 3,
          send: () => undefined,
          close: () => undefined,
          onopen: null,
          onerror: null,
          onclose: null,
          onmessage: null
        };
        setTimeout(() => dead.onerror?.(), 0);
        return dead;
      }
      if (socketHangs > 0 || socketSilent > 0) {
        const triggerStall = () => {
          if (opts.onQuietSocket) setImmediate(() => opts.onQuietSocket());
        };
        const quiet = {
          binaryType: '',
          readyState: 1,
          send: () => {
            triggerStall();
          },
          close: () => {
            quiet.readyState = 3;
          },
          onopen: null,
          onerror: null,
          onclose: null,
          onmessage: null
        };
        if (socketHangs > 0) {
          socketHangs--;
          triggerStall();
        } else {
          socketSilent--;
          setTimeout(() => quiet.onopen?.(), 0);
        }
        return quiet;
      }
      const sock = {
        binaryType: '',
        readyState: 1,
        send: (d) => server.onClient(d),
        close: () => {
          sock.readyState = 3;
        },
        onopen: null,
        onerror: null,
        onclose: null,
        onmessage: null
      };
      const toClient = (m) => setTimeout(() => sock.onmessage?.({ data: m }), 0);
      const inbox = [];
      let waiter = null;
      let tx = null;
      let sendChain = Promise.resolve();
      const receive = () =>
        new Promise((res) => {
          if (inbox.length) res(inbox.shift());
          else waiter = res;
        });
      server = {
        onClient: (m) => {
          if (waiter) {
            const w = waiter;
            waiter = null;
            w(m);
          } else {
            inbox.push(m);
          }
        }
      };
      const serve = async (m) => {
        const pt = await tx.recv.decrypt(new Uint8Array(0), m);
        const f = decodeFields(pt);
        const outer = decodeFields(bytes(f, 4));
        const inner = decodeFields(bytes(outer, 2));
        const sid = num(inner, 1);
        const app = decodeFields(bytes(inner, 2));
        const bodyB = bytes(app, 4);
        const req = {
          method: str(app, 1),
          path: str(app, 2),
          body: bodyB ? JSON.parse(new TextDecoder().decode(bodyB)) : null
        };
        opts.handler(req, (frames) => {
          sendChain = sendChain.then(async () => {
            for (const fr of frames) {
              let frame;
              if (fr.status !== undefined) {
                let head = fieldVarint(1, fr.status);
                for (const [k, v] of fr.headers ?? []) {
                  head = concat(head, fieldBytes(2, concat(fieldString(1, k), fieldString(2, v))));
                }
                if (fr.data) head = concat(head, fieldBytes(3, fr.data));
                if (fr.end) head = concat(head, fieldVarint(4, 1));
                frame = concat(fieldVarint(1, sid), fieldBytes(3, head));
              } else {
                let b = fr.data ? fieldBytes(1, fr.data) : new Uint8Array(0);
                if (fr.end) b = concat(b, fieldVarint(2, 1));
                frame = concat(fieldVarint(1, sid), fieldBytes(4, b));
              }
              const whole = fieldBytes(1, frame);
              const total = Math.max(1, Math.ceil(whole.length / MAX_FRAME_PAYLOAD));
              for (let i = 0; i < total; i++) {
                const part = whole.subarray(i * MAX_FRAME_PAYLOAD, (i + 1) * MAX_FRAME_PAYLOAD);
                const enc = await tx.send.encrypt(
                  new Uint8Array(0),
                  concat(fieldVarint(1, 7), fieldVarint(2, i), fieldVarint(3, total), fieldBytes(4, part))
                );
                toClient(enc);
              }
            }
          });
          return sendChain;
        });
      };
      setTimeout(() => sock.onopen?.(), 0);
      void (async () => {
        const payload2 = opts.challenge
          ? concat(fieldVarint(1, 1), fieldVarint(2, 1), fieldBytes(3, randomBytes(32)))
          : fieldVarint(1, 0);
        const r = await responderHandshake({ receive, send: toClient, payload2 });
        tx = r.transport;
        for (;;) await serve(await receive());
      })();
      return sock;
    },
    randomUUID: () => randomUUID(),
    randomBytes: (n) => new Uint8Array(randomBytes(n)),
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t)
  };
  return env;
}

const fastClock = (env) => {
  let t = 0;
  env.now = () => t;
  env.setTimeout = (fn, ms) => {
    if (ms === 2_000) {
      t += ms;
      return setTimeout(fn, 0);
    }
    return setTimeout(fn, ms);
  };
  return env;
};

const longClock = (env, seen) => {
  let t = 0;
  const pendingLong = [];
  env.now = () => t;
  env.setTimeout = (fn, ms) => {
    seen.push(ms);
    if (ms === 2_000) {
      t += ms;
      return setTimeout(fn, 0);
    }
    if (ms >= 10_000) {
      const entry = { fn, ms, cleared: false };
      pendingLong.push(entry);
      return entry;
    }
    return setTimeout(fn, ms);
  };
  env.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object' && 'cleared' in handle) {
      handle.cleared = true;
      return;
    }
    clearTimeout(handle);
  };
  env.__flushLong = () => {
    const entry = pendingLong.find((e) => !e.cleared);
    if (!entry) return;
    entry.cleared = true;
    t += entry.ms;
    entry.fn();
  };
  return env;
};

function makePage(answers, proxy = 'PROXY 10.0.0.1:8080') {
  return {
    eval: async (code) => {
      if (code.startsWith('typeof window.__msg')) return true;
      if (code === 'location.origin') return 'https://muse.ai';
      for (const [k, v] of Object.entries(answers)) {
        if (code.includes(`__msg.${k}(`)) return v;
      }
      return undefined;
    },
    resolveProxy: async () => proxy,
    memoryBytes: () => null,
    destroy: () => undefined
  };
}

test('proto helpers round-trip fields and throw ProtoError on malformed input', () => {
  const raw = concat(
    fieldVarint(1, 300),
    fieldString(2, 'muse-gateway'),
    fieldBytes(3, Uint8Array.of(0xde, 0xad, 0xbe, 0xef))
  );
  const fields = decodeFields(raw);
  assert.equal(num(fields, 1), 300);
  assert.equal(num(fields, 99, 7), 7);
  assert.equal(str(fields, 2), 'muse-gateway');
  assert.equal(hex(bytes(fields, 3)), 'deadbeef');
  assert.equal(bytes(fields, 4), null);
  assert.equal(str(fields, 4), '');
  assert.deepEqual(varint(0), Uint8Array.of(0));
  assert.deepEqual(varint(128), Uint8Array.of(0x80, 0x01));

  // Truncated varint
  assert.throws(() => decodeFields(Uint8Array.of(0x80)), ProtoError);
  // Length overrun on wire type 2
  assert.throws(() => decodeFields(concat(varint((2 << 3) | 2), varint(10), Uint8Array.of(1, 2))), ProtoError);
  // Bad wire type (3 = deprecated start group)
  assert.throws(() => decodeFields(varint((1 << 3) | 3)), ProtoError);
  // Fixed32 / Fixed64 overrun
  assert.throws(() => decodeFields(concat(varint((1 << 3) | 5), Uint8Array.of(1, 2))), ProtoError);
  assert.throws(() => decodeFields(concat(varint((1 << 3) | 1), Uint8Array.of(1, 2, 3, 4))), ProtoError);
});

test('noise XX handshake round-trips transport messages and rejects challenge or tampering', async () => {
  const c2s = [];
  const s2c = [];
  let c2sWait = null;
  let s2cWait = null;
  const push = (arr, getWait, clearWait, msg) => {
    const w = getWait();
    if (w) {
      clearWait();
      w(msg);
    } else {
      arr.push(msg);
    }
  };
  const pop = (arr, setWait) =>
    new Promise((res) => {
      if (arr.length) res(arr.shift());
      else setWait(res);
    });

  const payload1 = fieldBytes(1, randomBytes(32));
  const payload2 = fieldVarint(1, 0);
  const respP = responderHandshake({
    receive: () => pop(c2s, (w) => { c2sWait = w; }),
    send: (m) => push(s2c, () => s2cWait, () => { s2cWait = null; }, m),
    payload2
  });
  const initTx = await initiatorHandshake({
    payload1,
    exchange: (m1) => {
      push(c2s, () => c2sWait, () => { c2sWait = null; }, m1);
      return pop(s2c, (w) => { s2cWait = w; });
    },
    deliver: (m3) => push(c2s, () => c2sWait, () => { c2sWait = null; }, m3),
    isChallenge: () => false
  });
  const resp = await respP;
  assert.deepEqual(resp.payload1, payload1);

  const enc1 = await initTx.send.encrypt(new Uint8Array(0), new TextEncoder().encode('hello-server'));
  const dec1 = await resp.transport.recv.decrypt(new Uint8Array(0), enc1);
  assert.equal(new TextDecoder().decode(dec1), 'hello-server');

  const enc2 = await resp.transport.send.encrypt(new Uint8Array(0), new TextEncoder().encode('hello-client'));
  const dec2 = await initTx.recv.decrypt(new Uint8Array(0), enc2);
  assert.equal(new TextDecoder().decode(dec2), 'hello-client');

  // Short message 2
  await assert.rejects(
    () => initiatorHandshake({
      payload1,
      exchange: async () => new Uint8Array(10),
      deliver: () => undefined
    }),
    (err) => err instanceof HandshakeError && err.step === 'message2'
  );

  // Tampered message 2 fails AES-GCM decrypt -> step crypto
  const tc2s = [];
  const ts2c = [];
  let tWait = null;
  let tsWait = null;
  const tamperedResp = responderHandshake({
    receive: () => new Promise((res) => (tc2s.length ? res(tc2s.shift()) : (tWait = res))),
    send: (m) => {
      const bad = new Uint8Array(m);
      bad[bad.length - 1] ^= 0xff;
      if (tsWait) {
        const w = tsWait;
        tsWait = null;
        w(bad);
      } else {
        ts2c.push(bad);
      }
    },
    payload2
  });
  tamperedResp.catch(() => undefined);
  await assert.rejects(
    () => initiatorHandshake({
      payload1,
      exchange: (m1) => {
        if (tWait) {
          const w = tWait;
          tWait = null;
          w(m1);
        } else {
          tc2s.push(m1);
        }
        return new Promise((res) => (ts2c.length ? res(ts2c.shift()) : (tsWait = res)));
      },
      deliver: () => undefined
    }),
    (err) => err instanceof HandshakeError && err.step === 'crypto'
  );

  // Challenge payload rejected -> step challenge
  const cc2s = [];
  const cs2c = [];
  let ccWait = null;
  let csWait = null;
  const challengeResp = responderHandshake({
    receive: () => new Promise((res) => (cc2s.length ? res(cc2s.shift()) : (ccWait = res))),
    send: (m) => {
      if (csWait) {
        const w = csWait;
        csWait = null;
        w(m);
      } else {
        cs2c.push(m);
      }
    },
    payload2: concat(fieldVarint(1, 1), fieldVarint(2, 1), fieldBytes(3, randomBytes(32)))
  });
  challengeResp.catch(() => undefined);
  await assert.rejects(
    () => initiatorHandshake({
      payload1,
      exchange: (m1) => {
        if (ccWait) {
          const w = ccWait;
          ccWait = null;
          w(m1);
        } else {
          cc2s.push(m1);
        }
        return new Promise((res) => (cs2c.length ? res(cs2c.shift()) : (csWait = res)));
      },
      deliver: () => undefined,
      isChallenge: (p2) => {
        const f = decodeFields(p2);
        return Boolean(f[1]) && num(f, 2, 0) === 1 && bytes(f, 3)?.length === 32;
      }
    }),
    (err) => err instanceof HandshakeError && err.step === 'challenge'
  );
});

test('GatewayClient reassembles >2x MAX_FRAME_PAYLOAD frames and streams NDJSON ack with drain/trim', async () => {
  const big = 'x'.repeat(MAX_FRAME_PAYLOAD * 2 + 123);
  const env = fakeGateway({
    handler: (req, reply) => {
      if (req.path.startsWith('/chat/history')) {
        reply([{
          status: 200,
          headers: [['content-type', 'application/json']],
          data: new TextEncoder().encode(JSON.stringify({ result: { chat_events: [], big } })),
          end: true
        }]);
      } else if (req.path === '/chat/stream') {
        const enc = (o) => new TextEncoder().encode(`${JSON.stringify(o)}\n`);
        reply([
          { status: 200, data: enc({ event: 'message.user', payload: { session_id: req.body.session_id } }) },
          { data: new TextEncoder().encode(JSON.stringify({ session_id: req.body.session_id, is_thread: true, ok: true })), end: true }
        ]);
      }
    }
  });
  const c = new GatewayClient(env);
  await c.connect();
  assert.equal(c.isOpen(), true);

  const r = await c.json('GET', '/chat/history?session_id=x', null, 5_000);
  assert.equal(r.status, 200);
  assert.equal(r.data.result.big.length, big.length);
  assert.deepEqual(c.errors, []);

  const sid = randomUUID();
  const id = await c.sendChat(sid, [{ type: 'text', text: 'hi' }], 'test');
  const st = await c.wait(id, 5_000);
  assert.equal(st.done, true);
  assert.equal(c.streamInfo(id).last.session_id, sid);
  assert.equal(c.streamInfo(id).last.is_thread, true);

  const d1 = c.drain(0);
  assert.deepEqual(d1.events.map((e) => normaliseEvent(e).kind), ['user', 'other']);
  c.trim(d1.next);
  const d2 = c.drain(d1.next);
  assert.equal(d2.events.length, 0);
  assert.equal(d2.dropped, 0);
});

test('GatewayClient challenge and 401 token failures never expose secret token', async () => {
  const c1 = new GatewayClient(fakeGateway({ handler: () => undefined, challenge: true }));
  await assert.rejects(
    () => c1.connect(),
    (err) => err.reason === 'connect_failed' && err.detail.step === 'challenge'
  );

  const c2 = new GatewayClient(fakeGateway({ handler: () => undefined, tokenStatus: 401 }));
  let caught = null;
  try {
    await c2.connect();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.reason, 'connect_failed');
  assert.equal(caught.detail.step, 'token');
  assert.equal(caught.detail.status, 401);
  assert.ok(!(String(caught.message) + JSON.stringify(caught)).includes('SECRET-TOKEN'));
});

test('GatewayClient fetchFile and streamed startFile/fileHead/takeFile respect max-byte cut', async () => {
  const env = fakeGateway({
    handler: (req, reply) => {
      if (req.path.startsWith('/fs/raw')) {
        reply([
          {
            status: 200,
            headers: [['content-type', 'video/mp4'], ['content-length', '10000']],
            data: new Uint8Array(5_000).fill(1)
          },
          { data: new Uint8Array(5_000).fill(2), end: true }
        ]);
      }
    }
  });
  const c = new GatewayClient(env);
  await c.connect();

  const ok = await c.fetchFile('/workspace/a.mp4', 5_000, 20_000);
  assert.equal(ok.status, 200);
  assert.equal(ok.contentType, 'video/mp4');
  assert.equal(ok.data.length, 10_000);

  const cut = await c.fetchFile('/workspace/a.mp4', 5_000, 6_000);
  assert.equal(cut.reset.reason, 'too large');

  const id = await c.startFile('/workspace/a.mp4', 20_000);
  const head = await c.fileHead(id, 5_000);
  assert.equal(head.status, 200);
  assert.equal(head.contentType, 'video/mp4');
  assert.equal(head.length, 10_000);
  assert.equal(head.reset, null);

  const pieces = [];
  for (let i = 0; i < 20; i++) {
    const piece = await c.takeFile(id, 3_000, 5_000);
    if (piece.data.length) pieces.push(piece.data);
    if (piece.done) break;
  }
  assert.ok(pieces.every((p) => p.length <= 3_000));
  const all = Buffer.concat(pieces);
  assert.equal(all.length, 10_000);
  assert.equal(all[4_999], 1);
  assert.equal(all[5_000], 2);

  const cutId = await c.startFile('/workspace/a.mp4', 6_000);
  await c.fileHead(cutId, 5_000);
  let last = await c.takeFile(cutId, 100_000, 5_000);
  while (!last.done) last = await c.takeFile(cutId, 100_000, 5_000);
  assert.equal(last.reset.reason, 'too large');
});

test('GatewayClient VM wake matrix covers SUSPENDED, RUNNING, UNKNOWN, DISABLED, network, and mutex', async () => {
  // SUSPENDED -> RUNNING
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['SUSPENDED', 'SUSPENDED', 'RUNNING'], calls })));
    const r = await c.connect();
    assert.equal(r.vmState, 'RUNNING');
    assert.equal(r.woke, true);
    assert.equal(c.isOpen(), true);
    assert.deepEqual(calls.filter((x) => x.url === '/api/hatch/vm/wake').map((x) => JSON.parse(x.body)), [{ vm_id: 'vm-123', retry_count: 0 }]);
    const order = calls.map((x) => x.url.split('?')[0]);
    assert.ok(order.indexOf('/api/hatch/token') > order.lastIndexOf('/api/session'));
  }

  // RUNNING does not wake
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['RUNNING'], calls })));
    const r = await c.connect();
    assert.equal(r.woke, false);
    assert.equal(calls.some((x) => x.url === '/api/hatch/vm/wake'), false);
  }

  // UNKNOWN fast sends wake without awaiting it
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['UNKNOWN'], calls, wakeNeverAnswers: true })));
    assert.deepEqual(await c.connect(), { vmState: 'UNKNOWN', woke: false });
    assert.equal(c.isOpen(), true);
    assert.deepEqual(calls.filter((x) => x.url === '/api/hatch/vm/wake').map((x) => JSON.parse(x.body)), [{ vm_id: 'vm-123', retry_count: 0 }]);
    assert.equal(calls.filter((x) => x.url === 'socket').length, 1);
  }

  // wake: false on UNKNOWN wakes nothing; on SUSPENDED fails as asleep
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['UNKNOWN'], calls })));
    assert.deepEqual(await c.connect({ wake: false }), { vmState: 'UNKNOWN', woke: false });
    assert.equal(calls.some((x) => x.url === '/api/hatch/vm/wake'), false);

    const asleep = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['SUSPENDED'], calls: [] })));
    await assert.rejects(
      () => asleep.connect({ wake: false }),
      (err) => err.reason === 'connect_failed' && err.detail.step === 'asleep'
    );
  }

  // UNKNOWN slow >= 5s reports wake trace; < 5s reports ordinary connect
  {
    const slowed = (ms) => {
      const env = fakeGateway({ handler: () => undefined, vmStates: ['UNKNOWN'] });
      let t = 0;
      env.now = () => t;
      const open = env.openSocket;
      env.openSocket = (u) => {
        t += ms;
        return open(u);
      };
      return new GatewayClient(env);
    };
    assert.deepEqual(await slowed(8_000).connect(), {
      vmState: 'UNKNOWN',
      woke: true,
      wake: { states: ['UNKNOWN'], ms: 8_000, tries: 0 }
    });
    assert.deepEqual(await slowed(3_000).connect(), { vmState: 'UNKNOWN', woke: false });
  }

  // UNKNOWN hanging socket gets VM_UNSURE_SOCKET_MS (15s) and wakes before socket
  {
    const calls = [];
    const seen = [];
    let env;
    env = longClock(
      fakeGateway({
        handler: () => undefined,
        vmStates: ['UNKNOWN'],
        socketHangs: 1,
        calls,
        onQuietSocket: () => env.__flushLong()
      }),
      seen
    );
    const c = new GatewayClient(env);
    const r = await c.connect();
    assert.deepEqual(r, { vmState: 'UNKNOWN', woke: true, wake: { states: ['UNKNOWN'], ms: 2_000, tries: 1 } });
    assert.equal(VM_UNSURE_SOCKET_MS, 15_000);
    assert.equal(seen[0], VM_UNSURE_SOCKET_MS);
    const order = calls.map((x) => x.url.split('?')[0]);
    assert.ok(order.indexOf('/api/hatch/vm/wake') < order.indexOf('socket'));
    assert.deepEqual(calls.filter((x) => x.url === '/api/hatch/vm/wake').map((x) => JSON.parse(x.body).retry_count), [0, 1]);
    assert.equal(calls.filter((x) => x.url === 'socket').length, 2);
  }

  // UNKNOWN silent socket continues into wake wait and connects on 2nd socket
  {
    const calls = [];
    let env;
    env = longClock(
      fakeGateway({
        handler: () => undefined,
        vmStates: ['UNKNOWN'],
        socketSilent: 1,
        calls,
        onQuietSocket: () => env.__flushLong()
      }),
      []
    );
    const c = new GatewayClient(env);
    const r = await c.connect();
    assert.equal(r.vmState, 'UNKNOWN');
    assert.equal(r.woke, true);
    assert.equal(r.wake.tries, 1);
    assert.equal(calls.filter((x) => x.url === 'socket').length, 2);
  }

  // RUNNING silent socket keeps SOCKET_OPEN_MS (30s) and fails as handshake
  {
    const calls = [];
    const seen = [];
    let env;
    env = longClock(
      fakeGateway({
        handler: () => undefined,
        vmStates: ['RUNNING'],
        socketSilent: 1,
        calls,
        onQuietSocket: () => env.__flushLong()
      }),
      seen
    );
    const c = new GatewayClient(env);
    await assert.rejects(
      () => c.connect(),
      (err) => err.reason === 'connect_failed' && err.detail.step === 'handshake'
    );
    assert.equal(seen[0], SOCKET_OPEN_MS);
    assert.equal(calls.some((x) => x.url === '/api/hatch/vm/wake'), false);
    assert.equal(calls.filter((x) => x.url === 'socket').length, 1);
  }

  // Single-flight connect() mutex shares one session read and one socket
  {
    const calls = [];
    const c = new GatewayClient(fakeGateway({ handler: () => undefined, vmStates: ['RUNNING'], calls }));
    const [a, b, third] = await Promise.all([c.connect(), c.connect({ wake: false }), c.connect()]);
    assert.deepEqual(a, { vmState: 'RUNNING', woke: false });
    assert.deepEqual(b, a);
    assert.deepEqual(third, a);
    assert.equal(calls.filter((x) => x.url === 'socket').length, 1);
    assert.equal(calls.filter((x) => x.url.startsWith('/api/session')).length, 1);
    await c.connect();
    assert.equal(calls.filter((x) => x.url === 'socket').length, 2);
  }

  // Failed first caller lets queued second caller retry
  {
    const calls = [];
    const c = new GatewayClient(fakeGateway({ handler: () => undefined, vmStates: ['DISABLED', 'RUNNING'], calls }));
    const [first, second] = await Promise.allSettled([c.connect(), c.connect()]);
    assert.equal(first.status, 'rejected');
    assert.equal(first.reason.detail.step, 'disabled');
    assert.equal(second.status, 'fulfilled');
    assert.deepEqual(second.value, { vmState: 'RUNNING', woke: false });
    assert.deepEqual(
      calls.map((x) => x.url.split('?')[0]),
      ['/api/session', '/api/session', '/api/hatch/token', '/api/hatch/noise-notary-token', 'socket']
    );
  }

  // vmConnectFirst predicate
  for (const s of [undefined, '', 'RUNNING', 'live', 'ready', 'UNKNOWN', 'unknown']) {
    assert.equal(vmConnectFirst(s), true, String(s));
  }
  for (const s of ['SUSPENDED', 'STOPPED', 'STARTING', 'DISABLED']) {
    assert.equal(vmConnectFirst(s), false, s);
  }

  // DISABLED -> checkpoint, no wake or token
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['DISABLED'], calls })));
    let err = null;
    try {
      await c.connect();
    } catch (e) {
      err = e;
    }
    assert.equal(err.reason, 'connect_failed');
    assert.equal(err.detail.step, 'disabled');
    assert.equal(classifyGatewaySignal(200, 'disabled', err.message), 'checkpoint');
    assert.equal(calls.some((x) => x.url === '/api/hatch/vm/wake' || x.url === '/api/hatch/token'), false);
  }

  // status: 0 -> network
  {
    const calls = [];
    const env = fastClock(fakeGateway({ handler: () => undefined, calls }));
    const c = new GatewayClient({
      ...env,
      fetch: (url) => {
        calls.push({ url });
        return Promise.reject(new TypeError('Failed to fetch'));
      }
    });
    let err = null;
    try {
      await c.connect();
    } catch (e) {
      err = e;
    }
    assert.equal(err.reason, 'connect_failed');
    assert.equal(err.detail.step, 'network');
    assert.equal(err.detail.status, 0);
    assert.equal(classifyGatewaySignal(0, 'network', err.message), null);
    assert.deepEqual(calls.map((x) => x.url), ['/api/session?vm_state=live']);
  }

  // SUSPENDED -> UNKNOWN with 1 failed socket connects on retry
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['SUSPENDED', 'SUSPENDED', 'UNKNOWN'], socketFails: 1, calls })));
    const r = await c.connect();
    assert.deepEqual(r, { vmState: 'UNKNOWN', woke: true, wake: { states: ['SUSPENDED', 'UNKNOWN'], ms: 10_000, tries: 2 } });
    assert.equal(calls.filter((x) => x.url === 'socket').length, 2);
  }

  // UNKNOWN with 2 failed sockets connects on 3rd
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['UNKNOWN'], socketFails: 2, calls })));
    const r = await c.connect();
    assert.deepEqual(r, { vmState: 'UNKNOWN', woke: true, wake: { states: ['UNKNOWN'], ms: 8_000, tries: 2 } });
    assert.equal(calls.filter((x) => x.url === 'socket').length, 3);
  }

  // UNKNOWN with unending socket failures stops after 90s / 15 tries
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['UNKNOWN'], socketFails: Infinity, calls })));
    let err = null;
    try {
      await c.connect();
    } catch (e) {
      err = e;
    }
    assert.equal(err.reason, 'connect_failed');
    assert.equal(err.detail.step, 'wake');
    assert.deepEqual(err.detail.wake, { states: ['UNKNOWN'], ms: 90_000, tries: 15 });
    assert.equal(calls.filter((x) => x.url === 'socket').length, 16);
    assert.deepEqual(calls.filter((x) => x.url === '/api/hatch/vm/wake').map((x) => JSON.parse(x.body).retry_count), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  }

  // Refused token during wake stops immediately
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['SUSPENDED', 'UNKNOWN'], tokenStatus: 401, calls })));
    await assert.rejects(
      () => c.connect(),
      (err) => err.reason === 'connect_failed' && err.detail.step === 'token' && err.detail.status === 401
    );
    assert.equal(calls.filter((x) => x.url === '/api/hatch/vm/wake').length, 1);
    assert.equal(calls.some((x) => x.url === 'socket'), false);
  }

  // SUSPENDED never wakes -> step wake after 90s, 9 wake posts
  {
    const calls = [];
    const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ['SUSPENDED'], calls })));
    await assert.rejects(
      () => c.connect(),
      (err) => err.reason === 'connect_failed' && err.detail.step === 'wake'
    );
    assert.deepEqual(calls.filter((x) => x.url === '/api/hatch/vm/wake').map((x) => JSON.parse(x.body).retry_count), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(calls.some((x) => x.url === '/api/hatch/token'), false);
  }
});

test('events and museChoices normalise history, commentary, streaming, choices, sessions, and workspace paths', () => {
  const h = normaliseHistory({
    result: {
      chat_events: [
        { event_name: 'message.user', display_text: 'Question 1', attachments: [{ path: '/workspace/in.csv' }] },
        {
          event_name: 'message.assistant',
          display_text: 'Part 1',
          display_text_ready: true,
          display_text_updated_at_ms: 10,
          payload: { status: 'completed', metadata: { message_kind: 'message' } }
        },
        {
          event_name: 'message.assistant',
          display_text: 'Part 2 [[hatch_widget:opt1]]',
          display_text_ready: true,
          display_text_updated_at_ms: 20,
          payload: {
            status: 'completed',
            metadata: { message_kind: 'message' },
            widgets: [{ kind: 'option', data: { options: ['Alpha', 'Beta', 'Alpha'] } }, { kind: 'other', data: {} }]
          },
          presentation: { files: [{ path: 'sandbox:///workspace/out/a.csv', mime: 'text/csv', byte_len: 12 }] }
        },
        { event_name: 'message.user', display_text: 'Question 2' },
        { event_name: 'message.assistant', display_text: '', display_text_ready: false }
      ]
    }
  });
  assert.equal(h.userMsgs, 2);
  assert.deepEqual(h.turns[0].assistant, { text: 'Part 1\n\nPart 2 [[hatch_widget:opt1]]', ready: true, final: true, updatedAtMs: 20 });
  assert.equal(publicMuseText(h.turns[0].assistant.text), 'Part 1\n\nPart 2');
  assert.deepEqual(h.turns[0].choices, [{ options: ['Alpha', 'Beta'] }]);
  assert.deepEqual(h.turns[0].files, [{ path: '/workspace/out/a.csv', mime: 'text/csv', byteLen: 12, name: null }]);
  assert.equal(turnLooksDone(h.turns[0]), true);
  assert.equal(turnLooksDone(h.turns[1]), false);
  assert.equal(normaliseHistory({ unexpected: true }), null);
  assert.equal(workspacePath('https://x/fs/raw/workspace/b.png?sig=1'), '/workspace/b.png');
  assert.equal(stripAttachmentMarkers('[file:text/csv workspace/user/files/a.csv]\nAnalyze'), 'Analyze');
  assert.deepEqual(readMuseChoices([{ kind: 'option', data: { options: ['Yes', 'No'] } }, { kind: 'option', data: { options: [''] } }]), [{ options: ['Yes', 'No'] }]);

  // Commentary vs streaming vs completed answer
  const user = { event_name: 'message.user', display_text: 'Write a short report' };
  const commentary = (text, ready, status) => ({
    event_name: 'message.assistant',
    display_text: text,
    display_text_ready: ready,
    display_text_updated_at_ms: 100,
    payload: { ...(status ? { status } : {}), metadata: { message_kind: 'commentary', public_commentary: true } }
  });
  const answer = (text, status) => ({
    event_name: 'message.assistant',
    display_text: text,
    display_text_ready: true,
    display_text_updated_at_ms: 200,
    payload: { ...(status ? { status } : {}), metadata: { message_kind: 'message' } }
  });
  const at = (...ev) => normaliseHistory({ result: { chat_events: [user, ...ev] } }).turns[0];

  assert.equal(turnLooksDone(at(commentary('', false))), false);
  const pre = at(commentary('Preparing draft...', true, 'completed'));
  assert.equal(pre.assistant.text, 'Preparing draft...');
  assert.equal(pre.assistant.final, false);
  assert.equal(turnLooksDone(pre), false);

  const streaming = at(commentary('Preparing draft...', true, 'completed'), answer('History'));
  assert.equal(streaming.assistant.text, 'History');
  assert.equal(streaming.assistant.ready, true);
  assert.equal(streaming.assistant.final, false);
  assert.equal(turnLooksDone(streaming), false);

  const done = at(commentary('Preparing draft...', true, 'completed'), answer('Complete report', 'completed'));
  assert.deepEqual(done.assistant, { text: 'Complete report', ready: true, final: true, updatedAtMs: 200 });
  assert.equal(turnLooksDone(done), true);
  assert.equal(turnLooksDone(at(answer('Part 1', 'completed'), answer('Part'))), false);

  // normaliseSessionList & sessionSaysDone
  const sessions = normaliseSessionList({
    result: {
      sessions: [
        { session_id: 's1', status: 'completed', updated_at_ms: 10_000, title: 'Hidden' },
        { session_id: 's2', status: 'running', updated_at_ms: 12_000 }
      ]
    }
  });
  assert.deepEqual(sessions, [
    { id: 's1', status: 'completed', updatedAtMs: 10_000 },
    { id: 's2', status: 'running', updatedAtMs: 12_000 }
  ]);
  assert.equal(normaliseSessionList({ bad: true }), null);

  const fileOnlyTurn = { user: { text: 'make script', prompt: 'make script', atMs: 10_400 }, assistant: null, status: null, files: [] };
  assert.equal(sessionSaysDone({ status: 'completed', updatedAtMs: 10_000 }, fileOnlyTurn, 1), true);
  assert.equal(sessionSaysDone({ status: 'completed', updatedAtMs: 10_000 }, fileOnlyTurn, 0), false);
  assert.equal(sessionSaysDone({ status: 'completed', updatedAtMs: 9_000 }, fileOnlyTurn, 1), false);
  assert.equal(sessionSaysDone({ status: 'running', updatedAtMs: 11_000 }, fileOnlyTurn, 1), false);
  assert.equal(sessionSaysDone({ status: 'failed', updatedAtMs: 10_000 }, fileOnlyTurn, 0), true);
});

test('httpProtocol classifies signals and detects DIRECT proxy entries', () => {
  assert.equal(classifyGatewaySignal(403, null, "We've detected unusual activity"), 'anomaly');
  assert.equal(classifyGatewaySignal(200, 'checkpoint_required', null), 'checkpoint');
  assert.equal(classifyGatewaySignal(429, null, null), 'quota');
  assert.equal(classifyGatewaySignal(401, null, null), 'needs_login');
  assert.equal(classifyGatewaySignal(502, null, 'bad gateway'), null);

  assert.equal(isDirect('PROXY 10.0.0.1:8080'), false);
  assert.equal(isDirect('SOCKS5 10.0.0.1:1080'), false);
  assert.equal(isDirect('DIRECT'), true);
  assert.equal(isDirect('PROXY 10.0.0.1:8080; DIRECT'), true);
});

test('ElectronHttpChannel validates bridge replies, guards DIRECT proxy, recovers zombie pages, caps downloads, and manages idle unload', async () => {
  // Malformed poll reply & oversized fileNext chunk -> protocol_mismatch
  const badPoll = new ElectronHttpChannel({
    openPage: async () => makePage({ connect: { ok: true, vmState: null }, poll: { events: 'nope' } }),
    script: () => ''
  });
  await badPoll.connect();
  await assert.rejects(() => badPoll.poll(), (e) => e.reason === 'protocol_mismatch');

  const hugeChunk = new ElectronHttpChannel({
    openPage: async () => makePage({
      connect: { ok: true, vmState: null },
      fileStart: { fid: 'f1', status: 200, contentType: 'image/png', length: null, reset: null },
      fileNext: { b64: 'A'.repeat(6_000_000), done: true, reset: null, timedOut: false }
    }),
    script: () => ''
  });
  await hugeChunk.connect();
  await assert.rejects(() => hugeChunk.fetchFile('/workspace/a.png', 10_000_000, new AbortController().signal), (e) => e.reason === 'protocol_mismatch');

  // Oversized wake trace -> protocol_mismatch; valid wake trace captured
  const badWake = new ElectronHttpChannel({
    openPage: async () => makePage({ connect: { ok: true, vmState: null, woke: true, wake: { states: Array(13).fill('X'), ms: 1, tries: 1 } } }),
    script: () => ''
  });
  await assert.rejects(() => badWake.connect(), (e) => e.reason === 'protocol_mismatch');

  const wake = { states: ['SUSPENDED', 'UNKNOWN'], ms: 10_000, tries: 2 };
  const okWake = new ElectronHttpChannel({
    openPage: async () => makePage({ connect: { ok: true, vmState: 'UNKNOWN', woke: true, wake } }),
    script: () => ''
  });
  await okWake.connect();
  assert.equal(okWake.lastWoke, true);
  assert.deepEqual(okWake.lastWake, wake);

  // DIRECT refused unless directAllowed() is true
  const directRefused = new ElectronHttpChannel({
    openPage: async () => makePage({ connect: { ok: true, vmState: null } }, 'DIRECT'),
    script: () => ''
  });
  await assert.rejects(() => directRefused.connect(), (e) => e instanceof ChannelError && e.reason === 'proxy');

  const directOk = new ElectronHttpChannel({
    openPage: async () => makePage({ connect: { ok: true, vmState: null } }, 'DIRECT'),
    script: () => '',
    directAllowed: () => true
  });
  await directOk.connect();
  assert.equal(directOk.isOpen(), true);

  // Zombie chrome-error://chromewebdata and null origins are destroyed and recover next attempt
  for (const badOrigin of ['chrome-error://chromewebdata', 'null']) {
    let opened = 0;
    let destroyed = 0;
    const connects = [];
    const ch = new ElectronHttpChannel({
      openPage: async () => {
        const n = ++opened;
        return {
          eval: async (code) => {
            if (code.startsWith('typeof window.__msg')) return true;
            if (code === 'location.origin') return n === 1 ? badOrigin : 'https://muse.ai';
            if (code.includes('__msg.connect(')) {
              connects.push(n);
              return { ok: true, vmState: null };
            }
            return undefined;
          },
          resolveProxy: async () => 'PROXY 10.0.0.1:8080',
          memoryBytes: () => null,
          destroy: () => {
            destroyed++;
          }
        };
      },
      script: () => ''
    });
    await assert.rejects(() => ch.connect(), (e) => e.reason === 'connect_failed');
    assert.deepEqual(connects, []);
    assert.equal(destroyed, 1);
    assert.equal(ch.hasPage(), false);
    await ch.connect();
    assert.equal(opened, 2);
    assert.deepEqual(connects, [2]);
    assert.equal(ch.isOpen(), true);
  }

  // Parallel download cap (2), content-length mismatch, oversize cut
  {
    let live = 0;
    let peak = 0;
    let seq = 0;
    const pulls = new Map();
    const ch = new ElectronHttpChannel({
      openPage: async () => ({
        eval: async (code) => {
          if (code.startsWith('typeof window.__msg')) return true;
          if (code === 'location.origin') return 'https://muse.ai';
          if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
          if (code.includes('__msg.fileStart(')) {
            live++;
            peak = Math.max(peak, live);
            const short = code.includes('short.mp4');
            return { fid: `f${++seq}`, status: 200, contentType: 'video/mp4', length: short ? 9 : 6, reset: null };
          }
          if (code.includes('__msg.fileNext(')) {
            const fid = /fileNext\("([^"]+)"/.exec(code)[1];
            const n = (pulls.get(fid) ?? 0) + 1;
            pulls.set(fid, n);
            await new Promise((r) => setTimeout(r, 5));
            if (n === 1) return { b64: '', done: false, reset: null, timedOut: true };
            return { b64: Buffer.from(n === 2 ? [1, 2, 3] : [4, 5, 6]).toString('base64'), done: n >= 3, reset: null, timedOut: false };
          }
          if (code.includes('__msg.fileDone(')) {
            live--;
            return true;
          }
          return undefined;
        },
        resolveProxy: async () => 'PROXY 10.0.0.1:8080',
        memoryBytes: () => null,
        destroy: () => undefined
      }),
      script: () => ''
    });
    await ch.connect();
    const got = await Promise.all([1, 2, 3, 4, 5].map((i) => ch.fetchFile(`/workspace/v${i}.mp4`, 1_000, new AbortController().signal)));
    assert.deepEqual(got.map((g) => [...g.data]), Array(5).fill([1, 2, 3, 4, 5, 6]));
    assert.equal(peak, 2);
    assert.equal(live, 0);
    await assert.rejects(() => ch.fetchFile('/workspace/short.mp4', 1_000, new AbortController().signal), (e) => e.reason === 'fetch_failed');
    await assert.rejects(() => ch.fetchFile('/workspace/v6.mp4', 4, new AbortController().signal), (e) => e.reason === 'fetch_failed');
    assert.equal(live, 0);
  }

  // checkOpen() detects idle 1006 close and failed call flips isOpen()
  {
    let socketOpen = false;
    let connects = 0;
    const ch = new ElectronHttpChannel({
      openPage: async () => ({
        eval: async (code) => {
          if (code.startsWith('typeof window.__msg')) return true;
          if (code === 'location.origin') return 'https://muse.ai';
          if (code.includes('__msg.state()')) {
            return { installed: true, open: socketOpen, openedAt: null, closedCode: socketOpen ? null : 1006, errors: 0 };
          }
          if (code.includes('__msg.connect(')) {
            connects++;
            socketOpen = true;
            return { ok: true, vmState: null };
          }
          if (code.includes('__msg.history(')) {
            if (!socketOpen) throw new Error('closed');
            return { status: 200, history: { turns: [], userMsgs: 0, unknownShape: false }, reset: null };
          }
          return undefined;
        },
        resolveProxy: async () => 'PROXY 10.0.0.1:8080',
        memoryBytes: () => null,
        destroy: () => undefined
      }),
      script: () => ''
    });
    await ch.connect();
    assert.equal(ch.isOpen(), true);
    socketOpen = false;
    assert.equal(await ch.checkOpen(), false);
    assert.equal(ch.isOpen(), false);
    await ch.connect();
    assert.equal(connects, 2);
    await ch.connect();
    assert.equal(connects, 2);
    socketOpen = false;
    await assert.rejects(() => ch.history('s1'), (e) => e.reason === 'stream_lost');
    assert.equal(ch.isOpen(), false);
  }

  // Idle close() keeps page for unloadAfterMs, reuses it if reconnected, or drops immediately with unloadPage
  {
    let opened = 0;
    let destroyed = 0;
    let socketCloses = 0;
    const ch = new ElectronHttpChannel({
      openPage: async () => {
        opened++;
        return {
          eval: async (code) => {
            if (code.startsWith('typeof window.__msg')) return true;
            if (code === 'location.origin') return 'https://muse.ai';
            if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
            if (code.includes('__msg.close()')) {
              socketCloses++;
              return true;
            }
            return undefined;
          },
          resolveProxy: async () => 'PROXY 10.0.0.1:8080',
          memoryBytes: () => null,
          destroy: () => {
            destroyed++;
          }
        };
      },
      script: () => '',
      unloadAfterMs: 60
    });
    await ch.connect();
    ch.close();
    assert.equal(ch.isOpen(), false);
    assert.equal(ch.hasPage(), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(socketCloses, 1);
    assert.equal(destroyed, 0);
    await ch.connect();
    assert.equal(opened, 1);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(destroyed, 0);
    ch.close();
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(destroyed, 1);
    assert.equal(ch.hasPage(), false);
    await ch.connect();
    assert.equal(opened, 2);
    ch.close({ unloadPage: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(destroyed, 2);
    assert.equal(ch.hasPage(), false);
  }

  // 401 once is connect_failed; twice in a row is needs_login
  {
    const ch = new ElectronHttpChannel({
      openPage: async () => makePage({ connect: { ok: false, reason: 'connect_failed', step: 'token', status: 401, message: 'unauthorized' } }),
      script: () => ''
    });
    await assert.rejects(() => ch.connect(), (e) => e.reason === 'connect_failed');
    await assert.rejects(() => ch.connect(), (e) => e.reason === 'needs_login');
  }
});

test('GatewayChannelManager fails closed when route is blocked and resolves bundle path', async () => {
  let loaderCalls = 0;
  let prepareCalls = 0;
  const manager = new GatewayChannelManager({
    getSession: () => ({}),
    prepareSession: () => {
      prepareCalls++;
    },
    isRouteOpen: () => false,
    isDirectAllowed: () => false,
    scriptLoader: () => '',
    electronLoader: () => {
      loaderCalls++;
      throw new Error('electronLoader must not be called for blocked route');
    }
  });

  await assert.rejects(
    () => manager.channelFor('acc-blocked').connect(),
    (err) => err instanceof ChannelError && err.reason === 'proxy'
  );
  assert.equal(loaderCalls, 0);
  assert.equal(prepareCalls, 0);

  const expected = path.resolve(process.cwd(), 'electron', 'dist', 'page', 'gatewayPage.iife.js');
  assert.equal(resolveGatewayPageScriptPath(), expected);
});

test('gatewayPage.iife.js bundle has no require() and installs complete __msg API in VM sandbox', () => {
  const bundlePath = resolveGatewayPageScriptPath();
  assert.equal(fs.existsSync(bundlePath), true, `Missing bundle: ${bundlePath}`);
  const source = fs.readFileSync(bundlePath, 'utf8');
  assert.ok(source.length > 0);
  assert.equal(/\brequire\s*\(/.test(source), false, 'Bundle must not contain require(');

  const sandbox = {
    console,
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    WebSocket: class FakeWs {
      close() {}
      send() {}
    },
    crypto: globalThis.crypto,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    DataView,
    BigInt
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'gatewayPage.iife.js' });

  const msg = sandbox.__msg;
  assert.ok(msg && typeof msg === 'object');
  assert.equal(msg.version, 1);
  for (const method of [
    'state',
    'connect',
    'send',
    'ack',
    'subscribe',
    'poll',
    'history',
    'sessions',
    'cancel',
    'probe',
    'fs',
    'fileStart',
    'pfs',
    'pfsReadStart',
    'fileNext',
    'fileDone',
    'close'
  ]) {
    assert.equal(typeof msg[method], 'function', `Missing __msg.${method}`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(msg.state())), {
    installed: true,
    open: false,
    openedAt: null,
    closedCode: null,
    errors: 0
  });
});

function createFakeBrowserWindowClass(options = {}) {
  const created = [];
  class FakeBrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.closeCalls = 0;
      this.destroyCalls = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        setWebRTCIPHandlingPolicy: () => undefined,
        setWindowOpenHandler: () => undefined,
        getOSProcessId: () => 1234,
        executeJavaScript: async (code) => {
          if (code.startsWith('typeof window.__msg')) return true;
          if (code === 'location.origin') return 'https://muse.ai';
          if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
          if (code.includes('__msg.close()')) return true;
          return undefined;
        }
      });
      created.push(this);
    }
    setMenu() {}
    isDestroyed() {
      return this.destroyed;
    }
    async loadURL() {}
    close() {
      this.closeCalls += 1;
      if (options.emitClosedOnClose !== false) {
        this.destroyed = true;
        this.emit('closed');
      }
    }
    destroy() {
      this.destroyCalls += 1;
      this.destroyed = true;
      this.emit('closed');
    }
  }
  return { FakeBrowserWindow, created };
}

test('GatewayChannelManager.useChannel refcounts idempotently, defers idle unload, and allows forced unloadPage', async () => {
  const { FakeBrowserWindow, created } = createFakeBrowserWindowClass({ emitClosedOnClose: true });
  const manager = new GatewayChannelManager({
    getSession: () => ({ resolveProxy: async () => 'PROXY 10.0.0.1:8080' }),
    prepareSession: () => undefined,
    isRouteOpen: () => true,
    isDirectAllowed: () => false,
    scriptLoader: () => '',
    unloadAfterMs: 30,
    electronLoader: () => ({ BrowserWindow: FakeBrowserWindow, app: { getAppMetrics: () => [] } })
  });

  const ch = manager.channelFor('acc-ref');
  assert.equal(manager.isChannelInUse('acc-ref'), false);
  const rel1 = manager.useChannel('acc-ref');
  const rel2 = manager.useChannel('acc-ref');
  assert.equal(manager.isChannelInUse('acc-ref'), true);

  await ch.connect();
  assert.equal(created.length, 1);
  assert.equal(ch.hasPage(), true);

  ch.close();
  await new Promise((r) => setTimeout(r, 85));
  assert.equal(ch.hasPage(), true);
  assert.equal(created[0].closeCalls, 0);

  // Releasing rel1 twice only decrements once; rel2 still keeps the page alive.
  rel1();
  rel1();
  assert.equal(manager.isChannelInUse('acc-ref'), true);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ch.hasPage(), true);

  // Releasing rel2 allows the rescheduled idle timer to unload the page.
  rel2();
  assert.equal(manager.isChannelInUse('acc-ref'), false);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(ch.hasPage(), false);
  assert.equal(created[0].closeCalls, 1);
  assert.equal(created[0].destroyCalls, 0);

  // Forced unloadPage: true unloads immediately even while useCount > 0.
  const relForce = manager.useChannel('acc-ref');
  assert.equal(manager.isChannelInUse('acc-ref'), true);
  await ch.connect();
  assert.equal(created.length, 2);
  ch.close({ unloadPage: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ch.hasPage(), false);
  assert.equal(created[1].closeCalls, 1);
  relForce();
  assert.equal(manager.isChannelInUse('acc-ref'), false);
});

test('ElectronHttpChannel.withFetchSlot cancels before wait and while queued without leaking slots', async () => {
  let fileStartCalls = 0;
  let live = 0;
  let peak = 0;
  let seq = 0;
  const releaseHolders = new Map();

  const ch = new ElectronHttpChannel({
    openPage: async () => ({
      eval: async (code) => {
        if (code.startsWith('typeof window.__msg')) return true;
        if (code === 'location.origin') return 'https://muse.ai';
        if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
        if (code.includes('__msg.fileStart(')) {
          fileStartCalls += 1;
          live += 1;
          peak = Math.max(peak, live);
          const fid = `f${++seq}`;
          return { fid, status: 200, contentType: 'text/plain', length: 3, reset: null };
        }
        if (code.includes('__msg.fileNext(')) {
          const fid = /fileNext\("([^"]+)"/.exec(code)[1];
          await new Promise((resolve) => {
            releaseHolders.set(fid, resolve);
          });
          return { b64: Buffer.from([1, 2, 3]).toString('base64'), done: true, reset: null, timedOut: false };
        }
        if (code.includes('__msg.fileDone(')) {
          live -= 1;
          return true;
        }
        return undefined;
      },
      resolveProxy: async () => 'PROXY 10.0.0.1:8080',
      memoryBytes: () => null,
      destroy: () => undefined
    }),
    script: () => ''
  });

  await ch.connect();

  // Aborted before waiting -> immediate ChannelError('cancelled') without calling fileStart.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => ch.fetchFile('/workspace/pre.txt', 100, preAborted.signal),
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );
  assert.equal(fileStartCalls, 0);

  // Fill both parallel fetch slots (GW_FETCH_PARALLEL = 2).
  const p1 = ch.fetchFile('/workspace/h1.txt', 100, new AbortController().signal);
  const p2 = ch.fetchFile('/workspace/h2.txt', 100, new AbortController().signal);
  while (releaseHolders.size < 2) {
    await new Promise((r) => setTimeout(r, 5));
  }

  // Queue waiter 3 (will abort while queued) and waiter 4 (must proceed cleanly).
  const q3Ctrl = new AbortController();
  const p3 = ch.fetchFile('/workspace/q3.txt', 100, q3Ctrl.signal);
  const p4 = ch.fetchFile('/workspace/q4.txt', 100, new AbortController().signal);
  await new Promise((r) => setTimeout(r, 10));

  q3Ctrl.abort();
  await assert.rejects(
    () => p3,
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );

  // Release holder 1 so waiter 4 gets the freed slot (q3 never ran fileStart).
  releaseHolders.get('f1')();
  while (!releaseHolders.has('f3')) {
    await new Promise((r) => setTimeout(r, 5));
  }
  releaseHolders.get('f2')();
  releaseHolders.get('f3')();

  const [r1, r2, r4] = await Promise.all([p1, p2, p4]);
  assert.deepEqual([...r1.data], [1, 2, 3]);
  assert.deepEqual([...r2.data], [1, 2, 3]);
  assert.deepEqual([...r4.data], [1, 2, 3]);
  assert.equal(fileStartCalls, 3);
  assert.equal(peak, 2);
  assert.equal(live, 0);
});

test('GatewayChannelManager prefers win.close() once and falls back to win.destroy() after 500ms if unclosed', async () => {
  // Case 1: graceful close emits 'closed' -> destroy() is never called; double close is guarded.
  {
    const { FakeBrowserWindow, created } = createFakeBrowserWindowClass({ emitClosedOnClose: true });
    const manager = new GatewayChannelManager({
      getSession: () => ({ resolveProxy: async () => 'PROXY 10.0.0.1:8080' }),
      prepareSession: () => undefined,
      isRouteOpen: () => true,
      isDirectAllowed: () => false,
      scriptLoader: () => '',
      electronLoader: () => ({ BrowserWindow: FakeBrowserWindow, app: { getAppMetrics: () => [] } })
    });
    const ch = manager.channelFor('acc-graceful');
    await ch.connect();
    ch.close({ unloadPage: true });
    ch.close({ unloadPage: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(created[0].closeCalls, 1);
    assert.equal(created[0].destroyCalls, 0);
  }

  // Case 2: hung close() never emits 'closed' -> fallback destroy() fires after 500ms.
  {
    const { FakeBrowserWindow, created } = createFakeBrowserWindowClass({ emitClosedOnClose: false });
    const manager = new GatewayChannelManager({
      getSession: () => ({ resolveProxy: async () => 'PROXY 10.0.0.1:8080' }),
      prepareSession: () => undefined,
      isRouteOpen: () => true,
      isDirectAllowed: () => false,
      scriptLoader: () => '',
      electronLoader: () => ({ BrowserWindow: FakeBrowserWindow, app: { getAppMetrics: () => [] } })
    });
    const ch = manager.channelFor('acc-hung');
    await ch.connect();
    const start = Date.now();
    ch.close({ unloadPage: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(created[0].closeCalls, 1);
    assert.equal(created[0].destroyCalls, 0);
    await new Promise((r) => setTimeout(r, 560));
    assert.equal(created[0].closeCalls, 1);
    assert.equal(created[0].destroyCalls, 1);
    assert.ok(Date.now() - start >= 490);
  }
});

test('HybridNetworkRouter.registerAccountSessionLocked serializes with setAccountMode without cancelling in-flight connect', async () => {
  const createFakeForwarder = async () => ({
    port: 49999,
    proxyUrl: () => 'socks5://127.0.0.1:49999',
    setMode: () => undefined,
    close: async () => undefined
  });
  let releaseProbe = null;
  const router = new HybridNetworkRouter({
    sidecars: {
      startWireproxy: async () => { throw new Error('unused'); },
      startXray: async () => { throw new Error('unused'); },
      startSsh: async () => { throw new Error('unused'); },
      stopAll: async () => undefined
    },
    prober: {
      probeDirectIp: async () => '1.2.3.4',
      probeThroughForwarder: async () =>
        new Promise((resolve) => {
          releaseProbe = () => resolve('5.6.7.8');
        })
    },
    createForwarder: createFakeForwarder,
    probeRetryDelaysMs: []
  });

  // Case 1: setAccountMode waits for in-flight registerAccountSessionLocked to finish.
  const events = [];
  let releaseFirstPin = null;
  let pinCall = 0;
  const sess = {
    setProxy: async (cfg) => {
      const n = ++pinCall;
      events.push(`setProxy:${n}:start:${cfg.proxyRules}`);
      if (n === 1) {
        await new Promise((resolve) => {
          releaseFirstPin = resolve;
        });
      }
      events.push(`setProxy:${n}:end:${cfg.proxyRules}`);
    },
    closeAllConnections: async () => {
      events.push(`close:${pinCall}`);
    }
  };

  let modeInDb = 'global_vpn';
  const regP = router.registerAccountSessionLocked('a1', sess, () => {
    events.push(`resolve:${modeInDb}`);
    return modeInDb;
  });
  await new Promise((r) => setTimeout(r, 10));
  modeInDb = 'direct';
  const modeP = router.setAccountMode('a1', 'direct');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events, [
    'resolve:global_vpn',
    'setProxy:1:start:127.0.0.1:9'
  ]);
  releaseFirstPin();
  await Promise.all([regP, modeP]);
  assert.deepEqual(events, [
    'resolve:global_vpn',
    'setProxy:1:start:127.0.0.1:9',
    'setProxy:1:end:127.0.0.1:9',
    'close:1',
    'setProxy:2:start:127.0.0.1:9',
    'setProxy:2:end:127.0.0.1:9',
    'close:2'
  ]);

  // Case 2: registerAccountSessionLocked waits for in-flight setAccountMode before reading resolveMode().
  const events2 = [];
  let releaseModePin = null;
  let pinCall2 = 0;
  const sess2 = {
    setProxy: async (cfg) => {
      const n = ++pinCall2;
      events2.push(`setProxy:${n}:start:${cfg.proxyRules}`);
      if (n === 2) {
        await new Promise((resolve) => {
          releaseModePin = resolve;
        });
      }
      events2.push(`setProxy:${n}:end:${cfg.proxyRules}`);
    },
    closeAllConnections: async () => {
      events2.push(`close:${pinCall2}`);
    }
  };
  await router.registerAccountSession('a2', sess2, 'global_vpn');
  events2.length = 0;
  let dbMode2 = 'global_vpn';
  const setMode2 = router.setAccountMode('a2', 'account_proxy');
  await new Promise((r) => setTimeout(r, 10));
  dbMode2 = 'account_proxy';
  const reg2 = router.registerAccountSessionLocked('a2', sess2, () => {
    events2.push(`resolve2:${dbMode2}`);
    return dbMode2;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events2, ['setProxy:2:start:127.0.0.1:9']);
  releaseModePin();
  await Promise.all([setMode2, reg2]);
  assert.deepEqual(events2, [
    'setProxy:2:start:127.0.0.1:9',
    'setProxy:2:end:127.0.0.1:9',
    'close:2',
    'resolve2:account_proxy',
    'setProxy:3:start:127.0.0.1:9',
    'setProxy:3:end:127.0.0.1:9',
    'close:3'
  ]);

  // Case 3: registerAccountSessionLocked does NOT supersede an in-flight connectAccount().
  const sess3 = {
    setProxy: async () => undefined,
    closeAllConnections: async () => undefined
  };
  const connectP = router.connectAccount('a3', {
    kind: 'socks5',
    profileId: 'p1',
    label: 'Proxy 1',
    host: '10.0.0.1',
    port: 1080
  });
  while (!releaseProbe) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await router.registerAccountSessionLocked('a3', sess3, () => 'account_proxy');
  releaseProbe();
  const status = await connectP;
  assert.equal(status.superseded, undefined);
  assert.equal(status.phase, 'connected');
  await router.shutdown();
});

test('4.6 M-12: GatewayChannelManager single-flights page creation and serializes concurrent probe and connect', async () => {
  let releaseLoad = null;
  let loadCalls = 0;
  let failNextLoad = false;
  const created = [];
  const evalLog = [];

  class SlowBrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.closeCalls = 0;
      this.destroyCalls = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        setWebRTCIPHandlingPolicy: () => undefined,
        setWindowOpenHandler: () => undefined,
        getOSProcessId: () => 5678,
        executeJavaScript: async (code) => {
          evalLog.push(code);
          if (code.startsWith('typeof window.__msg')) return true;
          if (code === 'location.origin') return 'https://muse.ai';
          if (code.includes('__msg.state()')) return { open: true };
          if (code.includes('__msg.connect(')) {
            await new Promise((r) => setTimeout(r, 20));
            return { ok: true, vmState: null };
          }
          if (code.includes('__msg.probe(')) {
            await new Promise((r) => setTimeout(r, 20));
            return { ok: true, status: 200, step: null, message: '' };
          }
          if (code.includes('__msg.close()')) return true;
          return undefined;
        }
      });
      created.push(this);
    }
    setMenu() {}
    isDestroyed() {
      return this.destroyed;
    }
    async loadURL() {
      loadCalls += 1;
      if (failNextLoad) {
        failNextLoad = false;
        throw new Error('net::ERR_CONNECTION_FAILED');
      }
      await new Promise((resolve) => {
        releaseLoad = resolve;
      });
    }
    close() {
      this.closeCalls += 1;
      this.destroyed = true;
      this.emit('closed');
    }
    destroy() {
      this.destroyCalls += 1;
      this.destroyed = true;
      this.emit('closed');
    }
  }

  const manager = new GatewayChannelManager({
    getSession: () => ({ resolveProxy: async () => 'PROXY 10.0.0.1:8080' }),
    prepareSession: () => undefined,
    isRouteOpen: () => true,
    isDirectAllowed: () => false,
    scriptLoader: () => '',
    electronLoader: () => ({ BrowserWindow: SlowBrowserWindow, app: { getAppMetrics: () => [] } })
  });

  // Concurrent connect + connect + probe on the same account must create exactly one hidden window.
  const ch = manager.channelFor('acc-race');
  const pConnect1 = ch.connect();
  const pConnect2 = ch.connect();
  const pProbe = manager.probeAccount('acc-race');

  while (!releaseLoad) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(created.length, 1, 'concurrent connect and probe must spawn only one hidden window');
  assert.equal(loadCalls, 1);

  releaseLoad();
  const [, , probeRes] = await Promise.all([pConnect1, pConnect2, pProbe]);
  assert.equal(probeRes.ok, true);
  assert.equal(created.length, 1);
  assert.equal(
    evalLog.filter((c) => c.includes('__msg.connect(')).length,
    1,
    'duplicate concurrent connect must reuse the single connect call'
  );

  // Error during open clears openingPromises so a subsequent retry succeeds cleanly.
  manager.dropAccount('acc-race');
  failNextLoad = true;
  await assert.rejects(() => manager.channelFor('acc-race').connect(), ChannelError);
  assert.equal(created[1].closeCalls, 1, 'failed open window must be destroyed');

  releaseLoad = null;
  const retryP = manager.channelFor('acc-race').connect();
  while (!releaseLoad) {
    await new Promise((r) => setTimeout(r, 5));
  }
  releaseLoad();
  await retryP;
  assert.equal(created.length, 3);
  manager.disposeAll();
});

test('4.6 M-25: ElectronHttpChannel.connect(signal) rejects promptly on abort across async hops', async () => {
  // Case 1: Pre-aborted signal rejects immediately before touching openPage.
  let openCalls = 0;
  const ch1 = new ElectronHttpChannel({
    openPage: async () => {
      openCalls += 1;
      throw new Error('should not be called');
    },
    script: () => ''
  });
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => ch1.connect(preAborted.signal),
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );
  assert.equal(openCalls, 0);

  // Case 2: Abort while window.__msg.connect() is hanging (simulating 240s wait) rejects promptly.
  let connectEvalCalls = 0;
  let hangConnect = true;
  const ch2 = new ElectronHttpChannel({
    openPage: async () => ({
      eval: async (code) => {
        if (code.startsWith('typeof window.__msg')) return true;
        if (code === 'location.origin') return 'https://muse.ai';
        if (code.includes('__msg.connect(')) {
          connectEvalCalls += 1;
          if (hangConnect) {
            return new Promise(() => undefined);
          }
          return { ok: true, vmState: null };
        }
        return undefined;
      },
      resolveProxy: async () => 'PROXY 10.0.0.1:8080',
      memoryBytes: () => null,
      destroy: () => undefined
    }),
    script: () => ''
  });

  const ctrl = new AbortController();
  const startedAt = Date.now();
  const pHang = ch2.connect(ctrl.signal);
  setTimeout(() => ctrl.abort(), 20);
  await assert.rejects(
    () => pHang,
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );
  assert.ok(Date.now() - startedAt < 500, 'aborted connect must reject promptly without hanging');
  assert.equal(connectEvalCalls, 1);

  // After single-caller abort clears connectOp, a subsequent connect succeeds cleanly.
  hangConnect = false;
  await ch2.connect();
  assert.equal(ch2.isOpen(), true);

  // Case 3: When two callers share an in-flight connect and only one aborts, the second completes.
  let releaseResolveProxy = null;
  const ch3 = new ElectronHttpChannel({
    openPage: async () => ({
      eval: async (code) => {
        if (code.startsWith('typeof window.__msg')) return true;
        if (code === 'location.origin') return 'https://muse.ai';
        if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
        return undefined;
      },
      resolveProxy: async () =>
        new Promise((resolve) => {
          releaseResolveProxy = () => resolve('PROXY 10.0.0.1:8080');
        }),
      memoryBytes: () => null,
      destroy: () => undefined
    }),
    script: () => ''
  });
  const abortA = new AbortController();
  const pA = ch3.connect(abortA.signal);
  const pB = ch3.connect();
  while (!releaseResolveProxy) {
    await new Promise((r) => setTimeout(r, 5));
  }
  abortA.abort();
  await assert.rejects(
    () => pA,
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );
  releaseResolveProxy();
  await pB;
  assert.equal(ch3.isOpen(), true);
});

test('4.6 M-26: concurrent NDJSON streams isolate multi-byte UTF-8 decoder state and flush on stream end', async () => {
  const utf8A = Buffer.from(JSON.stringify({ stream: 'A', text: '\u4f60\u597d\u4e16\u754c' }) + '\n', 'utf8');
  const utf8B = Buffer.from(
    JSON.stringify({ stream: 'B', text: `clef-${String.fromCodePoint(0x1d11e)}-ok` }),
    'utf8'
  );
  // Split right in the middle of a 3-byte UTF-8 char in stream A and a 4-byte UTF-8 char in stream B.
  const splitA = utf8A.indexOf(0xe4) + 1;
  const splitB = utf8B.indexOf(0xf0) + 2;
  assert.ok(splitA > 1 && splitB > 2);

  const pendingSenders = [];
  const env = fakeGateway({
    handler: (_req, send) => {
      pendingSenders.push(send);
      if (pendingSenders.length === 2) {
        const [sendA, sendB] = pendingSenders;
        // Interleave first half of A, first half of B, second half of A, second half of B (no trailing newline on B).
        // fakeGateway chains send() calls sequentially so Noise transport nonces always arrive in exact order.
        void sendA([{ status: 200, data: utf8A.subarray(0, splitA) }]);
        void sendB([{ status: 200, data: utf8B.subarray(0, splitB) }]);
        void sendA([{ data: utf8A.subarray(splitA), end: true }]);
        void sendB([{ data: utf8B.subarray(splitB), end: true }]);
      }
    }
  });

  const c = new GatewayClient(env);
  await c.connect();
  const sA = await c.subscribe('sess-utf8-a');
  const sB = await c.sendChat('sess-utf8-b', [{ type: 'text', text: 'hi' }], 'node-1');
  await Promise.all([c.wait(sA, 5_000, true), c.wait(sB, 5_000, true)]);

  const drained = c.drain(0);
  const recA = drained.events.find((e) => e.stream === sA)?.rec;
  const recB = drained.events.find((e) => e.stream === sB)?.rec;
  assert.deepEqual(recA, { stream: 'A', text: '\u4f60\u597d\u4e16\u754c' });
  assert.deepEqual(recB, { stream: 'B', text: `clef-${String.fromCodePoint(0x1d11e)}-ok` });
  c.close();
});

test('5.1 M-71: mid-download abort throws cancelled instead of fetch_failed', async () => {
  const ac = new AbortController();
  let fileDoneCalls = 0;
  const ch = new ElectronHttpChannel({
    openPage: async () => ({
      eval: async (code) => {
        if (code.startsWith('typeof window.__msg')) return true;
        if (code === 'location.origin') return 'https://muse.ai';
        if (code.includes('__msg.connect(')) return { ok: true, vmState: null };
        if (code.includes('__msg.fileStart(')) {
          return { fid: 'f1', status: 200, contentType: 'image/png', length: 6, reset: null };
        }
        if (code.includes('__msg.fileNext(')) {
          ac.abort();
          return { b64: Buffer.from([1, 2, 3]).toString('base64'), done: false, reset: null, timedOut: false };
        }
        if (code.includes('__msg.fileDone(')) {
          fileDoneCalls += 1;
          return true;
        }
        return undefined;
      },
      resolveProxy: async () => 'PROXY 10.0.0.1:8080',
      memoryBytes: () => null,
      destroy: () => undefined
    }),
    script: () => ''
  });
  await ch.connect();
  await assert.rejects(
    () => ch.fetchFile('/workspace/pic.png', 1_000, ac.signal),
    (err) => err instanceof ChannelError && err.reason === 'cancelled'
  );
  assert.equal(fileDoneCalls, 1);
});

test('5.1 M-74: GatewayClient.open() closes WebSocket on timeout and onerror', async () => {
  for (const mode of ['timeout', 'error']) {
    let closedCount = 0;
    let openTimer = null;
    const base = fakeGateway({ handler: () => undefined, vmStates: ['RUNNING'] });
    const env = {
      ...base,
      setTimeout: (fn, ms) => {
        if (mode === 'timeout' && ms >= 10_000) {
          openTimer = fn;
          return 1;
        }
        return setTimeout(fn, ms);
      },
      clearTimeout: (t) => {
        if (t !== 1) clearTimeout(t);
      },
      openSocket: () => {
        const sock = {
          binaryType: '',
          readyState: 0,
          send: () => undefined,
          close: () => {
            closedCount += 1;
            sock.readyState = 3;
          },
          onopen: null,
          onerror: null,
          onclose: null,
          onmessage: null
        };
        if (mode === 'timeout') {
          setImmediate(() => openTimer?.());
        } else {
          setImmediate(() => sock.onerror?.());
        }
        return sock;
      }
    };
    const c = new GatewayClient(env);
    await assert.rejects(
      () => c.connect({ wake: false }),
      (err) => err.reason === 'connect_failed' && err.detail.step === 'socket'
    );
    assert.equal(closedCount, 1, `expected socket close on ${mode}`);
  }
});

test('5.1 M-76: hidden gateway page blocks off-origin will-redirect and checks origin at bootstrap', async () => {
  const listeners = new Map();
  class FakeBrowserWindow {
    constructor() {
      this.webContents = {
        setWebRTCIPHandlingPolicy: () => undefined,
        setWindowOpenHandler: () => undefined,
        on: (ev, fn) => listeners.set(ev, fn),
        executeJavaScript: async () => undefined,
        getOSProcessId: () => 0
      };
    }
    setMenu() {}
    isDestroyed() { return false; }
    once() {}
    close() {}
    destroy() {}
    async loadURL() {}
  }
  const mgr = new GatewayChannelManager({
    getSession: () => ({ resolveProxy: async () => 'PROXY 10.0.0.1:8080' }),
    prepareSession: () => undefined,
    isRouteOpen: () => true,
    isDirectAllowed: () => false,
    scriptLoader: () => '',
    electronLoader: () => ({ BrowserWindow: FakeBrowserWindow, app: {} })
  });
  await mgr.channelFor('acc-redir').probe().catch(() => undefined);
  const onRedirect = listeners.get('will-redirect');
  assert.equal(typeof onRedirect, 'function');

  let blockedEvil = false;
  onRedirect({ preventDefault: () => { blockedEvil = true; } }, 'https://evil.example/steal');
  assert.equal(blockedEvil, true);

  let blockedSame = false;
  onRedirect({ preventDefault: () => { blockedSame = true; } }, 'https://muse.ai/other');
  assert.equal(blockedSame, false);

  let blockedBad = false;
  onRedirect({ preventDefault: () => { blockedBad = true; } }, 'not a valid url');
  assert.equal(blockedBad, true);

  const gwSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/src/gateway/gatewayPage.ts'),
    'utf8'
  );
  assert.match(gwSrc, /typeof location !== 'undefined'/);
  assert.match(gwSrc, /location\?\.origin/);
  assert.match(gwSrc, /ORIGIN/);
  mgr.disposeAll();
});

test('5.1 M-79a: GatewayClient validates chunk total mismatch and clears assembling/streams on close()', async () => {
  const env = fakeGateway({ handler: () => undefined, vmStates: ['RUNNING'] });
  const c = new GatewayClient(env);
  await c.connect();
  c.tx = {
    send: c.tx.send,
    recv: { decrypt: async (_ad, ct) => ct }
  };
  const makeChunk = (cid, idx, total, data) =>
    concat(fieldVarint(1, cid), fieldVarint(2, idx), fieldVarint(3, total), fieldBytes(4, data));
  await c.onTransport(makeChunk(42, 0, 2, Uint8Array.of(1, 2)));
  assert.equal(c.assembling.size, 1);
  await assert.rejects(
    () => c.onTransport(makeChunk(42, 1, 3, Uint8Array.of(3, 4))),
    (err) => err instanceof ProtoError && /mismatched chunk total/i.test(err.message)
  );
  assert.equal(c.assembling.size, 0);

  await c.onTransport(makeChunk(43, 0, 2, Uint8Array.of(5)));
  c.streams.set(999, {
    id: 999,
    kind: 'plain',
    status: null,
    headers: [],
    body: [],
    bytes: 0,
    done: false,
    reset: null,
    buf: '',
    decoder: null,
    last: null,
    t0: 0,
    tEnd: null,
    limit: 10,
    waiters: []
  });
  c.close();
  assert.equal(c.assembling.size, 0);
  assert.equal(c.streams.size, 0);
});
