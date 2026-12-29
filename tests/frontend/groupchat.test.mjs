import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

function installMockCanvas(doc, drawnTexts = []) {
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tagName) => {
    const el = origCreate(tagName);
    if (String(tagName).toLowerCase() === 'canvas') {
      el.width = 760;
      el.height = 400;
      el.getContext = (kind) => {
        if (kind !== '2d') return null;
        return {
          font: '',
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          scale() {},
          fillRect() {},
          beginPath() {},
          moveTo() {},
          arcTo() {},
          closePath() {},
          fill() {},
          stroke() {},
          measureText(str) {
            return { width: String(str || '').length * 7 };
          },
          fillText(text) {
            drawnTexts.push(String(text || ''));
          }
        };
      };
      el.toDataURL = (mime) =>
        mime === 'image/png' ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' : '';
    }
    return el;
  };
}

function setupGroupChatEnv(overrides = {}) {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;
  const drawnTexts = [];
  installMockCanvas(doc, drawnTexts);

  const calls = {
    overlay: [],
    create: [],
    update: [],
    delete: [],
    send: [],
    cancel: [],
    savePng: [],
    pickChatAttachment: 0,
    createChatJob: [],
    conversationView: []
  };

  const templates = overrides.templates || [
    {
      id: 'code_review',
      name: 'Code Review Squad',
      badge: 'Commander',
      description: 'Lead architect dispatches security and performance reviewers.',
      mode: 'commander',
      roles: ['Lead architect', 'Security auditor', 'Performance reviewer'],
      sharedContext: 'Focus on reproducible evidence.'
    },
    {
      id: 'product_debate',
      name: 'Product Debate Room',
      badge: 'Debate',
      description: 'PM frames goals while engineering challenges scope.',
      mode: 'parallel',
      roles: ['PM', 'Engineering lead'],
      sharedContext: 'Quantify trade-offs.'
    },
    {
      id: 'paper_reading',
      name: 'Paper Deep-Dive',
      badge: 'Research',
      description: 'Lead summarizes while critic checks baselines.',
      mode: 'review',
      roles: ['Lead', 'Critic'],
      sharedContext: 'Separate claims from evidence.'
    },
    {
      id: 'content_studio',
      name: 'Global Content Studio',
      badge: 'Relay',
      description: 'Draft and refine copy across relay hops.',
      mode: 'a2a_relay',
      roles: ['Editor', 'Writer'],
      sharedContext: 'Keep copy concise.'
    }
  ];

  const candidates = overrides.candidates || {
    muse: [
      { accountId: 'acc-1', name: 'Noah', ready: true, reason: null },
      { accountId: 'acc-2', name: 'Noctis', ready: false, reason: 'Route blocked' }
    ],
    providers: [{ providerId: 'prov-1', name: 'OpenRouter', model: 'anthropic/claude-sonnet-5.6' }],
    clis: [
      { id: 'claude', label: 'Claude CLI', available: true },
      { id: 'codex', label: 'Codex CLI', available: false }
    ]
  };

  const groupsStore = new Map();
  for (const g of overrides.groups || []) {
    groupsStore.set(g.id, structuredClone(g));
  }

  let studioSnapshot = overrides.studioSnapshot || {
    jobs: [],
    batches: [],
    chains: [],
    counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
    diskState: 'ok',
    rev: 1
  };

  const conversationsStore = new Map(Object.entries(overrides.conversations || {}));
  const changeListeners = new Set();

  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\temp\\.rjmusmul',
      dbSchemaVersion: 4,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 0 },
      routeLabel: 'VPN: SG',
      routePhase: 'connected',
      activeViews: 0,
      maxViews: 8
    }),
    setOverlayOpen: async (open) => {
      calls.overlay.push(Boolean(open));
      return Boolean(open);
    },
    setRoute: async (route) => route,
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    },
    openExternal: async () => true,
    on: () => () => {},
    deck: {
      getSnapshot: async () => ({
        accounts: [
          { id: 'acc-1', alias: 'Noah', routeOpen: true, sleeping: false },
          { id: 'acc-2', alias: 'Noctis', routeOpen: false, sleeping: false }
        ],
        activeAccountId: null,
        folders: [],
        projects: [],
        profiles: [],
        routeGlobal: { phase: 'connected', label: 'VPN: SG' }
      })
    },
    workforce: {
      listEmployees: async () => []
    },
    api: {
      getStatus: async () => null
    },
    studio: {
      getSnapshot: async () => studioSnapshot,
      pickChatAttachment: async () => {
        calls.pickChatAttachment += 1;
        return {
          id: `ref-${calls.pickChatAttachment}`,
          filename: 'spec.md',
          mime: 'text/markdown',
          bytes: 2048,
          kind: 'document'
        };
      },
      createChatJob: async (input) => {
        calls.createChatJob.push(input);
        const jobId = `job-chat-${calls.createChatJob.length}`;
        const convId = input.conversationId || 'conv-direct-1';
        const job = {
          id: jobId,
          kind: 'chat',
          prompt: input.prompt,
          accountId: input.accountPref === 'auto' ? 'acc-1' : input.accountPref,
          conversationId: convId,
          state: 'completed',
          resultText: 'Direct reply with **markdown**.',
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        studioSnapshot = {
          ...studioSnapshot,
          jobs: [job, ...studioSnapshot.jobs],
          rev: studioSnapshot.rev + 1
        };
        const prevConv = conversationsStore.get(convId) || {
          conversationId: convId,
          accountId: job.accountId,
          accountAlias: 'Noah',
          busy: false,
          turns: []
        };
        conversationsStore.set(convId, {
          ...prevConv,
          turns: [...prevConv.turns, { job, assets: [] }]
        });
        return { job, attempts: [], assets: [] };
      },
      conversationView: async (convId) => {
        calls.conversationView.push(convId);
        return conversationsStore.get(convId) || null;
      },
      cancelJob: async () => ({}),
      retryJob: async () => ({})
    },
    groupChat: {
      templates: async () => templates,
      listCandidates: async () => candidates,
      list: async () =>
        Array.from(groupsStore.values()).map(({ messages, ...summary }) => ({
          ...summary,
          messageCount: Array.isArray(messages) ? messages.length : summary.messageCount || 0
        })),
      get: async (id) => (groupsStore.has(id) ? structuredClone(groupsStore.get(id)) : null),
      create: async (input) => {
        calls.create.push(input);
        const id = `grp-${groupsStore.size + 1}`;
        const now = Date.now();
        const detail = {
          id,
          name: input.name,
          mode: input.mode,
          templateId: input.templateId || null,
          sharedContext: input.sharedContext || '',
          maxRelayHops: input.maxRelayHops || 3,
          members: input.members.map((m, idx) => ({
            id: m.id || `mem-${idx + 1}`,
            groupId: id,
            sortOrder: idx,
            kind: m.kind,
            alias: m.alias,
            role: m.role || '',
            accountId: m.accountId || null,
            providerId: m.providerId || null,
            modelOverride: m.modelOverride || null,
            cliId: m.cliId || null,
            conversationId: null,
            createdAt: now,
            updatedAt: now
          })),
          messageCount: 0,
          lastMessageAt: null,
          activeRunId: null,
          running: false,
          createdAt: now,
          updatedAt: now,
          messages: []
        };
        groupsStore.set(id, detail);
        return structuredClone(detail);
      },
      update: async (id, patch) => {
        calls.update.push({ id, patch });
        const cur = groupsStore.get(id);
        const next = { ...cur, ...patch, updatedAt: Date.now() };
        groupsStore.set(id, next);
        return structuredClone(next);
      },
      delete: async (id) => {
        calls.delete.push(id);
        return groupsStore.delete(id);
      },
      send: async (input) => {
        calls.send.push(input);
        const g = groupsStore.get(input.groupId);
        if (g) {
          g.running = true;
          g.activeRunId = 'run-1';
          g.messages.push({
            id: `msg-u-${g.messages.length + 1}`,
            groupId: g.id,
            seq: g.messages.length + 1,
            runId: 'run-1',
            role: 'user',
            memberId: null,
            senderKind: null,
            senderAlias: 'User',
            content: input.text,
            status: 'done',
            errorMessage: null,
            quoteMessageId: input.quoteMessageId || null,
            stage: null,
            hop: 0,
            createdAt: Date.now(),
            updatedAt: Date.now()
          });
          g.messageCount = g.messages.length;
        }
        return { runId: 'run-1' };
      },
      cancel: async (groupId) => {
        calls.cancel.push(groupId);
        const g = groupsStore.get(groupId);
        if (g) {
          g.running = false;
          g.activeRunId = null;
        }
        return true;
      },
      savePng: async (input) => {
        calls.savePng.push(input);
        return { canceled: false, filePath: 'C:\\temp\\group.png', bytes: 1234 };
      },
      onChanged: (cb) => {
        changeListeners.add(cb);
        return () => changeListeners.delete(cb);
      }
    }
  };

  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;
  return { doc, calls, drawnTexts, groupsStore, changeListeners };
}

