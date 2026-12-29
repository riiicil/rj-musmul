// Stateless Streamable HTTP MCP endpoint for RJ Musmul (dual-era: 2026-07-28 + legacy 2025-11-25/06-18/03-26).
// Pure TypeScript / Node built-ins only — zero external runtime dependencies (no zod).
// English-only, zero native emoji, exactly 33 tools (9 core + 24 staff).

import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { REF_MAX_PER_JOB, sniffImageMime } from '../workforce/studioRules';
import { TASK_STATES } from '../workforce/taskService';
import type { ApiService, StaffApi } from './service';
import {
  API_IDEMPOTENCY_MAX,
  API_LIST_MAX,
  API_MCP_REF_MAX_BYTES,
  API_WAIT_MAX_S,
  EXPORT_LINK_TTL_S,
  MCP_FILE_TEXT_MAX_BYTES,
  TASK_WAIT_DEFAULT_S,
  TASK_WAIT_MAX_S,
  ApiError,
  scopeAllows,
  scopeRefusal,
  type ApiBucket,
  type ApiScope,
  type KeyCtx
} from './types';

// ------------------------------------------------------------------ protocol constants

export const MCP_MODERN_VERSIONS = ['2026-07-28'] as const;
export const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export const MCP_LATEST_LEGACY = '2025-11-25';
export const MCP_DEFAULT_LEGACY = '2025-03-26';
export const ALL_VERSIONS: string[] = [...MCP_MODERN_VERSIONS, ...MCP_LEGACY_VERSIONS];

export const MCP_CACHE_SHARED = { ttlMs: 3_600_000, cacheScope: 'public' } as const;
export const MCP_CACHE_PER_CALLER = { ttlMs: 300_000, cacheScope: 'private' } as const;

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_VERSION: -32022
} as const;

export const RESOURCE_NOT_FOUND = -32002;

export const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
export const META_CLIENT_CAPS = 'io.modelcontextprotocol/clientCapabilities';
export const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
export const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

export const GUIDE_RESOURCE = {
  uri: 'rjmusmul://guide',
  name: 'rjmusmul-guide',
  title: 'RJ Musmul Agent Guide',
  description: 'Operating guide for RJ Musmul MCP tools, scopes, quotas, media generation, chat, and AI employees.',
  mimeType: 'text/markdown'
} as const;

export const SERVER_INSTRUCTIONS = [
  'RJ Musmul is a local-first desktop workstation for creating images, short videos, chat answers, and AI employee tasks via Meta Muse.',
  'Call muse_status first to check enabled capabilities, account readiness, and quotas.',
  'Use muse_generate or muse_chat with a unique request_id, then call muse_get_job with wait_seconds until status is succeeded, failed, cancelled, or needs_review.',
  'Never resubmit a job that is running or needs_review.',
  'For video extension, call muse_extend_video with an owned asset_id or conversation_id, then poll with muse_get_extend.',
  'For persistent AI employees with isolated memory and skills, call employee_list, assign work with task_create using a unique request_id, and poll with task_wait.',
  'Every generation consumes the user account Muse quota; avoid blind retry loops. Full documentation: resource rjmusmul://guide.'
].join(' ');

const GUIDE_TEXT = `# RJ Musmul MCP Agent Guide

## Authentication and Scopes
- Credentials carry one of three strictly ordered scopes: \`read\` < \`generate\` < \`staff\`.
- \`tools/list\` exposes only the tools permitted by the caller's scope.
- \`read\`: inspect status, jobs, extend chains, employees, and tasks.
- \`generate\`: queue media/chat jobs, extend videos, cancel jobs, delete own outputs, and create/reply/cancel/rerun employee tasks.
- \`staff\`: manage employee profiles, files, snapshots, account swaps, exports, and account listings.

## Media and Chat Workflow
1. Call \`muse_status\` to check account readiness and capabilities.
2. Call \`muse_generate\` (image/video) or \`muse_chat\` (prompt + optional attachments) with a unique \`request_id\`.
3. Poll \`muse_get_job\` with \`wait_seconds\` (up to ${API_WAIT_MAX_S}s) until terminal status (\`succeeded\`, \`failed\`, \`cancelled\`, or \`needs_review\`).
4. For video extension, call \`muse_extend_video\` with \`asset_id\` or \`conversation_id\`, then poll \`muse_get_extend\`.

## AI Employee Workflow
1. Call \`employee_list\` to discover available employee handles and statuses.
2. Call \`task_create\` with \`employee\`, \`prompt\`, and a unique \`request_id\`.
3. Call \`task_wait\` (up to ${TASK_WAIT_MAX_S}s, default ${TASK_WAIT_DEFAULT_S}s) until \`done\`, \`failed\`, or \`cancelled\`.
4. Use \`task_reply\` for follow-up turns on completed tasks.
`;

// ------------------------------------------------------------------ version & JSON-RPC helpers

export const isModernVersion = (v: string | null | undefined): boolean =>
  Boolean(v) && (MCP_MODERN_VERSIONS as readonly string[]).includes(v as string);

export const isLegacyVersion = (v: string | null | undefined): boolean =>
  Boolean(v) && (MCP_LEGACY_VERSIONS as readonly string[]).includes(v as string);

export function looksModern(v: string | null | undefined): boolean {
  return Boolean(v) && /^\d{4}-\d{2}-\d{2}$/.test(v as string) && (v as string) > MCP_LEGACY_VERSIONS[0];
}

export function decodeHeaderValue(v: string | undefined): string | undefined {
  if (v === undefined) {
    return undefined;
  }
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  if (!m) {
    return v;
  }
  try {
    return Buffer.from(m[1], 'base64').toString('utf8');
  } catch {
    return v;
  }
}

export function supportsStructured(version: string): boolean {
  return version >= '2025-06-18';
}

export interface RpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export function rpcError(
  id: RpcRequest['id'],
  code: number,
  message: string,
  data?: unknown
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: data === undefined ? { code, message } : { code, message, data }
  };
}

export function rpcResult(id: RpcRequest['id'], result: unknown): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result
  };
}

export function isValidId(id: unknown): id is string | number {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

// ------------------------------------------------------------------ tool catalog (EXACTLY 33 tools)

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
  title?: string;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
  write: boolean;
  scope: ApiScope;
}

export function toolScope(t: Pick<ToolDef, 'write' | 'scope'>): ApiScope {
  return t.scope ?? (t.write ? 'generate' : 'read');
}

const RO: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};
const WR: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
};
const WR_IDEM: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};
const WR_OPEN_IDEM: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
};
const DANGER: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
};
const DANGER_IDEM: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false
};

const objSchema = (
  properties: Record<string, unknown>,
  required: string[] = []
): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false
});

const OUT_OBJ: Record<string, unknown> = { type: 'object' };
const JOB_OUT: Record<string, unknown> = {
  type: 'object',
  properties: {
    jobs: { type: 'array', items: { type: 'object' } },
    job: { type: 'object' },
    warnings: { type: 'array', items: { type: 'string' } }
  }
};

const EMP_PROP = {
  type: 'string',
  minLength: 1,
  maxLength: 200,
  description: 'Employee reference: handle, id (em_...), or exact name.'
};
const TASK_PROP = {
  type: 'string',
  minLength: 1,
  maxLength: 40,
  description: 'Task code (for example V-0012).'
};
const MODE_PROP = {
  type: 'string',
  enum: ['merge', 'clean'],
  description: 'Profile apply mode: merge keeps existing destination files; clean replaces them.'
};
const TASK_WAIT_PROP = {
  type: 'integer',
  minimum: 0,
  maximum: TASK_WAIT_MAX_S,
  description: `Optionally wait up to ${TASK_WAIT_MAX_S} seconds for the task to reach a terminal state.`
};

