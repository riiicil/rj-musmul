#!/usr/bin/env node
// Standalone zero-dependency CLI for RJ Musmul REST API (/v1).
// Uses Node 22+ built-in fetch; English-only; zero native emoji; never uses ELECTRON_RUN_AS_NODE.

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_URL = 'http://127.0.0.1:47821';
const MAX_WAIT_S = 50;

const VALUE_FLAGS = new Set([
  '--url',
  '--token',
  '--kind',
  '--prompt',
  '--repeat',
  '--account',
  '--wait',
  '--request-id',
  '--conversation',
  '--status',
  '--limit',
  '--cursor',
  '--times',
  '--target-seconds',
  '--mode',
  '--directive',
  '--title',
  '--employee',
  '--timeout',
  '--before'
]);

const BOOLEAN_FLAGS = new Set(['--json', '--help', '-h', '--autonomous']);

const USAGE = `RJ Musmul CLI (REST /v1)

Usage:
  rjmusmul [global options] <command> [command options]

Global options:
  --url <base>        API base URL (default: RJMUSMUL_API_URL or ${DEFAULT_URL})
  --token <key>       Bearer API key (default: RJMUSMUL_API_KEY)
  --json              Always emit raw JSON output
  -h, --help          Show this help message

Commands:
  health
      Check API server health (GET /v1/health)

  status
      Show service status, capabilities, accounts, and limits (GET /v1/status)

  openapi
      Fetch the OpenAPI 3.1 document (GET /v1/openapi.json)

  generate --kind <image|video> --prompt <text> [--repeat <N>] [--account <name>] [--wait <N>] [--request-id <id>]
      Create image or video generation job(s) (POST /v1/jobs)

  chat --prompt <text> [--conversation <id>] [--account <name>] [--wait <N>] [--request-id <id>]
      Send a Muse chat prompt (POST /v1/jobs)

  job <id> [--wait <N>]
      Get job status and outputs (GET /v1/jobs/<id>)

  jobs [--status <status>] [--limit <N>] [--cursor <cursor>]
      List jobs (GET /v1/jobs)

  cancel <id>
      Cancel a job (POST /v1/jobs/<id>/cancel)

  extend <assetId> [--times <N> | --target-seconds <N>] [--mode <auto|directive>] [--directive <text>] [--wait <N>] [--request-id <id>]
      Start a video extend chain from an asset (POST /v1/assets/<id>/extend)

  employees
      List AI employees (GET /v1/employees)

  employee <ref>
      Get an AI employee by handle, id, or exact name (GET /v1/employees/<ref>)

  accounts
      List Muse accounts (requires staff scope) (GET /v1/accounts)

  task <employee> --prompt <text> [--title <title>] [--autonomous] [--wait <N>] [--request-id <id>]
      Assign a task to an AI employee (POST /v1/tasks)

  tasks [--employee <ref>] [--status <status>] [--limit <N>] [--before <code>]
      List employee tasks (GET /v1/tasks)

  task-wait <code> [--timeout <N>]
      Wait for a task to finish (GET /v1/tasks/<code>/wait)
`;

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export class CliApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'CliApiError';
    this.status = status;
    this.body = body;
  }
}

export function parseArgv(argv) {
  const flags = {};
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith('--') && token.includes('=')) {
      const eq = token.indexOf('=');
      const key = token.slice(0, eq);
      const val = token.slice(eq + 1);
      if (VALUE_FLAGS.has(key)) {
        flags[key] = val;
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        throw new CliUsageError(`Flag ${key} does not accept a value.`);
      }
      throw new CliUsageError(`Unknown flag: ${key}`);
    }

    if (BOOLEAN_FLAGS.has(token)) {
      flags[token] = true;
      continue;
    }

    if (VALUE_FLAGS.has(token)) {
      if (i + 1 >= argv.length) {
        throw new CliUsageError(`Missing value for ${token}.`);
      }
      flags[token] = argv[i + 1];
      i += 1;
      continue;
    }

    if (token.startsWith('-')) {
      throw new CliUsageError(`Unknown flag: ${token}`);
    }

    positionals.push(token);
  }

  return { flags, positionals };
}