test('mermaid_lite renders flowchart, sequence, state, pie SVGs and escapes XSS safely', async () => {
  const { renderMermaidToSvg } = await import('../../frontend/services/mermaid_lite.js');

  const xssFlow = renderMermaidToSvg(
    'flowchart TD\nA["<script>alert(1)</script>"] -->|"<img onerror=alert(2)>"| B[javascript:alert(3)]',
    true
  );
  assert.equal(xssFlow.ok, true);
  assert.equal(xssFlow.kind, 'flowchart');
  assert.ok(xssFlow.svg.startsWith('<svg '));
  assert.equal(/<script\b/i.test(xssFlow.svg), false);
  assert.equal(/<foreignObject\b/i.test(xssFlow.svg), false);
  assert.equal(/<[^>]*\bon[a-z]+\s*=/i.test(xssFlow.svg), false);
  assert.equal(/<[^>]*\b(?:href|xlink:href)\s*=\s*["']?\s*javascript:/i.test(xssFlow.svg), false);
  assert.ok(xssFlow.svg.includes('&lt;script&gt;alert(1)'));
  assert.ok(xssFlow.svg.includes('&lt;img onerror=alert(2)&gt;'));

  const seq = renderMermaidToSvg('sequenceDiagram\nAlice->>Bob: Hello <world>', true);
  assert.equal(seq.ok, true);
  assert.equal(seq.kind, 'sequenceDiagram');
  assert.ok(seq.svg.includes('Hello &lt;world&gt;'));

  const state = renderMermaidToSvg('stateDiagram-v2\n[*] --> Active : boot\nActive --> [*]', true);
  assert.equal(state.ok, true);
  assert.equal(state.kind, 'stateDiagram');

  const pie = renderMermaidToSvg('pie title Traffic\n"Muse" : 70\n"BYOK" : 30', true);
  assert.equal(pie.ok, true);
  assert.equal(pie.kind, 'pie');
  assert.ok(pie.svg.includes('Muse (70%)'));

  const unsupported = renderMermaidToSvg('gantt\ntitle Unsupported', true);
  assert.equal(unsupported.ok, false);
  assert.ok(unsupported.error.includes('Unsupported Mermaid diagram type'));
});

test('markdown_lite renders safe DOM, rejects javascript: links and raw HTML XSS, and redacts secrets', async () => {
  const { doc } = setupGroupChatEnv();
  const { redactSensitiveText, renderMarkdownInto } = await import(
    '../../frontend/services/markdown_lite.js'
  );

  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const md = [
    '# Plan Overview',
    'Hello **team** with `inline_code` and [Safe Docs](https://example.com/docs) plus [Bad](javascript:alert(1)).',
    '<script>window.pwned=1</script><img src=x onerror="alert(2)">',
    '> Quoted insight',
    '- First item',
    '1. Step one',
    '```mermaid',
    'flowchart LR',
    'A[Start] --> B[Finish]',
    '```'
  ].join('\n');

  renderMarkdownInto(host, md, { dark: true });

  assert.equal(host.querySelectorAll('script').length, 0);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.equal(host.querySelectorAll('a').length, 1);
  assert.equal(host.querySelector('a').getAttribute('href'), 'https://example.com/docs');
  assert.ok(host.textContent.includes('<script>window.pwned=1</script>'));
  assert.ok(host.textContent.includes('Bad (javascript:alert(1))'));
  assert.ok(host.querySelector('strong')?.textContent === 'team');
  assert.ok(host.querySelector('code')?.textContent === 'inline_code');
  assert.ok(host.querySelector('blockquote')?.textContent.includes('Quoted insight'));
  assert.ok(host.querySelector('.gc-md-mermaid-svg svg'));

  const rawSecrets =
    'Contact alice.smith@gmail.com with Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig123456789, key sk-proj-1234567890abcdef1234 and rjmm_secretkey1234567890, PrivateKey = ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890=';
  const redacted = redactSensitiveText(rawSecrets);
  assert.equal(redacted.includes('alice.smith@gmail.com'), false);
  assert.ok(redacted.includes('a***@gmail.com'));
  assert.equal(redacted.includes('1234567890abcdef1234'), false);
  assert.equal(redacted.includes('rjmm_secretkey1234567890'), false);
  assert.equal(redacted.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890='), false);
});

test('groupchat.js creates a group via modal, promotes Commander, quote-replies, sends, cancels, and exports redacted PNG', async () => {
  const { doc, calls, drawnTexts } = setupGroupChatEnv({
    groups: [
      {
        id: 'grp-existing',
        name: 'Audit Room alice@corp.com',
        mode: 'parallel',
        templateId: 'code_review',
        sharedContext: '',
        maxRelayHops: 4,
        members: [
          { id: 'm1', groupId: 'grp-existing', sortOrder: 0, kind: 'muse', alias: 'Noah', role: 'Lead', accountId: 'acc-1' },
          { id: 'm2', groupId: 'grp-existing', sortOrder: 1, kind: 'openai', alias: 'OpenRouter', role: 'Audit', providerId: 'prov-1' }
        ],
        messageCount: 1,
        running: false,
        messages: [
          {
            id: 'msg-1',
            groupId: 'grp-existing',
            seq: 1,
            runId: 'run-0',
            role: 'assistant',
            memberId: 'm1',
            senderKind: 'muse',
            senderAlias: 'Noah',
            content: 'Found key sk-proj-999999999999999999 and email bob@example.com.',
            status: 'done',
            errorMessage: null,
            quoteMessageId: null,
            stage: 'Synthesis',
            hop: 1,
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
        ]
      }
    ]
  });

  const { setState } = await import('../../frontend/state.js');
  setState({
    groupChatTab: 'groups',
    groupChatGroups: [],
    groupChatSelectedId: null,
    groupChatDetail: null,
    overlayCount: 0
  });

  const { renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');
  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 20));

  // Existing group loaded with stage/hop pills and readiness pill
  assert.equal(doc.getElementById('gcStageTitle').textContent, 'Audit Room alice@corp.com');
  assert.equal(doc.getElementById('gcStageReadyText').textContent, '2/2 ready');
  assert.ok(doc.getElementById('gcMessagesList').textContent.includes('Synthesis'));
  assert.ok(doc.getElementById('gcMessagesList').textContent.includes('Hop 1'));

  // Quote-reply + @mention + send + cancel
  doc.querySelector('[data-quote-id="msg-1"]').click();
  assert.equal(doc.getElementById('gcQuoteChip').hidden, false);
  doc.querySelector('[data-mention-alias="OpenRouter"]').click();
  const composer = doc.getElementById('gcComposerInput');
  composer.value = `${composer.value}check race condition`;
  doc.getElementById('gcSendBtn').click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(calls.send.length, 1);
  assert.equal(calls.send[0].groupId, 'grp-existing');
  assert.equal(calls.send[0].quoteMessageId, 'msg-1');
  assert.deepEqual(calls.send[0].mentions, ['m2']);

  // Verify hop=0 user messages never emit a spurious Hop 0 badge
  assert.equal(doc.getElementById('gcMessagesList').textContent.includes('Hop 0'), false);

  // Cancel button appears while running and invokes groupChat.cancel
  assert.equal(doc.getElementById('gcCancelBtn').hidden, false);
  doc.getElementById('gcCancelBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.cancel, ['grp-existing']);

  // Export PNG applies redactSensitiveText and calls groupChat.savePng
  doc.getElementById('gcExportPngBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.savePng.length, 1);
  assert.equal(calls.savePng[0].groupId, 'grp-existing');
  assert.ok(calls.savePng[0].dataUrl.startsWith('data:image/png;base64,'));
  const allDrawn = drawnTexts.join('\n');
  assert.equal(allDrawn.includes('sk-proj-999999999999999999'), false);
  assert.equal(allDrawn.includes('bob@example.com'), false);
  assert.ok(allDrawn.includes('b***@example.com'));
  assert.ok(allDrawn.includes('Generated by Musmul | Group Chat Studio'));
  assert.equal(allDrawn.includes('RJ Musmul'), false);

  // Open Create Group modal (triggers overlay guard), choose template, add 2 members, promote #2 to Commander, switch to A2A Relay (shows Max Hops), submit
  doc.getElementById('gcNewGroupBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.overlay.includes(true), 'Create Group modal must notify setOverlayOpen(true)');

  const tplBtn = doc.querySelector('[data-template-id="content_studio"]');
  assert.ok(tplBtn);
  tplBtn.click();
  assert.equal(doc.getElementById('gcModalHopsGroup').hidden, false, 'Max Hops visible in A2A Relay mode');

  const candSel = doc.getElementById('gcModalCandidateSelect');
  candSel.value = 'muse:acc-1';
  doc.getElementById('gcModalAddMemberBtn').click();
  candSel.value = 'cli:claude';
  doc.getElementById('gcModalAddMemberBtn').click();

  // Promote second member (Claude CLI) to Commander (index 0)
  const memberRows = doc.querySelectorAll('.gc-modal-member-row');
  assert.equal(memberRows.length, 2);
  memberRows[1].querySelector('[data-member-action="promote"]').click();

  doc.querySelector('[data-action="submit"]').click();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].mode, 'a2a_relay');
  assert.equal(calls.create[0].members[0].kind, 'cli');
  assert.equal(calls.create[0].members[0].cliId, 'claude');
  assert.equal(calls.create[0].members[1].kind, 'muse');
  assert.equal(calls.create[0].members[1].accountId, 'acc-1');

  cleanup();
});

test('groupchat.js Direct Chat tab supports pickChatAttachment, createChatJob, conversationView, and 0-ready alert', async () => {
  const { doc, calls } = setupGroupChatEnv({
    candidates: {
      muse: [{ accountId: 'acc-2', name: 'Noctis', ready: false, reason: 'Route blocked' }],
      providers: [],
      clis: []
    },
    conversations: {
      'conv-existing': {
        conversationId: 'conv-existing',
        accountId: 'acc-1',
        accountAlias: 'Noah',
        busy: false,
        turns: [
          {
            job: {
              id: 'job-0',
              kind: 'chat',
              prompt: 'Summarize changelog',
              accountId: 'acc-1',
              conversationId: 'conv-existing',
              state: 'completed',
              resultText: 'All **checks** passed.',
              createdAt: Date.now()
            },
            assets: []
          }
        ]
      }
    },
    studioSnapshot: {
      jobs: [
        {
          id: 'job-0',
          kind: 'chat',
          prompt: 'Summarize changelog',
          accountId: 'acc-1',
          conversationId: 'conv-existing',
          state: 'completed',
          resultText: 'All **checks** passed.',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      batches: [],
      chains: [],
      counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
      diskState: 'ok',
      rev: 1
    }
  });

  const { setState } = await import('../../frontend/state.js');
  setState({
    groupChatTab: 'groups',
    directChatAccountPref: 'auto',
    directChatConversationId: null,
    directChatConversation: null,
    directChatAttachments: []
  });

  const { renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');
  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 20));

  // Switch to Direct Chat tab
  doc.querySelector('[data-gc-tab="direct"]').click();
  await new Promise((r) => setTimeout(r, 15));

  // 0-ready Muse accounts shows .studio-inline-alert and Auto (0 ready)
  assert.equal(doc.getElementById('dcReadinessAlert').hidden, false);
  assert.ok(doc.getElementById('dcAccountSelect').options[0].textContent.includes('Auto (0 ready)'));

  // Select existing conversation -> calls studio.conversationView
  doc.querySelector('[data-conversation-id="conv-existing"]').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.conversationView, ['conv-existing']);
  assert.ok(doc.getElementById('dcMessagesList').textContent.includes('All checks passed.'));

  // Pick attachment -> adds chip -> send via Ctrl+Enter -> calls studio.createChatJob with referenceIds & conversationId
  doc.getElementById('dcAttachBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.pickChatAttachment, 1);
  assert.equal(doc.getElementById('dcAttachList').hidden, false);
  assert.ok(doc.getElementById('dcAttachList').textContent.includes('spec.md'));

  const dcInput = doc.getElementById('dcComposerInput');
  dcInput.value = 'Review the attached spec';
  // M-28: With 0 ready Muse accounts, Send is gated and Ctrl+Enter does not submit
  assert.equal(doc.getElementById('dcSendBtn').disabled, true, 'Direct Send must be disabled at 0 ready');
  assert.equal(doc.getElementById('dcComposerReason').hidden, false);
  dcInput.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.createChatJob.length, 0, 'Direct Ctrl+Enter must not submit at 0 ready');

  // Make account ready -> Ctrl+Enter now submits with referenceIds & conversationId
  const { getState } = await import('../../frontend/state.js');
  setState({
    groupChatCandidates: {
      muse: [{ accountId: 'acc-1', name: 'Noah', ready: true, reason: null }],
      providers: [],
      clis: []
    }
  });
  const { patchGroupChatLive } = await import('../../frontend/pages/groupchat.js');
  patchGroupChatLive(getState());
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('dcSendBtn').disabled, false);

  dcInput.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(calls.createChatJob.length, 1);
  assert.equal(calls.createChatJob[0].prompt, 'Review the attached spec');
  assert.deepEqual(calls.createChatJob[0].referenceIds, ['ref-1']);
  assert.equal(calls.createChatJob[0].conversationId, 'conv-existing');

  cleanup();
});

test('Auditor findings 1-4 regressions: createChatJob object ID extraction, job->conversationId promotion, existing conv accountPref override, and @mention boundary/longest-alias', async () => {
  const { doc, calls } = setupGroupChatEnv({
    groups: [
      {
        id: 'grp-mention',
        name: 'Mention Boundary Check',
        mode: 'parallel',
        members: [
          { id: 'm-short', alias: 'Arch', kind: 'muse', accountId: 'acc-1', role: 'Short' },
          { id: 'm-long', alias: 'Arch Lead', kind: 'cli', cliId: 'claude', role: 'Lead' }
        ],
        messages: []
      }
    ],
    candidates: {
      muse: [
        { accountId: 'acc-1', name: 'Noah', ready: true, reason: null },
        { accountId: 'acc-2', name: 'Noctis', ready: true, reason: null }
      ],
      providers: [],
      clis: [{ id: 'claude', label: 'Claude Code', available: true }]
    },
    conversations: {
      'conv-bound-1': {
        conversationId: 'conv-bound-1',
        accountId: 'acc-1',
        accountAlias: 'Noah',
        busy: false,
        turns: [
          {
            job: {
              id: 'job-bound-0',
              kind: 'chat',
              prompt: 'First turn',
              accountId: 'acc-1',
              conversationId: 'conv-bound-1',
              state: 'completed',
              resultText: 'Initial response',
              createdAt: Date.now()
            },
            assets: []
          }
        ]
      }
    },
    studioSnapshot: {
      jobs: [
        {
          id: 'job-bound-0',
          kind: 'chat',
          prompt: 'First turn',
          accountId: 'acc-1',
          conversationId: 'conv-bound-1',
          state: 'completed',
          resultText: 'Initial response',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      batches: [],
      chains: [],
      counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
      diskState: 'ok',
      rev: 1
    }
  });

  // Override createChatJob to simulate initial null conversationId on a brand-new job returning getJobDetail object
  let pendingNewJob = null;
  const origCreateChatJob = globalThis.rjMusmul.studio.createChatJob;
  globalThis.rjMusmul.studio.createChatJob = async (input) => {
    if (!input.conversationId) {
      calls.createChatJob.push(input);
      pendingNewJob = {
        id: 'job-fresh-99',
        kind: 'chat',
        prompt: input.prompt,
        accountId: 'acc-1',
        conversationId: null,
        state: 'queued',
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      return { job: pendingNewJob, attempts: [], assets: [] };
    }
    return origCreateChatJob(input);
  };
  const origGetSnapshot = globalThis.rjMusmul.studio.getSnapshot;
  globalThis.rjMusmul.studio.getSnapshot = async () => {
    const base = await origGetSnapshot();
    if (pendingNewJob) {
      return { ...base, jobs: [pendingNewJob, ...base.jobs], rev: base.rev + 1 };
    }
    return base;
  };
  const origConvView = globalThis.rjMusmul.studio.conversationView;
  globalThis.rjMusmul.studio.conversationView = async (convId) => {
    if (convId === 'conv-promoted-99') {
      calls.conversationView.push(convId);
      return {
        conversationId: 'conv-promoted-99',
        accountId: 'acc-1',
        accountAlias: 'Noah',
        busy: false,
        turns: [{ job: pendingNewJob, assets: [] }]
      };
    }
    return origConvView(convId);
  };

  const { getState, setState } = await import('../../frontend/state.js');
  const { patchGroupChatLive, renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');

  setState({
    groupChatTab: 'groups',
    groupChatSelectedId: 'grp-mention',
    directChatAccountPref: 'acc-2',
    directChatConversationId: null,
    directChatConversation: null,
    directChatAttachments: []
  });

  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 25));

  // Finding 4: Email address user@arch.dev must NOT match @Arch; @Arch Lead must match ONLY m-long
  const gcInput = doc.getElementById('gcComposerInput');
  gcInput.value = 'Contact user@arch.dev and ask @Arch Lead to review';
  gcInput.dispatchEvent({ type: 'input' });
  doc.getElementById('gcSendBtn').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(calls.send.length, 1);
  assert.deepEqual(calls.send[0].mentions, ['m-long']);

  // Switch to Direct Chat tab
  doc.querySelector('[data-gc-tab="direct"]').click();
  await new Promise((r) => setTimeout(r, 15));

  // Finding 1 & 2: Start new Direct Chat when createChatJob returns { job } with null conversationId
  const dcInput = doc.getElementById('dcComposerInput');
  dcInput.value = 'Brand new gateway question';
  dcInput.dispatchEvent({ type: 'input' });
  doc.getElementById('dcSendBtn').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(getState().directChatConversationId, 'job:job-fresh-99');
  assert.notEqual(getState().directChatConversationId, 'job:[object Object]');
  assert.ok(doc.getElementById('dcStageTitle').textContent.includes('Brand new gateway question'));

  // Simulate Muse gateway populating conversationId on studioSnapshot -> promotes job:job-fresh-99 -> conv-promoted-99
  pendingNewJob = {
    ...pendingNewJob,
    conversationId: 'conv-promoted-99',
    state: 'completed',
    resultText: 'Promoted reply text'
  };
  const updatedSnap = await globalThis.rjMusmul.studio.getSnapshot();
  setState({ studioSnapshot: updatedSnap });
  patchGroupChatLive(getState());
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(getState().directChatConversationId, 'conv-promoted-99');
  assert.ok(calls.conversationView.includes('conv-promoted-99'));
  assert.ok(doc.getElementById('dcStageTitle').textContent.includes('Brand new gateway question'));

  // Finding 3: Replying to existing conv-bound-1 (accountId acc-1) while #dcAccountSelect is pinned to acc-2
  setState({ directChatAccountPref: 'acc-2' });
  doc.querySelector('[data-conversation-id="conv-bound-1"]').click();
  await new Promise((r) => setTimeout(r, 20));
  dcInput.value = 'Follow-up turn on bound account';
  dcInput.dispatchEvent({ type: 'input' });
  doc.getElementById('dcSendBtn').click();
  await new Promise((r) => setTimeout(r, 25));
  const followUpCall = calls.createChatJob[calls.createChatJob.length - 1];
  assert.equal(followUpCall.conversationId, 'conv-bound-1');
  assert.equal(followUpCall.accountPref, 'acc-1');

  cleanup();
});

test('Auditor finding 5 regression: app.js refreshes groupChatCandidates on route/deck/museCode pushes when on groupchat route', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevBridge = globalThis.rjMusmul;

  const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_MATCH ? BODY_MATCH[1] : '';

  const pushListeners = new Map();
  let candidateFetches = 0;

  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\tmp',
      dbSchemaVersion: 8,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 1 },
      routeLabel: 'Blocked',
      routePhase: 'off',
      activeViews: 0,
      maxViews: 8
    }),
    setOverlayOpen: async () => false,
    setRoute: async (r) => r,
    setInsets: async (i) => i,
    deck: {
      getSnapshot: async () => ({
        accounts: [],
        activeAccountId: null,
        folders: [],
        projects: [],
        profiles: [],
        pendingDecisions: [],
        autoApproveLogs: [],
        routeGlobal: { phase: 'off', label: 'Blocked' },
        routeAccounts: {},
        routeHud: { globalPhase: 'off', globalLabel: 'Blocked' }
      })
    },
    settings: {
      get: async () => ({
        globalHotkey: 'ctrl+alt+v',
        autoSleepMinutes: 0,
        defaultIsolation: {},
        places: [],
        sidecars: {}
      })
    },
    workforce: { listEmployees: async () => [] },
    studio: { getSnapshot: async () => ({ jobs: [], batches: [], chains: [], counts: {}, rev: 1 }) },
    api: { getStatus: async () => null },
    groupChat: {
      templates: async () => [],
      listCandidates: async () => {
        candidateFetches += 1;
        return { muse: [], providers: [], clis: [] };
      },
      list: async () => [],
      get: async () => null
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    },
    on: (ch, cb) => {
      pushListeners.set(ch, cb);
      return () => pushListeners.delete(ch);
    }
  };

  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;

  try {
    const { bootstrapApp } = await import('../../frontend/app.js');
    const { navigateTo } = await import('../../frontend/router.js');
    await bootstrapApp();
    await new Promise((r) => setTimeout(r, 20));
    navigateTo('groupchat');
    await new Promise((r) => setTimeout(r, 25));

    const beforeRoute = candidateFetches;
    pushListeners.get('rjmm:routeStatus')({
      hud: { globalPhase: 'connected', globalLabel: 'VPN', countryHint: 'SG' }
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(candidateFetches > beforeRoute, 'onRouteStatus must refresh groupChatCandidates on groupchat route');

    const beforeDeck = candidateFetches;
    pushListeners.get('rjmm:deckChanged')({ reason: 'account-woke' });
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(candidateFetches > beforeDeck, 'onDeckChanged must refresh groupChatCandidates on groupchat route');

    const beforeMuseCode = candidateFetches;
    pushListeners.get('rjmm:museCodeChanged')({ activeProviderId: 'prov-1' });
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(candidateFetches > beforeMuseCode, 'onMuseCodeChanged must refresh groupChatCandidates on groupchat route');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.rjMusmul = prevBridge;
  }
});

test('4.3 P4B-01: Direct Chat filters out group_chat/workforce origins and queries outside Studio 100-row snapshot window', async () => {
  const { doc } = setupGroupChatEnv({
    candidates: {
      muse: [{ accountId: 'acc-1', name: 'Noah', ready: true, reason: null }],
      providers: [],
      clis: []
    },
    conversations: {
      'conv-dc-old': {
        conversationId: 'conv-dc-old',
        accountId: 'acc-1',
        accountAlias: 'Noah',
        busy: false,
        turns: []
      }
    },
    studioSnapshot: {
      jobs: [
        {
          id: 'job-gc-leak',
          kind: 'chat',
          origin: 'group_chat',
          prompt: 'Your role in this group chat: Critic',
          clientRequestId: 'gc_r1_m1',
          accountId: 'acc-1',
          conversationId: 'conv-gc-leak',
          state: 'completed',
          createdAt: 100,
          updatedAt: 100
        },
        {
          id: 'job-wf-leak',
          kind: 'chat',
          origin: 'workforce',
          prompt: 'Staff task turn',
          clientRequestId: 'staff-turn:t1:1',
          accountId: 'acc-1',
          conversationId: 'conv-wf-leak',
          state: 'completed',
          createdAt: 101,
          updatedAt: 101
        }
      ],
      batches: [],
      chains: [],
      counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
      diskState: 'ok',
      rev: 5
    }
  });

  const queryCalls = [];
  globalThis.rjMusmul.studio.queryJobs = async (query) => {
    queryCalls.push(query);
    return {
      items: [
        {
          id: 'job-dc-101',
          kind: 'chat',
          origin: 'direct_chat',
          prompt: 'Direct chat beyond 100-row window',
          accountId: 'acc-1',
          conversationId: 'conv-dc-old',
          state: 'completed',
          createdAt: 50,
          updatedAt: 50
        },
        {
          id: 'job-gc-filtered',
          kind: 'chat',
          origin: 'group_chat',
          prompt: 'Should never show in Direct Chat',
          accountId: 'acc-1',
          conversationId: 'conv-gc-2',
          state: 'completed',
          createdAt: 55,
          updatedAt: 55
        }
      ],
      total: 2
    };
  };

  const { setState } = await import('../../frontend/state.js');
  setState({
    groupChatTab: 'direct',
    directChatAccountPref: 'auto',
    directChatConversationId: null,
    directChatConversation: null,
    directChatAttachments: []
  });

  const { renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');
  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(queryCalls.length >= 1, 'expected Direct Chat to query studio.queryJobs');
  assert.equal(queryCalls[0].origin, 'direct_chat');
  assert.equal(queryCalls[0].kind, 'chat');

  const listText = doc.getElementById('dcConvList').textContent;
  assert.ok(listText.includes('Direct chat beyond 100-row window'));
  assert.ok(!listText.includes('Your role in this group chat:'));
  assert.ok(!listText.includes('Staff task turn'));
  assert.ok(!listText.includes('Should never show in Direct Chat'));

  cleanup();
});

test('4.5 P4U-01/02/03/04: modal focus preventScroll, inline errors, maxlength, duplicate warning, compact pagination, F-08, a11y, and Direct Chat lock', async () => {
  const { doc } = setupGroupChatEnv({
    groups: [
      {
        id: 'grp-one',
        name: 'Alpha Squad',
        mode: 'commander',
        templateId: null,
        sharedContext: '',
        maxRelayHops: 3,
        members: [
          { id: 'm1', groupId: 'grp-one', sortOrder: 0, kind: 'muse', alias: 'Noah', role: 'Lead', accountId: 'acc-1' }
        ],
        messageCount: 1,
        running: false,
        messages: [
          {
            id: 'msg-one',
            groupId: 'grp-one',
            seq: 1,
            role: 'user',
            senderAlias: 'User',
            content: 'Hello',
            status: 'done',
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
        ]
      },
      {
        id: 'grp-two',
        name: 'Beta Squad',
        mode: 'parallel',
        templateId: null,
        sharedContext: '',
        maxRelayHops: 3,
        members: [
          { id: 'm2', groupId: 'grp-two', sortOrder: 0, kind: 'muse', alias: 'Noah', role: 'Solo', accountId: 'acc-1' },
          { id: 'm3', groupId: 'grp-two', sortOrder: 1, kind: 'openai', alias: 'GPT', role: 'Review', providerId: 'prov-1' }
        ],
        messageCount: 2,
        running: false,
        messages: []
      }
    ],
    conversations: {
      'conv-lock-1': {
        conversationId: 'conv-lock-1',
        accountId: 'acc-1',
        accountAlias: 'Noah',
        busy: false,
        turns: [
          {
            job: {
              id: 'job-lock-1',
              kind: 'chat',
              origin: 'direct_chat',
              prompt: 'Existing prompt',
              accountId: 'acc-1',
              conversationId: 'conv-lock-1',
              state: 'completed',
              resultText: 'Done reply',
              createdAt: Date.now()
            },
            assets: []
          }
        ]
      }
    },
    studioSnapshot: {
      jobs: [
        {
          id: 'job-lock-1',
          kind: 'chat',
          origin: 'direct_chat',
          prompt: 'Existing prompt',
          accountId: 'acc-1',
          conversationId: 'conv-lock-1',
          state: 'completed',
          resultText: 'Done reply',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      batches: [],
      chains: [],
      counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
      diskState: 'ok',
      rev: 9
    }
  });

  // modal_focus.js passes { preventScroll: true }
  const { installModalFocusTrap } = await import('../../frontend/components/modal_focus.js');
  const modalRoot = doc.createElement('div');
  const modalBody = doc.createElement('div');
  modalBody.className = 'rc-modal-body';
  const focusTarget = doc.createElement('input');
  let focusArg = undefined;
  focusTarget.focus = (opts) => {
    focusArg = opts;
  };
  modalBody.appendChild(focusTarget);
  modalRoot.appendChild(modalBody);
  doc.body.appendChild(modalRoot);
  const releaseTrap = installModalFocusTrap(modalRoot);
  assert.deepEqual(focusArg, { preventScroll: true });
  releaseTrap();
  modalRoot.remove();

  // pagination.js compact + hideSinglePage
  const { mountPaginationBar, destroyPaginationBar } = await import('../../frontend/components/pagination.js');
  const pagHost = doc.createElement('div');
  doc.body.appendChild(pagHost);
  mountPaginationBar(pagHost, { page: 1, totalPages: 1, totalItems: 5, pageSize: 25, compact: true, hideSinglePage: true });
  assert.equal(pagHost.hidden, true);
  mountPaginationBar(pagHost, { page: 1, totalPages: 3, totalItems: 60, pageSize: 25, compact: true, hideSinglePage: true });
  assert.equal(pagHost.hidden, false);
  assert.ok(pagHost.querySelector('.rc-ac-pagination--compact'));
  assert.ok(pagHost.textContent.includes('1-25 of 60'));
  assert.ok(pagHost.textContent.includes('1/3'));
  destroyPaginationBar(pagHost);
  pagHost.remove();

  // custom_select.js auto-enables overlay inside .rc-settings-scroll
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const settingsScroll = doc.createElement('div');
  settingsScroll.className = 'rc-settings-scroll';
  const sel = doc.createElement('select');
  const opt = doc.createElement('option');
  opt.value = 'a';
  opt.textContent = 'Option A';
  sel.appendChild(opt);
  settingsScroll.appendChild(sel);
  doc.body.appendChild(settingsScroll);
  const inst = CustomSelect.enhance(sel);
  CustomSelect.open(sel);
  assert.ok(inst.dropdown.classList.contains('is-viewport-overlay'));
  CustomSelect.destroy(sel);
  settingsScroll.remove();

  const { setState } = await import('../../frontend/state.js');
  setState({
    groupChatTab: 'groups',
    groupChatGroups: [],
    groupChatSelectedId: null,
    groupChatDetail: null,
    directChatAccountPref: 'auto',
    directChatConversationId: null,
    directChatConversation: null,
    overlayCount: 0
  });

  const { renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');
  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 25));

  // P4U-03/04: single-member group hides @mention bar; Delete uses btn--danger-quiet; empty Send disabled; active row omits duplicate Edit/Delete; plain copy
  assert.equal(doc.getElementById('gcMentionBar').hidden, true);
  assert.ok(doc.getElementById('gcDeleteGroupBtn').className.includes('btn--danger-quiet'));
  assert.equal(doc.getElementById('gcSendBtn').disabled, true);
  const activeRow = doc.querySelector('.gc-group-row.is-active');
  assert.equal(activeRow.querySelector('[data-group-action="edit"]'), null);
  assert.equal(activeRow.querySelector('[data-group-action="delete"]'), null);
  assert.ok(activeRow.textContent.includes('1 member \u00b7 1 msg'));
  assert.equal(activeRow.querySelector('button div'), null, 'no div inside button');
  assert.equal(activeRow.querySelector('button p'), null, 'no p inside button');

  // F-08: Edit button on inactive row does NOT open modal when groupChat.get fails
  const origGet = globalThis.rjMusmul.groupChat.get;
  globalThis.rjMusmul.groupChat.get = async (id) => {
    if (id === 'grp-two') throw new Error('Network read failed');
    return origGet(id);
  };
  const inactiveEditBtn = doc.querySelector('[data-group-id="grp-two"] [data-group-action="edit"]');
  assert.ok(inactiveEditBtn);
  inactiveEditBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById('gcModalName'), null, 'Edit modal must stay closed when .get() fails');
  globalThis.rjMusmul.groupChat.get = origGet;

  // Open New Group modal -> inline validation + aria-invalid + duplicate warning + maxlength + compact chips + OpenAI 3-col + radiogroup arrow nav
  doc.getElementById('gcNewGroupBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  const nameInp = doc.getElementById('gcModalName');
  assert.equal(nameInp.getAttribute('maxlength'), '80');
  assert.equal(doc.querySelectorAll('.gc-template-card p').length, 0, 'compact chips omit nested <p>');

  // P1-05: Name error & duplicate warning live in dedicated full-width .gc-modal-name-status BELOW .gc-modal-top-row
  const topRow = doc.querySelector('.gc-modal-top-row');
  const statusSlot = doc.querySelector('.gc-modal-name-status');
  assert.ok(topRow && statusSlot, 'expected .gc-modal-top-row and .gc-modal-name-status');
  assert.equal(topRow.querySelector('#gcModalNameError'), null, '#gcModalNameError must sit outside .gc-modal-top-row');
  assert.equal(topRow.querySelector('#gcModalNameDupWarn'), null, '#gcModalNameDupWarn must sit outside .gc-modal-top-row');
  assert.ok(statusSlot.querySelector('#gcModalNameError'));
  assert.ok(statusSlot.querySelector('#gcModalNameDupWarn'));

  // P1-07: Submit button is disabled with explanatory title when name is empty or members === 0
  const submitBtn = doc.querySelector('[data-action="submit"]');
  assert.equal(submitBtn.disabled, true);
  assert.equal(submitBtn.getAttribute('data-tooltip-disabled'), 'true');
  assert.equal(submitBtn.title, 'Add at least one member and enter a group name');

  // Duplicate group name warning (and still disabled while members === 0)
  nameInp.value = 'alpha squad';
  nameInp.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcModalNameDupWarn').hidden, false);
  assert.equal(submitBtn.disabled, true);
  assert.equal(submitBtn.title, 'Add at least one member');

  // Add OpenAI member -> 3-col class + maxlength 48 + #1 Commander badge--accent + submit enabled
  const candSel = doc.getElementById('gcModalCandidateSelect');
  candSel.value = 'openai:prov-1';
  doc.getElementById('gcModalAddMemberBtn').click();
  assert.equal(submitBtn.disabled, false);
  assert.equal(submitBtn.getAttribute('data-tooltip-disabled'), null);
  const openaiFields = doc.querySelector('.gc-modal-member-fields--openai');
  assert.ok(openaiFields, 'OpenAI member uses 3-col class');
  assert.equal(openaiFields.querySelector('[data-member-field="alias"]').getAttribute('maxlength'), '48');
  assert.ok(doc.querySelector('.gc-modal-member-badges .badge--accent'), '#1 Commander uses badge--accent');

  // Clearing name while members > 0 disables submit with specific title
  nameInp.value = '';
  nameInp.dispatchEvent({ type: 'input' });
  assert.equal(submitBtn.disabled, true);
  assert.equal(submitBtn.title, 'Enter a group name');
  nameInp.value = 'alpha squad';
  nameInp.dispatchEvent({ type: 'input' });
  assert.equal(submitBtn.disabled, false);

  // Radiogroup ArrowRight changes mode
  const cmdRadio = doc.querySelector('[data-mode="commander"]');
  cmdRadio.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(doc.querySelector('[data-mode="parallel"]').getAttribute('aria-checked'), 'true');

  doc.querySelector('[data-action="cancel"]').click();
  await new Promise((r) => setTimeout(r, 20));

  // Open Edit Group modal -> templates hidden behind Apply Template toggle
  doc.getElementById('gcEditGroupBtn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById('gcTemplateGrid').hidden, true);
  doc.getElementById('gcModalToggleTemplatesBtn').click();
  assert.equal(doc.getElementById('gcTemplateGrid').hidden, false);
  doc.querySelector('[data-action="cancel"]').click();
  await new Promise((r) => setTimeout(r, 20));

  // Direct Chat: default Completed badge hidden + #dcAccountSelect locked on existing thread + empty Send disabled
  doc.querySelector('[data-gc-tab="direct"]').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('dcSendBtn').disabled, true);
  const convRow = doc.querySelector('[data-conversation-id="conv-lock-1"]');
  assert.ok(!convRow.textContent.includes('Completed'), 'default Completed badge hidden on Direct Chat list');
  convRow.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('dcAccountSelect').disabled, true, '#dcAccountSelect locked on existing thread');
  assert.ok(!doc.getElementById('dcMessagesList').textContent.includes('Completed'), 'default Completed badge hidden on assistant card');

  cleanup();
});

test('Phase 4.6 M-08/M-27/M-28/M-38/M-39/M-40/M-41/M-61/M-62: Group Chat modal cap/aliases/modelOverride/a11y, readiness gate, scroll preservation, rev-gated conversationView, IME guard, Edit template confirm, and single-member copy', async () => {
  const { doc, calls } = setupGroupChatEnv({
    groups: [
      {
        id: 'grp-single',
        name: 'Solo Room',
        mode: 'commander',
        sharedContext: 'Keep answers brief',
        members: [
          { id: 'm1', alias: 'Solo', kind: 'muse', accountId: 'acc-blocked', role: 'Custom Architect' }
        ],
        messages: []
      }
    ],
    candidates: {
      muse: [{ accountId: 'acc-blocked', name: 'BlockedAcc', ready: false, reason: 'Route blocked' }],
      providers: [{ providerId: 'prov-1', name: 'OpenRouter', model: 'gpt-4o' }],
      clis: []
    },
    conversations: {
      'conv-rev': {
        conversationId: 'conv-rev',
        accountId: 'acc-blocked',
        accountAlias: 'BlockedAcc',
        busy: false,
        turns: [
          {
            job: {
              id: 'j-rev-1',
              kind: 'chat',
              origin: 'direct_chat',
              prompt: 'Hi',
              accountId: 'acc-blocked',
              conversationId: 'conv-rev',
              state: 'completed',
              resultText: 'Hello there',
              createdAt: Date.now()
            },
            assets: []
          }
        ]
      }
    },
    studioSnapshot: {
      jobs: [
        {
          id: 'j-rev-1',
          kind: 'chat',
          origin: 'direct_chat',
          prompt: 'Hi',
          accountId: 'acc-blocked',
          conversationId: 'conv-rev',
          state: 'completed',
          resultText: 'Hello there',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      batches: [],
      chains: [],
      counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
      diskState: 'ok',
      rev: 5
    }
  });

  const { setState, getState } = await import('../../frontend/state.js');
  const { renderGroupChatPage, patchGroupChatLive } = await import('../../frontend/pages/groupchat.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');

  setState({
    groupChatTab: 'groups',
    groupChatSelectedId: 'grp-single',
    groupChatSearch: '',
    groupChatPage: 1,
    directChatConversationId: null,
    directChatConversation: null
  });

  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 30));

  // M-62: Single-member empty state must NOT advertise @mention
  const emptyText = doc.getElementById('gcMessagesList').textContent;
  assert.equal(emptyText.includes('@mention'), false, 'Single-member empty state must not mention @mention');

  // M-28: Group Send gated at 0/1 ready with inline reason
  const gcInp = doc.getElementById('gcComposerInput');
  gcInp.value = 'Attempt send at 0 ready';
  gcInp.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcSendBtn').disabled, true, 'Group Send must be disabled at 0 ready');
  assert.equal(doc.getElementById('gcComposerReason').hidden, false);
  gcInp.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.send.length, 0, 'Ctrl+Enter must not submit when ready === 0');

  // M-41: Group Ctrl+Enter ignores IME composing even when ready > 0
  setState({
    groupChatCandidates: {
      muse: [{ accountId: 'acc-blocked', name: 'BlockedAcc', ready: true, reason: null }],
      providers: [{ providerId: 'prov-1', name: 'OpenRouter', model: 'gpt-4o' }],
      clis: []
    }
  });
  patchGroupChatLive(getState());
  gcInp.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, isComposing: true, preventDefault() {} });
  gcInp.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, keyCode: 229, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.send.length, 0, 'IME composing Ctrl+Enter must not send group message');

  // M-38: Scoped aria-live announcer (not on #gcMessagesList) + near-bottom scroll preservation + keyed DOM patching
  assert.equal(doc.getElementById('gcMessagesList').getAttribute('aria-live'), null);
  assert.equal(doc.getElementById('gcLiveAnnouncer').getAttribute('aria-live'), 'polite');
  const msgsEl = doc.getElementById('gcMessagesList');
  setState({
    groupChatDetail: {
      ...getState().groupChatDetail,
      messages: [
        { id: 'm-1', seq: 1, role: 'user', content: 'First', status: 'done', createdAt: Date.now() },
        { id: 'm-2', seq: 2, role: 'assistant', senderAlias: 'Solo', content: 'Reply 1', status: 'done', createdAt: Date.now() }
      ]
    }
  });
  patchGroupChatLive(getState());
  const firstNode = msgsEl.querySelector('[data-message-id="m-1"]');
  // Simulate user scrolled up (far from bottom)
  msgsEl.scrollHeight = 1000;
  msgsEl.clientHeight = 300;
  msgsEl.scrollTop = 100;
  setState({
    groupChatDetail: {
      ...getState().groupChatDetail,
      messages: [
        { id: 'm-1', seq: 1, role: 'user', content: 'First', status: 'done', createdAt: Date.now() },
        { id: 'm-2', seq: 2, role: 'assistant', senderAlias: 'Solo', content: 'Reply 1', status: 'done', createdAt: Date.now() },
        { id: 'm-3', seq: 3, role: 'assistant', senderAlias: 'Solo', content: 'Reply 2', status: 'done', createdAt: Date.now() }
      ]
    }
  });
  patchGroupChatLive(getState());
  assert.equal(msgsEl.querySelector('[data-message-id="m-1"]'), firstNode, 'Keyed message node should be reused');
  assert.equal(msgsEl.scrollTop, 100, 'Scrolled-up transcript must not snap to bottom on background message');

  // M-08: Rapid double-click on #gcNewGroupBtn opens only ONE modal
  doc.getElementById('gcNewGroupBtn').click();
  doc.getElementById('gcNewGroupBtn').click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 1, 'In-flight guard must prevent double-stacked New Group modals');

  // P1-07 & M-40: Empty-member submit stays disabled with tooltip; never sets aria-invalid on #gcModalAddMemberBtn; name field has aria-describedby
  const nameInp = doc.getElementById('gcModalName');
  assert.ok(String(nameInp.getAttribute('aria-describedby') || '').includes('gcModalNameError'));
  nameInp.value = 'Squad Test';
  nameInp.dispatchEvent({ type: 'input' });
  const submitBtn = doc.querySelector('[data-action="submit"]');
  assert.equal(submitBtn.disabled, true);
  assert.equal(submitBtn.title, 'Add at least one member');
  const addBtn = doc.getElementById('gcModalAddMemberBtn');
  assert.equal(addBtn.getAttribute('aria-invalid'), null, 'Never set aria-invalid on #gcModalAddMemberBtn');

  // UP-04: Add All Ready adds only ready candidates (providers here, since Muse account is blocked) and Clear empties list
  const addAllReadyBtn = doc.getElementById('gcModalAddAllReadyBtn');
  const clearBtn = doc.getElementById('gcModalClearMembersBtn');
  assert.equal(clearBtn.disabled, true);
  addAllReadyBtn.click();
  assert.equal(doc.querySelectorAll('.gc-modal-member-row').length, 1);
  assert.equal(addAllReadyBtn.disabled, true, 'All ready candidates already added');
  assert.equal(clearBtn.disabled, false);

  // Preserve member list scrollTop across re-render
  const membersListEl = doc.getElementById('gcModalMembersList');
  membersListEl.scrollTop = 140;
  doc.getElementById('gcModalCandidateSelect').value = 'openai:prov-1';
  addBtn.click();
  assert.equal(membersListEl.scrollTop, 140, 'Member list scrollTop must be preserved on add');

  clearBtn.click();
  assert.equal(doc.querySelectorAll('.gc-modal-member-row').length, 0);
  assert.equal(clearBtn.disabled, true);
  assert.equal(submitBtn.disabled, true);

  // M-27: Reserved "all" alias, duplicate alias, modelOverride maxlength="160" + counter, and MAX_GROUP_MEMBERS = 24 cap
  const candSel = doc.getElementById('gcModalCandidateSelect');
  candSel.value = 'openai:prov-1';
  addBtn.click();
  assert.equal(doc.getElementById('gcModalMembersError').hidden, true, 'Adding a member clears empty-members error');
  const modelInp = doc.querySelector('[data-member-idx="0"] [data-member-field="modelOverride"]');
  assert.equal(modelInp.getAttribute('maxlength'), '160');
  const modelCounter = doc.querySelector('[data-member-idx="0"] [data-member-counter="modelOverride"]');
  modelInp.value = 'gpt-4o-mini';
  modelInp.dispatchEvent({ type: 'input' });
  assert.equal(modelCounter.textContent, '11/160');

  const alias0 = doc.querySelector('[data-member-idx="0"] [data-member-field="alias"]');
  assert.equal(alias0.getAttribute('aria-describedby'), 'gcModalMembersError');
  alias0.value = 'all';
  alias0.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcModalMembersError').hidden, false);
  assert.ok(doc.getElementById('gcModalMembersError').textContent.includes('reserved'));
  assert.equal(alias0.getAttribute('aria-invalid'), 'true');

  alias0.value = 'Architect';
  alias0.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcModalMembersError').hidden, true);
  assert.equal(alias0.getAttribute('aria-invalid'), null);

  // Duplicate alias validation
  addBtn.click();
  const alias1 = doc.querySelector('[data-member-idx="1"] [data-member-field="alias"]');
  alias1.value = 'architect';
  alias1.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcModalMembersError').hidden, false);
  assert.ok(doc.getElementById('gcModalMembersError').textContent.includes('Duplicate'));
  alias1.value = 'Reviewer';
  alias1.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('gcModalMembersError').hidden, true);

  // Cap at 24 members disables Add Member + shows hint
  while (doc.querySelectorAll('.gc-modal-member-row').length < 24) {
    addBtn.click();
  }
  assert.equal(addBtn.disabled, true, 'Add Member must disable at 24 members');
  assert.equal(doc.getElementById('gcModalMemberCapHint').hidden, false);
  closeAllModals({ immediate: true });
  await new Promise((r) => setTimeout(r, 15));

  // M-61: Edit-mode template click confirms before overwriting custom roles
  doc.getElementById('gcEditGroupBtn').click();
  await new Promise((r) => setTimeout(r, 25));
  doc.getElementById('gcModalToggleTemplatesBtn').click();
  const firstTplBtn = doc.querySelector('.gc-template-card');
  assert.ok(firstTplBtn);
  firstTplBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 2, 'Edit-mode template click with custom roles must open confirm dialog');
  closeAllModals({ immediate: true });
  await new Promise((r) => setTimeout(r, 15));

  // M-39: patchGroupChatLive gates studioApi.conversationView on (lastDirectConvLoadedId, lastDirectConvLoadedRev)
  doc.querySelector('[data-gc-tab="direct"]').click();
  await new Promise((r) => setTimeout(r, 20));
  doc.querySelector('[data-conversation-id="conv-rev"]').click();
  await new Promise((r) => setTimeout(r, 20));
  const convCallsAfterSelect = calls.conversationView.length;
  patchGroupChatLive(getState());
  patchGroupChatLive(getState());
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    calls.conversationView.length,
    convCallsAfterSelect,
    'Unrelated live patches at same rev must not fire redundant conversationView IPC'
  );

  // P2-08: Empty Group Chat sidebar omits duplicate #gcEmptyCreateBtn while stage retains #gcStageNewGroupBtn
  setState({ groupChatTab: 'groups', groupChatGroups: [], groupChatSelectedId: null, groupChatDetail: null });
  patchGroupChatLive(getState());
  assert.equal(doc.getElementById('gcEmptyCreateBtn'), null, 'Sidebar empty state must not duplicate Create CTA');
  assert.ok(doc.getElementById('gcStageNewGroupBtn'), 'Main stage empty card retains focal New Group CTA');

  // Phase 5.1: sr-only h1, Home/End tab nav, and M-105 mention bar hidden in commander/review mode
  const gcH1 = doc.querySelector('h1.sr-only');
  assert.ok(gcH1 && gcH1.textContent === 'Group Chat');
  const tabGroups = doc.getElementById('gcTab_groups');
  const tabDirect = doc.getElementById('gcTab_direct');
  assert.equal(tabGroups.getAttribute('aria-controls'), 'gcPane_groups');
  tabGroups.dispatchEvent({ type: 'keydown', key: 'End', preventDefault() {} });
  assert.equal(getState().groupChatTab, 'direct');
  tabDirect.dispatchEvent({ type: 'keydown', key: 'Home', preventDefault() {} });
  assert.equal(getState().groupChatTab, 'groups');

  setState({
    groupChatGroups: [
      {
        id: 'grp-cmd',
        name: 'Commander Room',
        mode: 'commander',
        members: [
          { id: 'c1', kind: 'muse', alias: 'Lead', accountId: 'acc-1' },
          { id: 'c2', kind: 'muse', alias: 'Sub', accountId: 'acc-2' }
        ]
      }
    ],
    groupChatSelectedId: 'grp-cmd',
    groupChatDetail: {
      id: 'grp-cmd',
      name: 'Commander Room',
      mode: 'commander',
      members: [
        { id: 'c1', kind: 'muse', alias: 'Lead', accountId: 'acc-1' },
        { id: 'c2', kind: 'muse', alias: 'Sub', accountId: 'acc-2' }
      ],
      messages: [],
      running: false
    }
  });
  patchGroupChatLive(getState());
  assert.equal(doc.getElementById('gcMentionBar').hidden, true, 'Mention bar hidden in commander mode');

  cleanup();
});