const CORE_TOOLS: ToolDef[] = [
  {
    name: 'muse_status',
    title: 'RJ Musmul status',
    description:
      'Read RJ Musmul status: enabled generation capabilities, Muse account readiness/busy/waiting counts, reported Muse quotas, direct gateway bridge state, and current key limits and unfinished jobs.',
    inputSchema: objSchema({}),
    outputSchema: OUT_OBJ,
    annotations: RO,
    write: false,
    scope: 'read'
  },
  {
    name: 'muse_generate',
    title: 'Generate image or video with Muse',
    description:
      'Queue an image or video generation job on RJ Musmul Meta Muse accounts. Returns job IDs immediately; call muse_get_job with wait_seconds to poll for outputs. Pass a unique request_id for idempotent retries.',
    inputSchema: objSchema(
      {
        kind: { type: 'string', enum: ['image', 'video'], description: 'Output media kind.' },
        prompt: { type: 'string', minLength: 1, maxLength: 4000, description: 'Prompt text.' },
        reference_asset_id: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Owned image or MP4 asset_id from a previous job.'
        },
        reference_id: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Uploaded reference_id from POST /v1/references.'
        },
        reference_image_base64: {
          type: 'string',
          minLength: 1,
          description: 'Inline PNG/JPEG/WEBP image bytes encoded as base64 (max 8 MiB).'
        },
        reference_ids: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 200 },
          minItems: 1,
          maxItems: REF_MAX_PER_JOB,
          description: `1-${REF_MAX_PER_JOB} uploaded reference IDs used together.`
        },
        repeat: {
          type: 'integer',
          minimum: 1,
          maximum: 4,
          default: 1,
          description: 'Number of jobs to queue with the same prompt.'
        },
        account: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Target Muse account alias/id or "auto".'
        },
        site: {
          type: 'string',
          enum: ['muse'],
          default: 'muse',
          description: 'Target provider site (must be "muse").'
        },
        request_id: {
          type: 'string',
          minLength: 1,
          maxLength: API_IDEMPOTENCY_MAX,
          description: 'Idempotency key to prevent duplicate job creation on retry.'
        },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: API_WAIT_MAX_S,
          default: 0,
          description: `Wait up to ${API_WAIT_MAX_S} seconds for the first job to settle.`
        }
      },
      ['kind', 'prompt']
    ),
    outputSchema: JOB_OUT,
    annotations: WR_OPEN_IDEM,
    write: true,
    scope: 'generate'
  },
  {
    name: 'muse_chat',
    title: 'Send a prompt to Muse chat',
    description:
      'Send a verbatim prompt to Meta Muse via RJ Musmul and return Muse text output, attached files with signed download links, and conversation_id for continuation. Pass request_id for idempotency.',
    inputSchema: objSchema(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 32000, description: 'Prompt sent verbatim to Muse.' },
        attachments: {
          type: 'array',
          maxItems: 10,
          items: {
            oneOf: [
              objSchema({ reference_id: { type: 'string', minLength: 1, maxLength: 200 } }, ['reference_id']),
              objSchema(
                {
                  filename: { type: 'string', minLength: 1, maxLength: 200 },
                  mime: { type: 'string', minLength: 1, maxLength: 120 },
                  data_base64: { type: 'string', minLength: 1 }
                },
                ['filename', 'data_base64']
              )
            ]
          },
          description: 'Optional reference IDs or inline base64 files (max 4 inline files, 8 MiB total).'
        },
        conversation_id: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Existing conversation_id to continue.'
        },
        account: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Target Muse account alias/id or "auto".'
        },
        request_id: {
          type: 'string',
          minLength: 1,
          maxLength: API_IDEMPOTENCY_MAX,
          description: 'Idempotency key.'
        },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: API_WAIT_MAX_S,
          default: 0,
          description: `Wait up to ${API_WAIT_MAX_S} seconds for completion.`
        }
      },
      ['prompt']
    ),
    outputSchema: JOB_OUT,
    annotations: WR_OPEN_IDEM,
    write: true,
    scope: 'generate'
  },
  {
    name: 'muse_get_job',
    title: 'Get a Muse job',
    description:
      'Fetch status, errors, text result, and output download links for a job owned by this credential. Supports optional wait_seconds long-polling.',
    inputSchema: objSchema(
      {
        job_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Job ID.' },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: API_WAIT_MAX_S,
          default: 0,
          description: `Wait up to ${API_WAIT_MAX_S} seconds for the job to settle.`
        }
      },
      ['job_id']
    ),
    outputSchema: JOB_OUT,
    annotations: RO,
    write: false,
    scope: 'read'
  },
  {
    name: 'muse_list_jobs',
    title: 'List Muse jobs',
    description: 'List jobs created by this credential in reverse chronological order with optional status filter and pagination cursor.',
    inputSchema: objSchema({
      status: {
        type: 'string',
        enum: ['queued', 'running', 'needs_review', 'succeeded', 'failed', 'cancelled'],
        description: 'Optional status filter.'
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: API_LIST_MAX,
        default: 20,
        description: 'Page size.'
      },
      cursor: { type: 'string', minLength: 1, maxLength: 200, description: 'Pagination cursor.' }
    }),
    outputSchema: {
      type: 'object',
      properties: {
        jobs: { type: 'array', items: { type: 'object' } },
        next_cursor: { type: ['string', 'null'] }
      }
    },
    annotations: RO,
    write: false,
    scope: 'read'
  },
  {
    name: 'muse_cancel_job',
    title: 'Cancel a Muse job',
    description: 'Cancel an unfinished job owned by this credential. Finished jobs cannot be cancelled.',
    inputSchema: objSchema(
      { job_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Job ID.' } },
      ['job_id']
    ),
    outputSchema: JOB_OUT,
    annotations: DANGER_IDEM,
    write: true,
    scope: 'generate'
  },
  {
    name: 'muse_extend_video',
    title: 'Extend a Muse video',
    description:
      'Start a multi-step video extension chain from an owned video asset_id or conversation_id. Pass either times or target_seconds, and a unique request_id.',
    inputSchema: objSchema({
      asset_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Owned video asset_id.' },
      conversation_id: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Owned Muse conversation_id whose latest video should be extended.'
      },
      mode: { type: 'string', enum: ['auto', 'directive'], default: 'auto' },
      directive: {
        type: 'string',
        minLength: 1,
        maxLength: 1000,
        description: 'Scene direction used when mode is "directive".'
      },
      times: { type: 'integer', minimum: 1, maximum: 6, description: 'Number of extension steps (1-6).' },
      target_seconds: {
        type: 'integer',
        minimum: 15,
        maximum: 60,
        multipleOf: 5,
        description: 'Target cumulative duration in seconds (15-60, step 5).'
      },
      request_id: {
        type: 'string',
        minLength: 1,
        maxLength: API_IDEMPOTENCY_MAX,
        description: 'Idempotency key.'
      },
      wait_seconds: {
        type: 'integer',
        minimum: 0,
        maximum: API_WAIT_MAX_S,
        default: 0,
        description: `Wait up to ${API_WAIT_MAX_S} seconds for the chain to settle.`
      }
    }),
    outputSchema: {
      type: 'object',
      properties: {
        chain: { type: 'object' },
        jobs: { type: 'array', items: { type: 'object' } }
      }
    },
    annotations: WR_OPEN_IDEM,
    write: true,
    scope: 'generate'
  },
  {
    name: 'muse_get_extend',
    title: 'Get a video extend chain',
    description: 'Inspect an owned video extend chain, its step durations, stop reason, and latest output download link.',
    inputSchema: objSchema(
      {
        chain_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Extend chain ID.' },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: API_WAIT_MAX_S,
          default: 0,
          description: `Wait up to ${API_WAIT_MAX_S} seconds for the chain to settle.`
        }
      },
      ['chain_id']
    ),
    outputSchema: { type: 'object', properties: { chain: { type: 'object' } } },
    annotations: RO,
    write: false,
    scope: 'read'
  },
  {
    name: 'muse_delete_output',
    title: 'Delete an output file',
    description:
      'Move one output asset from a finished job owned by this credential to the system trash. Safe to call repeatedly.',
    inputSchema: objSchema(
      { asset_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Asset ID to trash.' } },
      ['asset_id']
    ),
    outputSchema: {
      type: 'object',
      properties: {
        asset_id: { type: 'string' },
        job_id: { type: 'string' },
        trashed: { type: 'boolean' },
        already_trashed: { type: 'boolean' }
      }
    },
    annotations: DANGER_IDEM,
    write: true,
    scope: 'generate'
  }
];