function parseIntFlag(flags, name, opts = {}) {
  if (flags[name] === undefined) return undefined;
  const raw = String(flags[name]).trim();
  if (!/^\d+$/.test(raw)) {
    throw new CliUsageError(`${name} must be a non-negative integer.`);
  }
  const n = Number(raw);
  if (opts.min !== undefined && n < opts.min) {
    throw new CliUsageError(`${name} must be at least ${opts.min}.`);
  }
  if (opts.max !== undefined && n > opts.max) {
    throw new CliUsageError(`${name} must be at most ${opts.max}.`);
  }
  return n;
}

function requireFlag(flags, name) {
  const val = flags[name];
  if (typeof val !== 'string' || !val.trim()) {
    throw new CliUsageError(`Missing required option: ${name}`);
  }
  return val;
}

function requireArg(args, index, label) {
  const val = args[index];
  if (!val || !val.trim()) {
    throw new CliUsageError(`Missing required argument: <${label}>`);
  }
  return val.trim();
}

function normalizeBaseUrl(raw) {
  const base = String(raw || DEFAULT_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw new CliUsageError(`Invalid --url value: ${base}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CliUsageError(`--url must use http:// or https:// (got ${parsed.protocol}).`);
  }
  return base;
}

function buildQuery(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      qs.set(k, String(v));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

async function apiRequest(opts) {
  const { baseUrl, token, method, path: reqPath, query, body, idempotencyKey, fetchImpl = fetch } = opts;
  const url = `${baseUrl}${reqPath}${query ? buildQuery(query) : ''}`;
  const headers = {
    Accept: 'application/json'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetchImpl(url, { method, headers, body: payload });
  } catch (err) {
    const reason = err?.cause?.code || err?.message || String(err);
    throw new CliApiError(`Could not reach RJ Musmul API at ${url} (${reason}).`, 0, null);
  }

  const text = await res.text();
  let data = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const code = data && typeof data === 'object' ? data.code || data.error || '' : '';
    const detail =
      data && typeof data === 'object'
        ? data.detail || data.message || data.title || ''
        : typeof data === 'string'
          ? data.slice(0, 200)
          : '';
    const label = code ? `${res.status} ${code}` : `${res.status} ${res.statusText || 'Error'}`;
    const msg = detail ? `API error (${label}): ${detail}` : `API error (${label}).`;
    throw new CliApiError(msg, res.status, data);
  }

  return data;
}

const JOB_ACTIVE_STATUSES = new Set(['queued', 'running', 'held', 'preparing', 'submitting', 'submitted', 'generating', 'downloading', 'download_retry', 'retry_wait']);
const CHAIN_ACTIVE_STATUSES = new Set(['running', 'waiting']);
const TASK_ACTIVE_STATUSES = new Set(['queued', 'running', 'waiting', 'in_progress', 'open']);

function capWait(waitSec) {
  if (waitSec === undefined) return undefined;
  return Math.min(MAX_WAIT_S, waitSec);
}

async function pollJobUntilSettled(req, initialJob, started, waitSec, now) {
  let current = initialJob;
  const maxPolls = Math.max(10, Math.ceil(waitSec / MAX_WAIT_S) * 4);
  for (let polls = 0; polls < maxPolls && current?.id && JOB_ACTIVE_STATUSES.has(current.status); polls += 1) {
    const remaining = Math.ceil(waitSec - (now() - started) / 1000);
    if (remaining <= 0) break;
    const latest = await req('GET', `/v1/jobs/${encodeURIComponent(current.id)}`, {
      query: { wait: Math.min(MAX_WAIT_S, remaining) }
    });
    current = latest?.job ?? latest;
  }
  return current;
}

function formatReadable(command, data) {
  if (data === null || data === undefined) return '';
  if (typeof data !== 'object') return String(data);

  switch (command) {
    case 'health': {
      const status = data.ok ? 'ok' : 'error';
      const svc = data.service ? ` service=${data.service}` : '';
      const inst = data.instance_id || data.instance ? ` instance=${data.instance_id || data.instance}` : '';
      return `Health: ${status}${svc}${inst}`;
    }
    case 'status': {
      const lines = [];
      lines.push(`Service: ${data.service ?? 'rj-musmul'} ${data.version ?? ''}`.trim());
      if (data.accounts && typeof data.accounts === 'object') {
        const a = data.accounts;
        lines.push(
          `Accounts: total=${a.total ?? 0} ready=${a.ready ?? 0} busy=${a.busy ?? 0} waiting=${a.waiting ?? 0} needs_user=${a.needs_user ?? 0} paused=${a.paused ?? 0}`
        );
      }
      if (data.key && typeof data.key === 'object') {
        lines.push(
          `Key: ${data.key.name ?? '(unknown)'} scope=${data.key.scope ?? '?'} unfinished=${data.key.unfinished_jobs ?? 0}`
        );
      }
      if (data.capabilities && typeof data.capabilities === 'object') {
        const enabled = Object.entries(data.capabilities)
          .filter(([, v]) => Boolean(v))
          .map(([k]) => k);
        lines.push(`Capabilities: ${enabled.length ? enabled.join(', ') : '(none)'}`);
      }
      return lines.join('\n');
    }
    case 'jobs': {
      const list = Array.isArray(data.jobs) ? data.jobs : Array.isArray(data.items) ? data.items : null;
      if (!list) return JSON.stringify(data, null, 2);
      if (!list.length) return 'No jobs found.';
      const lines = list.map((j) => {
        const prompt = String(j.prompt ?? '').replace(/\s+/g, ' ').slice(0, 60);
        return `${j.id}  [${j.status ?? j.state ?? '?'}]  ${j.kind ?? '?'}  ${prompt}`;
      });
      if (data.next_cursor) lines.push(`Next cursor: ${data.next_cursor}`);
      return lines.join('\n');
    }
    case 'generate':
    case 'chat': {
      const list = Array.isArray(data.jobs) ? data.jobs : [data];
      return list
        .map((j) => {
          const base = `${j.id ?? '(unknown)'}  [${j.status ?? j.state ?? '?'}]  ${j.kind ?? command}`;
          if (j.result_text || j.result?.text) {
            return `${base}\n${j.result_text ?? j.result.text}`;
          }
          const outputs = Array.isArray(j.outputs) ? j.outputs : [];
          if (outputs.length) {
            const files = outputs.map((o) => `  - ${o.asset_id || o.id}: ${o.download_url || o.filename || o.mime || ''}`).join('\n');
            return `${base}\n${files}`;
          }
          return base;
        })
        .join('\n');
    }
    case 'job':
    case 'cancel': {
      const j = data.job ?? data;
      const lines = [`Job: ${j.id ?? '?'}  status=${j.status ?? j.state ?? '?'}  kind=${j.kind ?? '?'}`];
      if (j.error?.message || j.error_message) {
        lines.push(`Error: ${j.error?.message ?? j.error_message}`);
      }
      if (j.result_text || j.result?.text) {
        lines.push(`Result:\n${j.result_text ?? j.result.text}`);
      }
      const outputs = Array.isArray(j.outputs) ? j.outputs : [];
      for (const o of outputs) {
        lines.push(`Output: ${o.asset_id || o.id} (${o.mime || o.kind || 'file'}) ${o.download_url || ''}`.trim());
      }
      return lines.join('\n');
    }
    case 'extend': {
      const c = data.chain ?? data;
      return `Extend chain: ${c.id ?? '?'}  status=${c.status ?? '?'}  steps=${c.steps_done ?? c.stepsDone ?? 0}/${c.max_steps ?? c.maxSteps ?? '?'}`;
    }
    case 'employees': {
      const list = Array.isArray(data.employees) ? data.employees : Array.isArray(data) ? data : null;
      if (!list) return JSON.stringify(data, null, 2);
      if (!list.length) return 'No employees found.';
      return list
        .map((e) => `${e.handle ? `@${e.handle}` : e.id}  ${e.name ?? ''}  [${e.status ?? 'ready'}]`.trim())
        .join('\n');
    }
    case 'employee': {
      const e = data.employee ?? data;
      const lines = [`Employee: ${e.name ?? '?'} (${e.handle ? `@${e.handle}` : e.id ?? '?'})`];
      if (e.description) lines.push(`Description: ${e.description}`);
      if (e.account !== undefined) lines.push(`Account: ${e.account ?? '(unassigned)'}`);
      return lines.join('\n');
    }
    case 'accounts': {
      const list = Array.isArray(data.accounts) ? data.accounts : Array.isArray(data.items) ? data.items : null;
      if (!list) return JSON.stringify(data, null, 2);
      if (!list.length) return 'No accounts found.';
      return list
        .map((a) => `${a.alias ?? a.id}  [${a.group ?? a.state ?? '?'}]`)
        .join('\n');
    }
    case 'tasks': {
      const list = Array.isArray(data.tasks) ? data.tasks : Array.isArray(data) ? data : null;
      if (!list) return JSON.stringify(data, null, 2);
      if (!list.length) return 'No tasks found.';
      const lines = list.map((t) => {
        const emp = t.employee?.handle ? `@${t.employee.handle}` : t.employee?.name ?? t.employee_id ?? '?';
        return `${t.id ?? t.code ?? '?'}  [${t.status ?? t.state ?? '?'}]  ${emp}  ${t.title ?? ''}`.trim();
      });
      if (data.next_before) lines.push(`Next before: ${data.next_before}`);
      return lines.join('\n');
    }
    case 'task':
    case 'task-wait': {
      const t = data.task ?? data;
      const emp = t.employee?.handle ? `@${t.employee.handle}` : t.employee?.name ?? '?';
      const lines = [`Task: ${t.id ?? t.code ?? '?'}  status=${t.status ?? t.state ?? '?'}  employee=${emp}`];
      if (t.title) lines.push(`Title: ${t.title}`);
      if (data.timed_out) lines.push('Timed out: true');
      if (t.result?.text) lines.push(`Result:\n${t.result.text}`);
      if (t.error?.message) lines.push(`Error: ${t.error.message}`);
      return lines.join('\n');
    }
    default:
      return JSON.stringify(data, null, 2);
  }
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const fetchImpl = io.fetch ?? fetch;
  const now = io.now ?? Date.now;

  try {
    const { flags, positionals } = parseArgv(argv);
    if (flags['--help'] || flags['-h'] || positionals.length === 0) {
      stdout.write(USAGE);
      return 0;
    }

    const command = positionals[0];
    const args = positionals.slice(1);
    const baseUrl = normalizeBaseUrl(flags['--url'] ?? env.RJMUSMUL_API_URL ?? DEFAULT_URL);
    const token = String(flags['--token'] ?? env.RJMUSMUL_API_KEY ?? '').trim();
    const asJson = Boolean(flags['--json']);

    const req = (method, reqPath, opts = {}) =>
      apiRequest({
        baseUrl,
        token,
        method,
        path: reqPath,
        query: opts.query,
        body: opts.body,
        idempotencyKey: opts.idempotencyKey,
        fetchImpl
      });

    let result;

    switch (command) {
      case 'health':
        result = await req('GET', '/v1/health');
        break;

      case 'status':
        result = await req('GET', '/v1/status');
        break;

      case 'openapi':
        result = await req('GET', '/v1/openapi.json');
        break;

      case 'generate': {
        const kind = requireFlag(flags, '--kind');
        if (kind !== 'image' && kind !== 'video') {
          throw new CliUsageError('--kind must be "image" or "video".');
        }
        const prompt = requireFlag(flags, '--prompt');
        const repeat = parseIntFlag(flags, '--repeat', { min: 1 });
        const waitSec = parseIntFlag(flags, '--wait', { min: 0 });
        const body = { kind, prompt };
        if (repeat !== undefined) body.repeat = repeat;
        if (flags['--account']) body.account = flags['--account'];

        const started = now();
        result = await req('POST', '/v1/jobs', {
          query: waitSec !== undefined ? { wait: capWait(waitSec) } : undefined,
          body,
          idempotencyKey: flags['--request-id']
        });

        if (waitSec && waitSec > 0 && result && Array.isArray(result.jobs) && result.jobs.length > 0) {
          const updated = [];
          for (const j of result.jobs) {
            updated.push(await pollJobUntilSettled(req, j, started, waitSec, now));
          }
          result = { ...result, jobs: updated };
        }
        break;
      }

      case 'chat': {
        const prompt = requireFlag(flags, '--prompt');
        const waitSec = parseIntFlag(flags, '--wait', { min: 0 });
        const body = { kind: 'chat', prompt };
        if (flags['--conversation']) body.conversation_id = flags['--conversation'];
        if (flags['--account']) body.account = flags['--account'];

        const started = now();
        result = await req('POST', '/v1/jobs', {
          query: waitSec !== undefined ? { wait: capWait(waitSec) } : undefined,
          body,
          idempotencyKey: flags['--request-id']
        });

        if (waitSec && waitSec > 0 && result && Array.isArray(result.jobs) && result.jobs.length > 0) {
          const settled = await pollJobUntilSettled(req, result.jobs[0], started, waitSec, now);
          result = { ...result, jobs: [settled] };
        }
        break;
      }

      case 'job': {
        const id = requireArg(args, 0, 'id');
        const waitSec = parseIntFlag(flags, '--wait', { min: 0 });
        const started = now();
        result = await req('GET', `/v1/jobs/${encodeURIComponent(id)}`, {
          query: waitSec !== undefined ? { wait: capWait(waitSec) } : undefined
        });
        if (waitSec && waitSec > 0) {
          const initial = result?.job ?? result;
          const settled = await pollJobUntilSettled(req, initial, started, waitSec, now);
          result = result && typeof result === 'object' && 'job' in result ? { ...result, job: settled } : settled;
        }
        break;
      }

      case 'jobs': {
        const limit = parseIntFlag(flags, '--limit', { min: 1 });
        result = await req('GET', '/v1/jobs', {
          query: {
            status: flags['--status'],
            limit,
            cursor: flags['--cursor']
          }
        });
        break;
      }

      case 'cancel': {
        const id = requireArg(args, 0, 'id');
        result = await req('POST', `/v1/jobs/${encodeURIComponent(id)}/cancel`);
        break;
      }

      case 'extend': {
        const assetId = requireArg(args, 0, 'assetId');
        const times = parseIntFlag(flags, '--times', { min: 1 });
        const targetSeconds = parseIntFlag(flags, '--target-seconds', { min: 1 });
        if (times !== undefined && targetSeconds !== undefined) {
          throw new CliUsageError('Pass either --times or --target-seconds, not both.');
        }
        const mode = flags['--mode'];
        if (mode !== undefined && mode !== 'auto' && mode !== 'directive') {
          throw new CliUsageError('--mode must be "auto" or "directive".');
        }
        const waitSec = parseIntFlag(flags, '--wait', { min: 0 });
        const body = {};
        if (times !== undefined) body.times = times;
        if (targetSeconds !== undefined) body.target_seconds = targetSeconds;
        if (mode !== undefined) body.mode = mode;
        if (flags['--directive'] !== undefined) body.directive = flags['--directive'];

        const started = now();
        result = await req('POST', `/v1/assets/${encodeURIComponent(assetId)}/extend`, {
          query: waitSec !== undefined ? { wait: capWait(waitSec) } : undefined,
          body,
          idempotencyKey: flags['--request-id']
        });

        let chain = result?.chain;
        if (waitSec && waitSec > 0 && chain?.id) {
          const maxPolls = Math.max(10, Math.ceil(waitSec / MAX_WAIT_S) * 4);
          for (let polls = 0; polls < maxPolls && CHAIN_ACTIVE_STATUSES.has(chain.status); polls += 1) {
            const remaining = Math.ceil(waitSec - (now() - started) / 1000);
            if (remaining <= 0) break;
            const latest = await req('GET', `/v1/extend-chains/${encodeURIComponent(chain.id)}`, {
              query: { wait: Math.min(MAX_WAIT_S, remaining) }
            });
            chain = latest?.chain ?? latest;
          }
          result = { ...result, chain };
        }
        break;
      }

      case 'employees':
        result = await req('GET', '/v1/employees');
        break;

      case 'employee': {
        const ref = requireArg(args, 0, 'ref');
        result = await req('GET', `/v1/employees/${encodeURIComponent(ref)}`);
        break;
      }

      case 'accounts':
        result = await req('GET', '/v1/accounts');
        break;

      case 'task': {
        const employee = requireArg(args, 0, 'employee');
        const prompt = requireFlag(flags, '--prompt');
        const waitSec = parseIntFlag(flags, '--wait', { min: 0 });
        const body = { employee, prompt };
        if (flags['--title'] !== undefined) body.title = flags['--title'];
        if (flags['--autonomous']) body.autonomous = true;

        const started = now();
        result = await req('POST', '/v1/tasks', {
          query: waitSec !== undefined ? { wait: capWait(waitSec) } : undefined,
          body,
          idempotencyKey: flags['--request-id']
        });

        let task = result?.task;
        const code = task?.id ?? task?.code;
        if (waitSec && waitSec > 0 && code) {
          const maxPolls = Math.max(10, Math.ceil(waitSec / MAX_WAIT_S) * 4);
          for (
            let polls = 0;
            polls < maxPolls && TASK_ACTIVE_STATUSES.has(task?.status ?? task?.state);
            polls += 1
          ) {
            const remaining = Math.ceil(waitSec - (now() - started) / 1000);
            if (remaining <= 0) break;
            result = await req('GET', `/v1/tasks/${encodeURIComponent(code)}/wait`, {
              query: { timeout: Math.min(MAX_WAIT_S, remaining) }
            });
            task = result?.task ?? result;
          }
        }
        break;
      }

      case 'tasks': {
        const limit = parseIntFlag(flags, '--limit', { min: 1 });
        result = await req('GET', '/v1/tasks', {
          query: {
            employee: flags['--employee'],
            status: flags['--status'],
            limit,
            before: flags['--before']
          }
        });
        break;
      }

      case 'task-wait': {
        const code = requireArg(args, 0, 'code');
        const timeout = parseIntFlag(flags, '--timeout', { min: 0 });
        result = await req('GET', `/v1/tasks/${encodeURIComponent(code)}/wait`, {
          query: timeout !== undefined ? { timeout } : undefined
        });
        break;
      }

      default:
        throw new CliUsageError(`Unknown command: ${command}. Run with --help for usage.`);
    }

    if (asJson) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      const rendered = formatReadable(command, result);
      stdout.write(`${rendered}\n`);
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr.write(`${message}\n`);
    return 1;
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    const entry = pathToFileURL(path.resolve(process.argv[1])).href;
    return entry.toLowerCase() === import.meta.url.toLowerCase();
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