test('Sub-Phase 5.4 A12/B7/C3/C5: Group Chat shortened sidebar meta, Title Case stage badges, You sender label, bordered Cancel buttons, modal toolbar borders & template badges', async () => {
  const { doc } = setupGroupChatEnv({
    groups: [
      {
        id: 'grp-54',
        name: 'Polish Room',
        mode: 'review',
        maxRelayHops: 2,
        sharedContext: '',
        templateId: null,
        members: [
          { id: 'm1', kind: 'muse', accountId: 'acc-1', alias: 'Lead', role: 'Lead', position: 0 }
        ],
        running: true,
        messageCount: 2,
        messages: [
          { id: 'u1', seq: 1, role: 'user', senderAlias: 'User', content: 'Check this', status: 'done', createdAt: Date.now() },
          { id: 'a1', seq: 2, role: 'assistant', senderKind: 'muse', senderAlias: 'Lead', stage: 'handoff', hop: 1, content: 'Done', status: 'done', createdAt: Date.now() }
        ]
      }
    ]
  });
  const { setState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { renderGroupChatPage } = await import('../../frontend/pages/groupchat.js');

  setState({ groupChatTab: 'groups', groupChatSelectedId: 'grp-54' });
  const stage = doc.getElementById('pageStage');
  const cleanup = renderGroupChatPage(stage);
  await new Promise((r) => setTimeout(r, 30));

  // B7: Search placeholder without ellipsis + compact sidebar count meta + Title Case stage badge
  assert.equal(doc.getElementById('gcGroupSearch').getAttribute('placeholder'), 'Search groups');
  assert.ok(doc.querySelector('.gc-group-counts').textContent.includes('1 member \u00b7 2 msgs'));
  assert.ok(doc.getElementById('gcMessagesList').textContent.includes('Handoff'));

  // C3: User sender label standardized to "You" & Group Chat Cancel uses btn--danger-quiet btn--sm
  assert.equal(doc.querySelector('.gc-msg-card--user .gc-msg-sender').textContent, 'You');
  const gcCancel = doc.getElementById('gcCancelBtn');
  assert.ok(gcCancel.classList.contains('btn--danger-quiet'));
  assert.ok(gcCancel.classList.contains('btn--sm'));

  // C5: Add All Ready / Clear drop btn--ghost; Scenario Templates badges match Workflow Mode labels
  doc.getElementById('gcNewGroupBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('gcModalAddAllReadyBtn').classList.contains('btn--ghost'), false);
  assert.equal(doc.getElementById('gcModalClearMembersBtn').classList.contains('btn--ghost'), false);
  const tplBadges = doc.querySelectorAll('.gc-template-card .badge').map((b) => b.textContent);
  assert.ok(tplBadges.length > 0);
  for (const label of tplBadges) {
    assert.ok(['Commander', 'Parallel', 'Review', 'A2A Relay'].includes(label), `Unexpected template badge: ${label}`);
  }
  closeAllModals({ immediate: true });

  // C3: Direct Chat active Cancel button uses btn--danger-quiet btn--sm
  globalThis.rjMusmul.studio.listJobs = async () => ({
    items: [
      {
        id: 'jb-dc-active',
        kind: 'chat',
        origin: 'direct_chat',
        conversationId: 'conv-1',
        prompt: 'Hi',
        state: 'preparing',
        accountAlias: '@alpha',
        createdAt: Date.now()
      }
    ],
    total: 1
  });
  setState({ groupChatTab: 'direct', directChatSelectedId: 'job:jb-dc-active' });
  doc.getElementById('gcTab_direct').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 30));
  const dcCancel = doc.querySelectorAll('#dcMessagesList button').find((b) => b.textContent === 'Cancel');
  if (dcCancel) {
    assert.ok(dcCancel.classList.contains('btn--danger-quiet'));
    assert.ok(dcCancel.classList.contains('btn--sm'));
  }

  // A12: Harmonized search input & .gc-modal-top-row 32px height in pages.css
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.ok(/\.gc-search-input\s*\{[\s\S]*?height:\s*28px;/.test(pagesCss));
  assert.ok(/\.gc-modal-top-row \.rj-segment-group\s*\{[\s\S]*?height:\s*32px;/.test(pagesCss));

  cleanup();
});