interface StaffToolMeta {
  def: ToolDef;
  bucket: ApiBucket;
}

const STAFF_TOOL_SPECS: StaffToolMeta[] = [
  {
    bucket: 'read',
    def: {
      name: 'employee_list',
      title: 'List AI employees',
      description:
        'List RJ Musmul AI employees with handle, name, description, status, and open/running task counts.',
      inputSchema: objSchema({}),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'read'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_get',
      title: 'Get an AI employee',
      description:
        'Get one AI employee by handle, id, or exact name. Includes assigned account, skills, and profile summary when caller holds staff scope.',
      inputSchema: objSchema({ employee: EMP_PROP }, ['employee']),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'read'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'task_create',
      title: 'Create an employee task',
      description:
        'Assign a task prompt to an AI employee. Runs on the employee assigned account with its persistent memory and skills. Pass request_id for idempotent retries.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          prompt: { type: 'string', minLength: 1, maxLength: 32000, description: 'Task instructions.' },
          title: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional short task title.' },
          autonomous: {
            type: 'boolean',
            default: false,
            description: 'Allow up to six automatic safe option follow-ups in this task.'
          },
          request_id: {
            type: 'string',
            minLength: 1,
            maxLength: API_IDEMPOTENCY_MAX,
            description: 'Idempotency key.'
          },
          wait_seconds: TASK_WAIT_PROP
        },
        ['employee', 'prompt']
      ),
      outputSchema: OUT_OBJ,
      annotations: WR_IDEM,
      write: true,
      scope: 'generate'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'task_reply',
      title: 'Reply to a completed task',
      description:
        'Send a follow-up message to a completed employee task, continuing the same conversation or carrying a summary after an account swap.',
      inputSchema: objSchema(
        {
          task: TASK_PROP,
          message: { type: 'string', minLength: 1, maxLength: 32000, description: 'Follow-up message.' },
          wait_seconds: TASK_WAIT_PROP
        },
        ['task', 'message']
      ),
      outputSchema: OUT_OBJ,
      annotations: WR,
      write: true,
      scope: 'generate'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'task_cancel',
      title: 'Cancel an employee task',
      description: 'Cancel a queued, waiting, or running employee task. Completed tasks cannot be cancelled.',
      inputSchema: objSchema({ task: TASK_PROP }, ['task']),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'generate'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'task_rerun',
      title: 'Rerun a failed or cancelled task',
      description:
        'Re-dispatch the last turn of a failed or cancelled employee task. Use only when sending the message again is safe.',
      inputSchema: objSchema({ task: TASK_PROP }, ['task']),
      outputSchema: OUT_OBJ,
      annotations: WR,
      write: true,
      scope: 'generate'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'task_get',
      title: 'Get an employee task',
      description:
        'Fetch an employee task with all turns, answers, file download links, and event log. Staff scope sees all tasks; lower scopes see only own tasks.',
      inputSchema: objSchema({ task: TASK_PROP }, ['task']),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'read'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'task_wait',
      title: 'Wait for an employee task',
      description: `Wait until an employee task reaches done, failed, or cancelled (1-${TASK_WAIT_MAX_S}s, default ${TASK_WAIT_DEFAULT_S}s).`,
      inputSchema: objSchema(
        {
          task: TASK_PROP,
          timeout_seconds: {
            type: 'integer',
            minimum: 1,
            maximum: TASK_WAIT_MAX_S,
            description: `Maximum seconds to wait (1-${TASK_WAIT_MAX_S}).`
          }
        },
        ['task']
      ),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'read'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'task_list',
      title: 'List employee tasks',
      description:
        'List employee tasks newest first, with optional employee, status, before cursor, and limit filters.',
      inputSchema: objSchema({
        employee: EMP_PROP,
        status: { type: 'string', enum: [...TASK_STATES], description: 'Filter by task state.' },
        before: TASK_PROP,
        limit: { type: 'integer', minimum: 1, maximum: API_LIST_MAX, description: 'Page size.' }
      }),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'read'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_create',
      title: 'Create an AI employee',
      description:
        'Create a new AI employee in RJ Musmul, optionally adopting an unassigned ready Muse account.',
      inputSchema: objSchema(
        {
          name: { type: 'string', minLength: 1, maxLength: 60, description: 'Employee display name.' },
          handle: { type: 'string', minLength: 1, maxLength: 60, description: 'Optional lowercase handle.' },
          description: { type: 'string', maxLength: 280, description: 'Optional description.' },
          avatar: { type: 'integer', description: 'Optional avatar index.' },
          swap_mode: MODE_PROP,
          auto_swap: { type: 'boolean', description: 'Automatically swap to an available account on failure.' },
          account: {
            type: 'string',
            minLength: 1,
            maxLength: 200,
            description: 'Optional unassigned ready account alias or ID to adopt.'
          }
        },
        ['name']
      ),
      outputSchema: OUT_OBJ,
      annotations: WR,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_update',
      title: 'Update an AI employee',
      description: 'Update an employee name, handle, description, avatar, default swap_mode, or auto_swap flag.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          name: { type: 'string', minLength: 1, maxLength: 60 },
          handle: { type: 'string', minLength: 1, maxLength: 60 },
          description: { type: 'string', maxLength: 280 },
          avatar: { type: 'integer' },
          swap_mode: MODE_PROP,
          auto_swap: { type: 'boolean' }
        },
        ['employee']
      ),
      outputSchema: OUT_OBJ,
      annotations: WR_IDEM,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_delete',
      title: 'Delete an AI employee',
      description:
        'Delete an AI employee and its local profile snapshots. Requires confirm_name matching the exact employee name.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          confirm_name: { type: 'string', minLength: 1, maxLength: 120, description: 'Exact employee name.' }
        },
        ['employee', 'confirm_name']
      ),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_sync',
      title: 'Sync an AI employee profile',
      description: 'Read current profile files from the employee assigned Muse account and save a local backup snapshot.',
      inputSchema: objSchema({ employee: EMP_PROP }, ['employee']),
      outputSchema: OUT_OBJ,
      annotations: WR_IDEM,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_files',
      title: 'List employee profile files',
      description: 'List local backed-up profile files for an AI employee with size, SHA-256, and profile group.',
      inputSchema: objSchema({ employee: EMP_PROP }, ['employee']),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_file_read',
      title: 'Read an employee profile file',
      description: `Read a profile file (UTF-8 text up to ${MCP_FILE_TEXT_MAX_BYTES / 1024} KiB or base64 for binary files).`,
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          path: { type: 'string', minLength: 1, maxLength: 500, description: 'Profile-relative file path.' }
        },
        ['employee', 'path']
      ),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  },
  {
    bucket: 'upload',
    def: {
      name: 'employee_file_write',
      title: 'Write an employee profile file',
      description:
        'Create or replace an employee profile file using exactly one of text or base64. Takes a pre-change snapshot and verifies write-back when attached.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          path: { type: 'string', minLength: 1, maxLength: 500, description: 'Profile-relative file path.' },
          text: { type: 'string', description: 'UTF-8 file contents.' },
          base64: { type: 'string', description: 'Base64-encoded file bytes.' }
        },
        ['employee', 'path']
      ),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_snapshots',
      title: 'List employee snapshots',
      description: 'List stored profile snapshots for an AI employee in reverse chronological order.',
      inputSchema: objSchema({ employee: EMP_PROP }, ['employee']),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_restore',
      title: 'Restore an employee snapshot',
      description:
        'Restore an AI employee profile to a previously captured snapshot (and apply it to the assigned Muse account if attached).',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          snapshot_id: { type: 'string', minLength: 1, maxLength: 100, description: 'Snapshot ID.' }
        },
        ['employee', 'snapshot_id']
      ),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_set_account',
      title: 'Attach, swap, or detach employee account',
      description:
        'Assign or swap an AI employee to another ready unassigned Muse account (with backups and read-back verification), or pass account: null to detach.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          account: {
            type: ['string', 'null'],
            description: 'Target account alias/id, or null to detach.'
          },
          mode: MODE_PROP
        },
        ['employee', 'account']
      ),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_swaps',
      title: 'List employee account swaps',
      description: 'List account swap history for an AI employee in reverse chronological order.',
      inputSchema: objSchema({ employee: EMP_PROP }, ['employee']),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_swap_retry',
      title: 'Retry a failed account swap',
      description: 'Retry a previously failed employee account swap against the current destination state.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          swap_id: { type: 'string', minLength: 1, maxLength: 100, description: 'Swap record ID.' }
        },
        ['employee', 'swap_id']
      ),
      outputSchema: OUT_OBJ,
      annotations: WR,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'create',
    def: {
      name: 'employee_swap_undo',
      title: 'Undo a failed account swap',
      description:
        'Restore the destination account to its pre-swap backup snapshot after a partial account swap failure.',
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          swap_id: { type: 'string', minLength: 1, maxLength: 100, description: 'Swap record ID.' }
        },
        ['employee', 'swap_id']
      ),
      outputSchema: OUT_OBJ,
      annotations: DANGER,
      write: true,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'account_list',
      title: 'List Muse accounts',
      description: 'List configured RJ Musmul Muse accounts, their readiness state, employee assignment, and media rotation status.',
      inputSchema: objSchema({}),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  },
  {
    bucket: 'read',
    def: {
      name: 'employee_export',
      title: 'Export an AI employee ZIP',
      description: `Generate a signed download URL (valid ${EXPORT_LINK_TTL_S / 60} minutes) for an employee profile ZIP or a specific snapshot.`,
      inputSchema: objSchema(
        {
          employee: EMP_PROP,
          snapshot_id: { type: 'string', minLength: 1, maxLength: 100, description: 'Optional snapshot ID.' }
        },
        ['employee']
      ),
      outputSchema: OUT_OBJ,
      annotations: RO,
      write: false,
      scope: 'staff'
    }
  }
];

