import assert from 'node:assert/strict';
import test from 'node:test';

import { redactSensitiveText } from '../../frontend/services/markdown_lite.js';
import { renderMermaidToSvg } from '../../frontend/services/mermaid_lite.js';

test('P4B-07: redactSensitiveText redacts Mobile Relay pairing fragments and auth.<hostToken>', () => {
  const lanUrl = 'http://192.168.1.44:18422/m/#t=AbCdEf0123456789_tok&k=XyZ0123456789_key_abc';
  const redactedLan = redactSensitiveText(`Scan ${lanUrl} now`);
  assert.equal(redactedLan, 'Scan http://192.168.1.44:18422/m/#[REDACTED] now');
  assert.equal(redactedLan.includes('AbCdEf0123456789'), false);
  assert.equal(redactedLan.includes('XyZ0123456789'), false);

  const reversedLan = redactSensitiveText('http://10.0.0.5:18422/m/#k=KeyVal123456789&t=TokVal123456789');
  assert.equal(reversedLan, 'http://10.0.0.5:18422/m/#[REDACTED]');

  const workerUrl =
    'https://relay.example.workers.dev/m/#relay=wss%3A%2F%2Frelay.example.workers.dev&room=RoomId1234567890123456&k=Key1234567890123456';
  const redactedWorker = redactSensitiveText(`[pair](${workerUrl})`);
  assert.equal(redactedWorker, '[pair](https://relay.example.workers.dev/m/#[REDACTED])');
  assert.equal(redactedWorker.includes('RoomId1234567890123456'), false);

  const protoLine = 'Sec-WebSocket-Protocol: rjmm-relay-v1, auth.HostToken_0123456789ABCDEF';
  const redactedProto = redactSensitiveText(protoLine);
  assert.equal(redactedProto, 'Sec-WebSocket-Protocol: rjmm-relay-v1, auth.[REDACTED]');
  assert.equal(redactedProto.includes('HostToken_0123456789ABCDEF'), false);

  // Benign anchors and short filenames remain untouched
  assert.equal(
    redactSensitiveText('See https://example.com/docs#section-1 and auth.ts and #about=1'),
    'See https://example.com/docs#section-1 and auth.ts and #about=1'
  );
});

test('Phase 4.6 M-21: redactSensitiveText matches canonical backend pattern parity vectors', () => {
  const vectors = [
    [
      'Authorization: Basic dXNlcjpzZWNyZXQ=',
      'Authorization: Basic ********',
      'dXNlcjpzZWNyZXQ'
    ],
    [
      'Token ghu_AbCdEf0123456789xyz',
      'Token ghu_********',
      'AbCdEf0123456789xyz'
    ],
    [
      'https://relay.example.workers.dev/m/#relay=wss%3A%2F%2Frelay.example&room=rm01&k=Key12345&s=Sec98765',
      'https://relay.example.workers.dev/m/#[REDACTED]',
      'Sec98765'
    ],
    [
      'https://host.local/pair?t=abcd&s=MyRelaySecret123',
      'https://host.local/pair?t=[REDACTED]&s=[REDACTED]',
      'MyRelaySecret123'
    ],
    [
      'PrivateKey = AbCd1234',
      'PrivateKey = [REDACTED]',
      'AbCd1234'
    ],
    [
      '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
      '[REDACTED PRIVATE KEY]',
      'MIIBVQIBADAN'
    ],
    [
      'JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      'JWT eyJ********',
      'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
    ],
    [
      'Key sk-proj-abcdefghijklmno',
      'Key sk-proj-********',
      'abcdefghijklmno'
    ],
    [
      'Subprotocol auth.HostToken12345 and secret.RelaySec12345',
      'Subprotocol auth.[REDACTED] and secret.[REDACTED]',
      'RelaySec12345'
    ]
  ];

  for (const [input, expected, forbidden] of vectors) {
    const out = redactSensitiveText(input);
    assert.equal(out, expected);
    assert.equal(out.includes(forbidden), false);
  }
});

test('P4B-09: renderMermaidToSvg splits chained flowchart edges cleanly without greedy labels', () => {
  const simpleChain = renderMermaidToSvg('flowchart LR\n  A --> B --> C', true);
  assert.equal(simpleChain.ok, true);
  assert.equal(simpleChain.kind, 'flowchart');
  assert.equal((simpleChain.svg.match(/marker-end="url\(/g) || []).length, 2);
  assert.ok(simpleChain.svg.includes('>A<'));
  assert.ok(simpleChain.svg.includes('>B<'));
  assert.ok(simpleChain.svg.includes('>C<'));
  assert.equal(simpleChain.svg.includes('--&gt;'), false);

  const labeledChain = renderMermaidToSvg(
    'flowchart TD\n  A[Start] -->|ok| B(Check) -.->|retry| C{Done}',
    true
  );
  assert.equal(labeledChain.ok, true);
  assert.equal((labeledChain.svg.match(/marker-end="url\(/g) || []).length, 2);
  assert.ok(labeledChain.svg.includes('>Start<'));
  assert.ok(labeledChain.svg.includes('>Check<'));
  assert.ok(labeledChain.svg.includes('>Done<'));
  assert.ok(labeledChain.svg.includes('>ok<'));
  assert.ok(labeledChain.svg.includes('>retry<'));
  assert.ok(labeledChain.svg.includes('stroke-dasharray="5,4"'));

  const inlineLabeledChain = renderMermaidToSvg(
    'graph LR\n  A -- yes --> B -- no --> C',
    true
  );
  assert.equal(inlineLabeledChain.ok, true);
  assert.equal((inlineLabeledChain.svg.match(/marker-end="url\(/g) || []).length, 2);
  assert.ok(inlineLabeledChain.svg.includes('>yes<'));
  assert.ok(inlineLabeledChain.svg.includes('>no<'));
  assert.equal(inlineLabeledChain.svg.includes('--&gt;'), false);

  // Quoted arrow inside node label is NOT split as an edge
  const quotedNode = renderMermaidToSvg('flowchart LR\n  A["x --> y"] --> B[End]', true);
  assert.equal(quotedNode.ok, true);
  assert.equal((quotedNode.svg.match(/marker-end="url\(/g) || []).length, 1);
  assert.ok(quotedNode.svg.includes('x --&gt; y'));
  assert.ok(quotedNode.svg.includes('>End<'));

  // Zero unsafe SVG elements/attributes
  assert.equal(/<(?:script|foreignObject|iframe)\b|\bon[a-z]+=/i.test(labeledChain.svg), false);
});