export const STAFF_TOOLS: ToolDef[] = STAFF_TOOL_SPECS.map((s) => s.def);
export const STAFF_TOOL_NAMES: ReadonlySet<string> = new Set(STAFF_TOOLS.map((t) => t.name));
const STAFF_TOOL_META = new Map<string, StaffToolMeta>(STAFF_TOOL_SPECS.map((s) => [s.def.name, s]));

const UPLOAD_TOOLS = new Set<string>(['employee_import', 'employee_file_write']);
const CREATE_TOOLS = new Set<string>([
  'muse_generate',
  'muse_extend_video',
  'muse_chat',
  'employee_create',
  'employee_swap',
  'employee_set_account',
  'employee_swap_retry',
  'employee_swap_undo',
  'employee_delete',
  'employee_sync',
  'employee_restore',
  'task_create',
  'task_reply',
  'task_rerun'
]);

/** Maps an MCP tool name to its REST-aligned rate-limit bucket (upload / create / read). */
export function toolBucket(name: string): ApiBucket {
  if (UPLOAD_TOOLS.has(name)) {
    return 'upload';
  }
  const staffMeta = STAFF_TOOL_META.get(name);
  if (staffMeta) {
    return staffMeta.bucket;
  }
  if (CREATE_TOOLS.has(name)) {
    return 'create';
  }
  return 'read';
}

// Exactly 33 tools: 9 core + 24 staff.
export const TOOLS: ToolDef[] = [...CORE_TOOLS, ...STAFF_TOOLS];
const TOOL_BY_NAME = new Map<string, ToolDef>(TOOLS.map((t) => [t.name, t]));

/** Returns only the tools permitted by `scope` (and omits staff tools when `staff === false`). */
export function toolsFor(version: string, scope: ApiScope, staff = true): Record<string, unknown>[] {
  const structured = supportsStructured(version);
  return TOOLS.filter((t) => scopeAllows(scope, toolScope(t)) && (staff || !STAFF_TOOL_NAMES.has(t.name))).map((t) => {
    const entry: Record<string, unknown> = {
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema
    };
    if (structured) {
      entry.title = t.title;
      entry.outputSchema = t.outputSchema;
      entry.annotations = { ...t.annotations, title: t.title };
    } else {
      const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } = t.annotations;
      entry.annotations = { readOnlyHint, destructiveHint, idempotentHint, openWorldHint };
    }
    return entry;
  });
}

// ------------------------------------------------------------------ zero-dep schema validation

function validateValue(
  value: unknown,
  schema: Record<string, unknown>,
  fieldPath: string
): void {
  if (Array.isArray(schema.oneOf)) {
    const branches = schema.oneOf as Record<string, unknown>[];
    let matched = false;
    for (const branch of branches) {
      try {
        validateValue(value, branch, fieldPath);
        matched = true;
        break;
      } catch {
        // Try next branch.
      }
    }
    if (!matched) {
      throw new ApiError(400, 'invalid_request', `Field "${fieldPath}" does not match any allowed shape.`);
    }
    return;
  }

  const schemaType = schema.type;
  const allowedTypes = Array.isArray(schemaType)
    ? (schemaType as string[])
    : typeof schemaType === 'string'
      ? [schemaType]
      : [];

  if (value === null) {
    if (!allowedTypes.includes('null')) {
      throw new ApiError(400, 'invalid_request', `Field "${fieldPath}" must not be null.`);
    }
    return;
  }

  if (allowedTypes.length > 0) {
    const typeOk = allowedTypes.some((t) => {
      if (t === 'string') return typeof value === 'string';
      if (t === 'boolean') return typeof value === 'boolean';
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
      if (t === 'array') return Array.isArray(value);
      if (t === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
      return false;
    });
    if (!typeOk) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must be of type ${allowedTypes.join(' | ')}.`
      );
    }
  }

  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) {
    throw new ApiError(
      400,
      'invalid_request',
      `Field "${fieldPath}" must be one of: ${(schema.enum as unknown[]).join(', ')}.`
    );
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must be at least ${schema.minLength} character(s).`
      );
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must be at most ${schema.maxLength} character(s).`
      );
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new ApiError(400, 'invalid_request', `Field "${fieldPath}" must be >= ${schema.minimum}.`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new ApiError(400, 'invalid_request', `Field "${fieldPath}" must be <= ${schema.maximum}.`);
    }
    if (typeof schema.multipleOf === 'number' && value % schema.multipleOf !== 0) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must be a multiple of ${schema.multipleOf}.`
      );
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must have at least ${schema.minItems} item(s).`
      );
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      throw new ApiError(
        400,
        'invalid_request',
        `Field "${fieldPath}" must have at most ${schema.maxItems} item(s).`
      );
    }
    if (schema.items && typeof schema.items === 'object') {
      const itemSchema = schema.items as Record<string, unknown>;
      for (let i = 0; i < value.length; i += 1) {
        validateValue(value[i], itemSchema, `${fieldPath}[${i}]`);
      }
    }
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.hasOwn(props, key)) {
          throw new ApiError(400, 'invalid_request', `Unknown argument: "${key}".`);
        }
      }
    }

    for (const reqKey of required) {
      if (!Object.hasOwn(obj, reqKey) || obj[reqKey] === undefined) {
        throw new ApiError(400, 'invalid_request', `Missing required argument: "${reqKey}".`);
      }
    }

    for (const [key, val] of Object.entries(obj)) {
      if (val === undefined) {
        continue;
      }
      if (Object.hasOwn(props, key)) {
        validateValue(val, props[key], fieldPath ? `${fieldPath}.${key}` : key);
      }
    }
  }
}

function validateToolArgs(tool: ToolDef, rawArgs: unknown): Record<string, unknown> {
  if (rawArgs === undefined) {
    rawArgs = {};
  }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new ApiError(400, 'invalid_request', 'Tool arguments must be a JSON object.');
  }
  validateValue(rawArgs, tool.inputSchema, '');
  return rawArgs as Record<string, unknown>;
}

function decodeBase64Strict(raw: string, field: string): Buffer {
  const clean = raw.replace(/^data:[^;,]+;base64,/, '').replace(/\s+/g, '');
  if (!clean || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) {
    throw new ApiError(400, 'invalid_request', `${field} is not valid base64.`);
  }
  return Buffer.from(clean, 'base64');
}

function decodeUtf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) {
    return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ HTTP handler

export interface McpHttpRequest {
  method: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
  ctx: KeyCtx;
  base: string;
  signal: AbortSignal;
}

export interface McpHttpResponse {
  status: number;
  headers?: Record<string, string>;
  json?: unknown;
  logCode?: string;
}

const RPC_LOG_CODE: Record<number, string> = {
  [-32700]: 'parse_error',
  [-32600]: 'invalid_request',
  [-32601]: 'method_not_found',
  [-32602]: 'invalid_params',
  [-32603]: 'internal_error',
  [-32020]: 'header_mismatch',
  [-32022]: 'unsupported_protocol_version'
};

function rpcFail(
  status: number,
  id: unknown,
  code: number,
  message: string,
  data?: unknown,
  headers?: Record<string, string>
): McpHttpResponse {
  return {
    status,
    headers,
    json: rpcError(id as RpcRequest['id'], code, message, data),
    logCode: RPC_LOG_CODE[code] ?? `rpc_${code}`
  };
}

const firstHeader = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

function readGuideResource(params: Record<string, unknown> | undefined):
  | { result: Record<string, unknown> }
  | { error: string } {
  const uri = params?.uri;
  if (uri !== GUIDE_RESOURCE.uri) {
    return {
      error: `Unknown resource: ${typeof uri === 'string' ? uri.slice(0, 200) : String(uri)}`
    };
  }
  return {
    result: {
      contents: [
        {
          uri: GUIDE_RESOURCE.uri,
          mimeType: GUIDE_RESOURCE.mimeType,
          text: GUIDE_TEXT
        }
      ]
    }
  };
}

const MCP_INLINE_FILES_MAX = 4;
const MCP_INLINE_TOTAL_MAX = 8 * 1024 * 1024;

export interface McpHandlerDeps {
  service: ApiService;
  staff?: StaffApi | null;
  version: string;
  take: (ctx: KeyCtx, bucket: ApiBucket) => void;
}

export class McpHandler {
  constructor(private readonly d: McpHandlerDeps) {}

  private serverInfo(): { name: string; title: string; version: string } {
    return { name: 'rj-musmul', title: 'RJ Musmul', version: this.d.version };
  }

  async handle(req: McpHttpRequest): Promise<McpHttpResponse> {
    if (req.method !== 'POST') {
      return rpcFail(
        405,
        null,
        JSONRPC.INVALID_REQUEST,
        'Method not allowed: this stateless MCP server accepts POST only.',
        undefined,
        { Allow: 'POST' }
      );
    }

    const ct = (firstHeader(req.headers['content-type']) ?? '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      return rpcFail(415, null, JSONRPC.INVALID_REQUEST, 'Content-Type must be application/json.');
    }

    const accept = (firstHeader(req.headers.accept) ?? '').toLowerCase();
    if (accept && !accept.includes('application/json') && !accept.includes('*/*')) {
      return rpcFail(
        406,
        null,
        JSONRPC.INVALID_REQUEST,
        'Accept header must include application/json.'
      );
    }

    let msg: unknown;
    try {
      msg = JSON.parse(req.body.toString('utf8'));
    } catch {
      return rpcFail(400, null, JSONRPC.PARSE_ERROR, 'Parse error: invalid JSON body.');
    }

    const headerVersion = firstHeader(req.headers['mcp-protocol-version']);
    if (Array.isArray(msg)) {
      if (headerVersion !== undefined && headerVersion !== '2025-03-26') {
        return rpcFail(
          400,
          null,
          JSONRPC.INVALID_REQUEST,
          'JSON-RPC batch requests are only supported in protocol version 2025-03-26.'
        );
      }
      if (msg.length === 0 || msg.length > 32) {
        return rpcFail(400, null, JSONRPC.INVALID_REQUEST, 'Batch must contain between 1 and 32 messages.');
      }
      if (msg.some((x) => x && typeof x === 'object' && (x as RpcRequest).method === 'initialize')) {
        return rpcFail(400, null, JSONRPC.INVALID_REQUEST, 'initialize cannot be sent inside a batch.');
      }
      const replies: unknown[] = [];
      const codes: string[] = [];
      for (const item of msg) {
        const res = await this.handleMessage(req, item, headerVersion);
        if (res.json !== undefined) {
          replies.push(res.json);
        }
        if (res.logCode) {
          codes.push(res.logCode);
        }
      }
      return replies.length > 0
        ? { status: 200, json: replies, logCode: codes[0] }
        : { status: 202, logCode: codes[0] };
    }

    return this.handleMessage(req, msg, headerVersion);
  }

  private async handleMessage(
    req: McpHttpRequest,
    msg: unknown,
    headerVersion: string | undefined
  ): Promise<McpHttpResponse> {
    if (!msg || typeof msg !== 'object' || (msg as RpcRequest).jsonrpc !== '2.0') {
      return rpcFail(400, null, JSONRPC.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 message.');
    }
    const m = msg as RpcRequest;

    if (m.method === undefined) {
      const wellFormed = isValidId(m.id) && ('result' in m) !== ('error' in m);
      if (!wellFormed) {
        return rpcFail(
          400,
          null,
          JSONRPC.INVALID_REQUEST,
          'Invalid JSON-RPC message: requires method, or id with exactly one of result/error.'
        );
      }
      if (looksModern(headerVersion)) {
        return rpcFail(
          400,
          m.id,
          JSONRPC.INVALID_REQUEST,
          'Clients must not send JSON-RPC responses in this protocol version.'
        );
      }
      return { status: 202 };
    }

    if (typeof m.method !== 'string') {
      return rpcFail(400, null, JSONRPC.INVALID_REQUEST, 'Invalid method.');
    }
    if (m.id !== undefined && !isValidId(m.id)) {
      return rpcFail(400, null, JSONRPC.INVALID_REQUEST, 'Invalid JSON-RPC id.');
    }
    if (
      m.params !== undefined &&
      (typeof m.params !== 'object' || m.params === null || Array.isArray(m.params))
    ) {
      return rpcFail(400, m.id ?? null, JSONRPC.INVALID_PARAMS, 'params must be an object.');
    }

    const meta = (m.params?._meta ?? undefined) as Record<string, unknown> | undefined;
    const metaVersion =
      meta && typeof meta[META_VERSION] === 'string' ? (meta[META_VERSION] as string) : undefined;
    const modern = metaVersion !== undefined || looksModern(headerVersion);

    // JSON-RPC notification (no id).
    if (m.id === undefined) {
      if (modern) {
        const bad = this.modernHeaderError(req, m, headerVersion, metaVersion);
        if (bad) {
          return rpcFail(400, null, bad.code, bad.message, bad.data);
        }
      }
      return { status: 202 };
    }

    // Charge rate-limit bucket BEFORE tool lookup, scope checks, and argument validation
    // so invalid/unauthorized/unknown tools/call requests cannot bypass rate limiting.
    let bucket: ApiBucket = 'read';
    if (m.method === 'tools/call') {
      const rawName = (m.params as { name?: unknown } | undefined)?.name;
      if (typeof rawName === 'string' && rawName) {
        const staffMeta = STAFF_TOOL_META.get(rawName);
        const tool = staffMeta && !this.d.staff ? undefined : TOOL_BY_NAME.get(rawName);
        if (tool) {
          bucket = toolBucket(tool.name);
        }
      }
    }
    try {
      this.d.take(req.ctx, bucket);
    } catch (err) {
      if (err instanceof ApiError) {
        return rpcFail(
          err.status,
          m.id,
          JSONRPC.INTERNAL,
          err.detail,
          { code: err.code, retry_after: err.retryAfter ?? null },
          err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : undefined
        );
      }
      throw err;
    }

    return modern
      ? this.handleModern(req, m, headerVersion, metaVersion, meta)
      : this.handleLegacy(req, m, headerVersion);
  }

  private modernHeaderError(
    req: McpHttpRequest,
    m: RpcRequest,
    headerVersion: string | undefined,
    metaVersion: string | undefined
  ): { code: number; message: string; data?: unknown } | null {
    if (!headerVersion) {
      return { code: JSONRPC.HEADER_MISMATCH, message: 'Missing MCP-Protocol-Version header.' };
    }
    if (metaVersion === undefined) {
      return { code: JSONRPC.INVALID_PARAMS, message: `Missing params._meta["${META_VERSION}"].` };
    }
    if (headerVersion !== metaVersion) {
      return {
        code: JSONRPC.HEADER_MISMATCH,
        message: 'MCP-Protocol-Version header does not match params._meta protocolVersion.'
      };
    }
    if (!isModernVersion(metaVersion)) {
      return {
        code: JSONRPC.UNSUPPORTED_VERSION,
        message: `Unsupported protocol version: ${metaVersion}.`,
        data: { supported: ALL_VERSIONS, requested: metaVersion }
      };
    }
    const methodHeader = decodeHeaderValue(firstHeader(req.headers['mcp-method']));
    if (methodHeader !== m.method) {
      return {
        code: JSONRPC.HEADER_MISMATCH,
        message: 'Mcp-Method header does not match JSON-RPC method.'
      };
    }
    if (m.method === 'tools/call') {
      const nameHeader = decodeHeaderValue(firstHeader(req.headers['mcp-name']));
      const bodyName = (m.params as { name?: unknown } | undefined)?.name;
      if (nameHeader === undefined || nameHeader !== bodyName) {
        return {
          code: JSONRPC.HEADER_MISMATCH,
          message: 'Mcp-Name header does not match params.name.'
        };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- modern (2026-07-28)

  private async handleModern(
    req: McpHttpRequest,
    m: RpcRequest,
    headerVersion: string | undefined,
    metaVersion: string | undefined,
    meta: Record<string, unknown> | undefined
  ): Promise<McpHttpResponse> {
    const headerErr = this.modernHeaderError(req, m, headerVersion, metaVersion);
    if (headerErr) {
      return rpcFail(400, m.id, headerErr.code, headerErr.message, headerErr.data);
    }
    if (!meta || typeof meta[META_CLIENT_CAPS] !== 'object' || meta[META_CLIENT_CAPS] === null) {
      return rpcFail(
        400,
        m.id,
        JSONRPC.INVALID_PARAMS,
        `Missing params._meta["${META_CLIENT_CAPS}"].`
      );
    }

    const version = metaVersion as string;
    const complete = (result: Record<string, unknown>): McpHttpResponse => ({
      status: 200,
      json: rpcResult(m.id, { resultType: 'complete', ...result })
    });

    switch (m.method) {
      case 'server/discover':
        return complete({
          supportedVersions: ALL_VERSIONS,
          capabilities: { tools: {}, resources: {} },
          _meta: { [META_SERVER_INFO]: this.serverInfo() },
          instructions: SERVER_INSTRUCTIONS,
          ...MCP_CACHE_SHARED
        });
      case 'ping':
        return complete({});
      case 'tools/list':
        return complete({
          tools: toolsFor(version, req.ctx.scope, Boolean(this.d.staff)),
          ...MCP_CACHE_PER_CALLER
        });
      case 'resources/list':
        return complete({
          resources: [{ ...GUIDE_RESOURCE }],
          ...MCP_CACHE_SHARED
        });
      case 'resources/read': {
        const res = readGuideResource(m.params);
        if ('error' in res) {
          return rpcFail(400, m.id, RESOURCE_NOT_FOUND, res.error);
        }
        return complete({ ...res.result, ...MCP_CACHE_SHARED });
      }
      case 'tools/call': {
        const res = await this.callTool(req, m, version);
        if ('error' in res) {
          return rpcFail(res.status, m.id, res.error.code, res.error.message);
        }
        return { ...complete(res.result), logCode: res.logCode };
      }
      default:
        return rpcFail(404, m.id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${m.method}`);
    }
  }

  // ---------------------------------------------------------------- legacy (2025-11-25 / 06-18 / 03-26)

  private async handleLegacy(
    req: McpHttpRequest,
    m: RpcRequest,
    headerVersion: string | undefined
  ): Promise<McpHttpResponse> {
    const ok = (result: unknown): McpHttpResponse => ({
      status: 200,
      json: rpcResult(m.id, result)
    });

    if (m.method === 'initialize') {
      const requested = (m.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const version =
        typeof requested === 'string' && isLegacyVersion(requested)
          ? requested
          : MCP_LATEST_LEGACY;
      return ok({
        protocolVersion: version,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: supportsStructured(version)
          ? this.serverInfo()
          : { name: 'rj-musmul', version: this.d.version },
        instructions: SERVER_INSTRUCTIONS
      });
    }

    if (headerVersion !== undefined && !isLegacyVersion(headerVersion)) {
      return rpcFail(
        400,
        m.id,
        JSONRPC.INVALID_REQUEST,
        `Unsupported MCP-Protocol-Version: ${headerVersion}.`,
        { supported: ALL_VERSIONS }
      );
    }

    const version = headerVersion ?? MCP_DEFAULT_LEGACY;
    switch (m.method) {
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: toolsFor(version, req.ctx.scope, Boolean(this.d.staff)) });
      case 'resources/list':
        return ok({ resources: [{ ...GUIDE_RESOURCE }] });
      case 'resources/read': {
        const res = readGuideResource(m.params);
        if ('error' in res) {
          return rpcFail(200, m.id, RESOURCE_NOT_FOUND, res.error);
        }
        return ok(res.result);
      }
      case 'tools/call': {
        const res = await this.callTool(req, m, version);
        if ('error' in res) {
          return rpcFail(200, m.id, res.error.code, res.error.message);
        }
        return { ...ok(res.result), logCode: res.logCode };
      }
      default:
        return rpcFail(200, m.id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${m.method}`);
    }
  }

  // ---------------------------------------------------------------- tools/call dispatch

  private async callTool(
    req: McpHttpRequest,
    m: RpcRequest,
    version: string
  ): Promise<
    | { result: Record<string, unknown>; logCode?: string }
    | { status: number; error: { code: number; message: string } }
  > {
    const p = (m.params ?? {}) as { name?: unknown; arguments?: unknown };
    if (typeof p.name !== 'string' || !p.name) {
      return { status: 400, error: { code: JSONRPC.INVALID_PARAMS, message: 'params.name is required.' } };
    }

    const staffMeta = STAFF_TOOL_META.get(p.name);
    const tool = staffMeta && !this.d.staff ? undefined : TOOL_BY_NAME.get(p.name);
    if (!tool) {
      return { status: 200, error: { code: JSONRPC.INVALID_PARAMS, message: `Unknown tool: ${p.name}` } };
    }

    const structured = supportsStructured(version);
    try {
      // Check scope BEFORE argument validation so insufficient scope always returns refusal.
      const needed = toolScope(tool);
      if (!scopeAllows(req.ctx.scope, needed)) {
        throw new ApiError(403, 'insufficient_scope', scopeRefusal(needed));
      }

      const args = validateToolArgs(tool, p.arguments);

      const data = staffMeta
        ? await this.runStaffTool(this.d.staff as StaffApi, tool.name, args, req)
        : await this.runCoreTool(tool.name, args, req);

      const result: Record<string, unknown> = {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        isError: false
      };
      if (structured) {
        result.structuredContent = data;
      }
      return { result };
    } catch (err) {
      if (err instanceof ApiError) {
        const errorObj = {
          code: err.code,
          detail: err.detail,
          status: err.status,
          retry_after: err.retryAfter ?? null
        };
        const result: Record<string, unknown> = {
          content: [{ type: 'text', text: JSON.stringify({ error: errorObj }) }],
          isError: true
        };
        if (structured) {
          result.structuredContent = { error: errorObj };
        }
        return { result, logCode: err.code };
      }
      throw err;
    }
  }

  private async runCoreTool(
    name: string,
    args: Record<string, unknown>,
    req: McpHttpRequest
  ): Promise<Record<string, unknown>> {
    const svc = this.d.service;
    const ctx = req.ctx;

    switch (name) {
      case 'muse_status':
        return svc.status(ctx) as unknown as Record<string, unknown>;

      case 'muse_generate': {
        const refIds = (args.reference_ids as string[] | undefined) ?? [];
        if (
          refIds.length > 0 &&
          (args.reference_id || args.reference_asset_id || args.reference_image_base64)
        ) {
          throw new ApiError(
            400,
            'invalid_request',
            'reference_ids cannot be combined with reference_id, reference_asset_id, or reference_image_base64.'
          );
        }
        let referenceId = args.reference_id as string | undefined;
        if (typeof args.reference_image_base64 === 'string') {
          if (referenceId || args.reference_asset_id) {
            throw new ApiError(400, 'invalid_request', 'Specify only one reference source.');
          }
          const bytes = decodeBase64Strict(args.reference_image_base64, 'reference_image_base64');
          const mime = sniffImageMime(bytes);
          if (!mime || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
            throw new ApiError(
              415,
              'unsupported_media_type',
              'reference_image_base64 accepts PNG, JPEG, or WEBP only; upload MP4 via POST /v1/references.'
            );
          }
          if (bytes.length > API_MCP_REF_MAX_BYTES) {
            throw new ApiError(
              413,
              'upload_too_large',
              'Inline base64 reference image exceeds 8 MiB; upload larger files via POST /v1/references.'
            );
          }
          this.d.take(ctx, 'upload');
          const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
          const shaShort = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
          const uploaded = await svc.uploadReference(ctx, bytes, `ref-${shaShort}.${ext}`, mime);
          referenceId = uploaded.reference_id;
        }

        const body: Record<string, unknown> = {
          kind: args.kind,
          prompt: args.prompt
        };
        if (refIds.length > 1) {
          body.reference_ids = refIds;
        } else if (refIds.length === 1) {
          body.reference_id = refIds[0];
        }
        if (referenceId) body.reference_id = referenceId;
        if (args.reference_asset_id !== undefined) body.reference_asset_id = args.reference_asset_id;
        if (args.repeat !== undefined) body.repeat = args.repeat;
        if (args.account !== undefined) body.account = args.account;
        if (args.site !== undefined) body.site = args.site;

        return (await svc.createMediaJobs(
          ctx,
          body,
          (args.request_id as string | undefined) ?? null,
          args.wait_seconds as number | undefined,
          req.signal
        )) as unknown as Record<string, unknown>;
      }

      case 'muse_chat': {
        const attachments = (args.attachments as Record<string, unknown>[] | undefined) ?? [];
        const inline = attachments.filter((x) => typeof x.data_base64 === 'string') as {
          filename: string;
          mime?: string;
          data_base64: string;
        }[];
        if (inline.length > MCP_INLINE_FILES_MAX) {
          throw new ApiError(
            400,
            'invalid_request',
            `At most ${MCP_INLINE_FILES_MAX} inline attachments are allowed via MCP; upload additional files via POST /v1/references.`
          );
        }
        const decoded = inline.map((item) => ({
          filename: item.filename,
          mime: item.mime,
          bytes: decodeBase64Strict(item.data_base64, 'data_base64')
        }));
        const totalBytes = decoded.reduce((sum, item) => sum + item.bytes.length, 0);
        if (totalBytes > MCP_INLINE_TOTAL_MAX) {
          throw new ApiError(
            400,
            'invalid_request',
            'Total inline MCP attachments exceed 8 MiB; upload larger files via POST /v1/references.'
          );
        }

        const ids: string[] = [];
        let inlineIdx = 0;
        for (const item of attachments) {
          if (typeof item.reference_id === 'string') {
            ids.push(item.reference_id);
          } else {
            const dec = decoded[inlineIdx++];
            this.d.take(ctx, 'upload');
            const uploaded = await svc.uploadReference(ctx, dec.bytes, dec.filename, dec.mime);
            ids.push(uploaded.reference_id);
          }
        }

        const body: Record<string, unknown> = {
          kind: 'chat',
          prompt: args.prompt
        };
        if (ids.length > 0) body.attachments = ids;
        if (args.conversation_id !== undefined) body.conversation_id = args.conversation_id;
        if (args.account !== undefined) body.account = args.account;

        return (await svc.createChatJob(
          ctx,
          body,
          (args.request_id as string | undefined) ?? null,
          args.wait_seconds as number | undefined,
          req.signal
        )) as unknown as Record<string, unknown>;
      }

      case 'muse_get_job':
        return {
          job: await svc.getJob(
            ctx,
            args.job_id as string,
            args.wait_seconds as number | undefined,
            req.signal
          )
        };

      case 'muse_list_jobs':
        return svc.listJobs(ctx, {
          status: args.status as string | undefined,
          limit: args.limit as number | undefined,
          cursor: args.cursor as string | undefined
        }) as unknown as Record<string, unknown>;

      case 'muse_cancel_job':
        return { job: svc.cancelJob(ctx, args.job_id as string) };

      case 'muse_extend_video': {
        const hasAsset = typeof args.asset_id === 'string' && args.asset_id.length > 0;
        const hasConv = typeof args.conversation_id === 'string' && args.conversation_id.length > 0;
        if (hasAsset === hasConv) {
          throw new ApiError(
            400,
            'invalid_request',
            'Provide exactly one of asset_id or conversation_id.'
          );
        }
        if (args.times !== undefined && args.target_seconds !== undefined) {
          throw new ApiError(400, 'invalid_request', 'Provide either times or target_seconds, not both.');
        }
        const body: Record<string, unknown> = {};
        if (args.mode !== undefined) body.mode = args.mode;
        if (args.directive !== undefined) body.directive = args.directive;
        if (args.times !== undefined) body.times = args.times;
        if (args.target_seconds !== undefined) body.target_seconds = args.target_seconds;

        const reqId = (args.request_id as string | undefined) ?? null;
        const waitSec = args.wait_seconds as number | undefined;
        if (hasConv) {
          return (await svc.extendFromConversation(
            ctx,
            args.conversation_id as string,
            body,
            reqId,
            waitSec,
            req.signal
          )) as unknown as Record<string, unknown>;
        }
        return (await svc.extendFromAsset(
          ctx,
          args.asset_id as string,
          body,
          reqId,
          waitSec,
          req.signal
        )) as unknown as Record<string, unknown>;
      }

      case 'muse_get_extend':
        return {
          chain: await svc.getExtendChain(
            ctx,
            args.chain_id as string,
            args.wait_seconds as number | undefined,
            req.signal
          )
        };

      case 'muse_delete_output':
        return (await svc.trashOutput(ctx, args.asset_id as string)) as unknown as Record<
          string,
          unknown
        >;

      default:
        throw new ApiError(404, 'not_found', `Unknown tool: ${name}`);
    }
  }

  private async runStaffTool(
    staff: StaffApi,
    name: string,
    args: Record<string, unknown>,
    req: McpHttpRequest
  ): Promise<Record<string, unknown>> {
    const ctx = req.ctx;

    switch (name) {
      case 'employee_list':
        return staff.listEmployees(ctx) as unknown as Record<string, unknown>;

      case 'employee_get':
        return staff.getEmployee(ctx, args.employee as string) as unknown as Record<string, unknown>;

      case 'task_create': {
        const body: Record<string, unknown> = {
          employee: args.employee,
          prompt: args.prompt
        };
        if (args.title !== undefined) body.title = args.title;
        if (args.autonomous !== undefined) body.autonomous = args.autonomous;
        return (await staff.createTask(
          ctx,
          body,
          (args.request_id as string | undefined) ?? null,
          args.wait_seconds as number | undefined,
          req.signal
        )) as unknown as Record<string, unknown>;
      }

      case 'task_reply':
        return (await staff.replyTask(
          ctx,
          args.task as string,
          args.message as string,
          args.wait_seconds as number | undefined,
          req.signal
        )) as unknown as Record<string, unknown>;

      case 'task_cancel':
        return staff.cancelTask(ctx, args.task as string) as unknown as Record<string, unknown>;

      case 'task_rerun':
        return staff.rerunTask(ctx, args.task as string) as unknown as Record<string, unknown>;

      case 'task_get':
        return staff.getTask(ctx, args.task as string) as unknown as Record<string, unknown>;

      case 'task_wait':
        return (await staff.waitTask(
          ctx,
          args.task as string,
          (args.timeout_seconds as number | undefined) ?? TASK_WAIT_DEFAULT_S,
          req.signal
        )) as unknown as Record<string, unknown>;

      case 'task_list':
        return staff.listTasks(ctx, {
          employee: args.employee as string | undefined,
          status: args.status as string | undefined,
          before: args.before as string | undefined,
          limit: args.limit as number | undefined
        }) as unknown as Record<string, unknown>;

      case 'employee_create':
        return (await staff.createEmployee(ctx, args)) as unknown as Record<string, unknown>;

      case 'employee_update': {
        const { employee, ...rest } = args;
        return staff.updateEmployee(ctx, employee as string, rest) as unknown as Record<string, unknown>;
      }

      case 'employee_delete':
        return staff.deleteEmployee(
          ctx,
          args.employee as string,
          args.confirm_name as string
        ) as unknown as Record<string, unknown>;

      case 'employee_sync':
        return (await staff.syncEmployee(ctx, args.employee as string)) as unknown as Record<
          string,
          unknown
        >;

      case 'employee_files':
        return staff.listFiles(ctx, args.employee as string) as unknown as Record<string, unknown>;

      case 'employee_file_read': {
        const file = staff.readFile(ctx, args.employee as string, args.path as string);
        if (file.size > MCP_FILE_TEXT_MAX_BYTES) {
          throw new ApiError(
            413,
            'limit_exceeded',
            `File exceeds ${MCP_FILE_TEXT_MAX_BYTES / 1024} KiB; download it via GET /v1/employees/{ref}/files/{path}.`
          );
        }
        const text = decodeUtf8Text(file.bytes);
        const meta = { path: file.path, bytes: file.size, sha256: file.sha256 };
        if (text !== null) {
          return { file: { ...meta, encoding: 'utf8', text } };
        }
        return {
          file: { ...meta, encoding: 'base64', base64: Buffer.from(file.bytes).toString('base64') }
        };
      }

      case 'employee_file_write': {
        const hasText = args.text !== undefined;
        const hasBase64 = args.base64 !== undefined;
        if (hasText === hasBase64) {
          throw new ApiError(400, 'invalid_request', 'Provide exactly one of text or base64.');
        }
        return (await staff.writeFile(ctx, args.employee as string, args.path as string, {
          text: args.text as string | undefined,
          base64: args.base64 as string | undefined
        })) as unknown as Record<string, unknown>;
      }

      case 'employee_snapshots':
        return staff.listSnapshots(ctx, args.employee as string) as unknown as Record<string, unknown>;

      case 'employee_restore':
        return (await staff.restoreSnapshot(
          ctx,
          args.employee as string,
          args.snapshot_id as string
        )) as unknown as Record<string, unknown>;

      case 'employee_set_account':
        return (await staff.setAccount(
          ctx,
          args.employee as string,
          args.account as string | null,
          args.mode as 'merge' | 'clean' | undefined
        )) as unknown as Record<string, unknown>;

      case 'employee_swaps':
        return staff.listSwaps(ctx, args.employee as string) as unknown as Record<string, unknown>;

      case 'employee_swap_retry':
        return (await staff.retrySwap(
          ctx,
          args.employee as string,
          args.swap_id as string
        )) as unknown as Record<string, unknown>;

      case 'employee_swap_undo':
        return (await staff.undoSwap(
          ctx,
          args.employee as string,
          args.swap_id as string
        )) as unknown as Record<string, unknown>;

      case 'account_list':
        return staff.listAccounts(ctx) as unknown as Record<string, unknown>;

      case 'employee_export':
        return staff.createExportLink(
          ctx,
          args.employee as string,
          args.snapshot_id as string | undefined
        ) as unknown as Record<string, unknown>;

      default:
        throw new ApiError(404, 'not_found', `Unknown staff tool: ${name}`);
    }
  }
}
