// OpenAPI 3.1.0 specification for the RJ Musmul local Agent REST API.
// Served unauthenticated at GET /v1/openapi.json.
// English-only; zero native emoji; zero external runtime dependencies.

import { EMPLOYEE_DESCRIPTION_MAX, EMPLOYEE_NAME_MAX } from '../workforce/employeeRules';
import { PROFILE_FILE_MAX } from '../workforce/profileScope';
import {
  CHAT_ATTACH_MAX,
  CHAT_PROMPT_MAX,
  EXTEND_DIRECTIVE_MAX,
  EXTEND_TARGET_MAX_S,
  EXTEND_TARGET_MIN_S,
  EXTEND_TARGET_STEP_S,
  MUSE_EXTEND_MAX_STEPS,
  PROMPT_MAX,
  REF_MAX_PER_JOB,
  REPEAT_MAX,
  REPEAT_MIN
} from '../workforce/studioRules';
import { TASK_PROMPT_MAX, TASK_STATES, TASK_TITLE_MAX } from '../workforce/taskService';
import {
  API_BUCKETS,
  API_CHAT_JSON_MAX_BYTES,
  API_IDEMPOTENCY_MAX,
  API_IMPORT_MAX_BYTES,
  API_JSON_MAX_BYTES,
  API_LIST_MAX,
  API_OPEN_TASKS_PER_KEY,
  API_UNFINISHED_PER_KEY,
  API_UPLOAD_MAX_BYTES,
  API_WAIT_MAX_S,
  EXPORT_LINK_TTL_S,
  TASK_WAIT_DEFAULT_S,
  TASK_WAIT_MAX_S,
  TASK_WAITS_PER_KEY
} from './types';

type Json = Record<string, unknown>;

const STATUS_TEXT: Record<number, string> = {
  400: 'Invalid request (invalid_request, attachment_limit, confirmation_required, or capability_unavailable)',
  401: 'Missing, invalid, or revoked API key / OAuth token (invalid_api_key)',
  403: 'Insufficient scope, forbidden origin/network, or invalid/expired signed link',
  404: 'Resource not found or not owned by this key',
  409: 'Conflict with current state (job_not_cancellable, source_not_extendable, conversation_busy, employee_busy, no_account, account_unavailable, idempotency_conflict, job_not_finished, or asset_in_use)',
  410: 'File deleted or moved on disk (asset_gone)',
  413: 'Payload too large (body_too_large, upload_too_large, or limit_exceeded)',
  415: 'Unsupported media type (unsupported_media_type or unsupported_attachment)',
  416: 'Range not satisfiable',
  421: 'Unknown Host header (misdirected_request)',
  422: 'Idempotency-Key reused with different content or incompatible conversation',
  429: 'Rate limited, queue full, or too many concurrent waits (see Retry-After)',
  502: 'Muse account refused a profile operation or read-back verification failed (account_unavailable)'
};

const problemRef = { $ref: '#/components/schemas/Problem' };

function errors(...codes: number[]): Json {
  return Object.fromEntries(
    codes.map((c) => [
      String(c),
      {
        description: STATUS_TEXT[c] ?? 'Error',
        content: { 'application/problem+json': { schema: problemRef } }
      }
    ])
  );
}

const MB = (n: number): string => `${Math.round(n / (1024 * 1024))} MiB`;
const refTo = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const jsonContent = (schema: unknown): Json => ({ content: { 'application/json': { schema } } });
const ok = (description: string, schema?: unknown): Json =>
  schema ? { description, ...jsonContent(schema) } : { description };
const obj = (properties: Json, required?: string[]): Json => ({
  type: 'object',
  ...(required ? { required } : {}),
  properties
});
const nullable = (type: string): Json => ({ type: [type, 'null'] });
const dateTime: Json = { type: ['string', 'null'], format: 'date-time' };

const employeeRefParam = {
  name: 'ref',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'Employee handle (e.g. "analyst"), id ("em_..."), or exact name'
};

const taskCodeParam = {
  name: 'code',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'Task code (e.g. "V-0012")'
};

const idParam = (description: string) => ({
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description
});

const SCOPE_NOTE = {
  read: 'Scope: read.',
  generate: 'Scope: generate.',
  staff: 'Scope: staff (API key with "Manage employees" permission, or an OAuth app granted the staff scope).'
} as const;

function staffSchemas(): Json {
  const taskFile = obj({
    asset_id: { type: 'string' },
    name: { type: 'string' },
    mime: { type: 'string' },
    bytes: { type: 'integer' },
    kind: { type: 'string' },
    download_url: {
      ...nullable('string'),
      description: 'Signed download link; null once the file is no longer available on disk'
    },
    download_expires_at: dateTime
  });

  return {
    Employee: {
      type: 'object',
      description:
        'A named AI employee profile (identity, memory, skills) managed by RJ Musmul and backed by one Muse account. Without the staff scope, only summary fields are returned and account names are omitted.',
      properties: {
        id: { type: 'string' },
        handle: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        avatar: { type: 'integer' },
        status: { type: 'string', description: 'idle, working, syncing, swapping, or needs_account' },
        label: { type: 'string' },
        has_account: { type: 'boolean' },
        open_tasks: { type: 'integer' },
        running_tasks: { type: 'integer' },
        current_task: {
          oneOf: [
            { type: 'null' },
            obj({ id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } })
          ]
        },
        last_backup_at: dateTime,
        created_at: dateTime,
        updated_at: dateTime,
        version: { type: 'integer' },
        account: { ...nullable('string'), description: 'staff scope only' },
        account_trouble: { ...nullable('string'), description: 'staff scope only' },
        suggested_account: {
          description: 'staff scope only',
          oneOf: [{ type: 'null' }, obj({ alias: { type: 'string' }, reason: { type: 'string' } })]
        },
        swap_mode: { type: 'string', enum: ['merge', 'clean'], description: 'staff scope only' },
        auto_swap: { type: 'boolean', description: 'staff scope only' },
        files: { type: 'integer', description: 'staff scope only' },
        bytes: { type: 'integer', description: 'staff scope only' },
        backup_error: {
          description: 'staff scope only',
          oneOf: [{ type: 'null' }, obj({ message: { type: 'string' }, at: dateTime })]
        },
        progress: {
          description: 'staff scope only',
          oneOf: [
            { type: 'null' },
            obj({
              kind: { type: 'string' },
              step: nullable('integer'),
              done: { type: 'integer' },
              total: { type: 'integer' }
            })
          ]
        },
        skills: {
          type: 'array',
          description: 'staff scope only (single employee view)',
          items: obj({
            dir: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            path: { type: 'string' },
            files: { type: 'integer' }
          })
        },
        skipped_files: {
          type: 'array',
          description: 'staff scope only (single employee view)',
          items: obj({
            path: { type: 'string' },
            bytes: { type: 'integer' },
            reason: { type: 'string' },
            label: { type: 'string' }
          })
        }
      }
    },
    CreateEmployee: {
      type: 'object',
      required: ['name'],
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: EMPLOYEE_NAME_MAX },
        handle: { type: 'string' },
        description: { type: 'string', maxLength: EMPLOYEE_DESCRIPTION_MAX },
        avatar: { type: 'integer' },
        swap_mode: { type: 'string', enum: ['merge', 'clean'] },
        auto_swap: { type: 'boolean' },
        account: {
          type: 'string',
          description: 'Optional alias or id of an unassigned ready account to adopt.'
        }
      }
    },
    UpdateEmployee: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: EMPLOYEE_NAME_MAX },
        handle: { type: 'string' },
        description: { type: 'string', maxLength: EMPLOYEE_DESCRIPTION_MAX },
        avatar: { type: 'integer' },
        swap_mode: { type: 'string', enum: ['merge', 'clean'] },
        auto_swap: { type: 'boolean' }
      }
    },
    CreateTask: {
      type: 'object',
      required: ['employee', 'prompt'],
      additionalProperties: false,
      properties: {
        employee: { type: 'string', description: 'Employee handle, id, or exact name' },
        prompt: { type: 'string', minLength: 1, maxLength: TASK_PROMPT_MAX },
        title: { type: 'string', maxLength: TASK_TITLE_MAX },
        autonomous: {
          type: 'boolean',
          default: false,
          description: 'Opt in to at most six safe option follow-ups within the same conversation.'
        },
        request_id: {
          type: 'string',
          maxLength: API_IDEMPOTENCY_MAX,
          description: 'Alternative to the Idempotency-Key header.'
        }
      }
    },
    TaskFile: taskFile,
    Task: {
      type: 'object',
      description:
        'Task assigned to an AI employee. Non-staff keys only see tasks they created; staff keys see all tasks.',
      properties: {
        id: { type: 'string', description: 'Task code (e.g. V-0012)' },
        employee: obj({ id: { type: 'string' }, handle: { type: 'string' }, name: { type: 'string' } }),
        title: { type: 'string' },
        status: { type: 'string', enum: [...TASK_STATES] },
        label: { type: 'string' },
        note: nullable('string'),
        error: { oneOf: [{ type: 'null' }, obj({ message: { type: 'string' } })] },
        turn_count: { type: 'integer' },
        autonomous: { type: 'boolean' },
        auto_reply_count: { type: 'integer', minimum: 0, maximum: 6 },
        given_by: nullable('string'),
        actions: { type: 'array', items: { type: 'string', enum: ['reply', 'cancel', 'rerun'] } },
        created_at: dateTime,
        updated_at: dateTime,
        started_at: dateTime,
        ended_at: dateTime,
        version: { type: 'integer' },
        account: { ...nullable('string'), description: 'staff scope only' },
        prompt: { type: 'string' },
        result: {
          oneOf: [
            { type: 'null' },
            obj({
              text: { type: 'string' },
              truncated: { type: 'boolean' },
              choices: {
                type: 'array',
                items: obj({ options: { type: 'array', items: { type: 'string' } } })
              },
              files: { type: 'array', items: refTo('TaskFile') }
            })
          ]
        },
        turns: {
          type: 'array',
          items: obj({
            no: { type: 'integer' },
            origin: { type: 'string', enum: ['user', 'autonomous'] },
            message: { type: 'string' },
            status: { type: 'string' },
            new_conversation: { type: 'boolean' },
            error: nullable('string'),
            created_at: dateTime,
            started_at: dateTime,
            ended_at: dateTime,
            answer: {
              oneOf: [
                { type: 'null' },
                obj({
                  text: { type: 'string' },
                  truncated: { type: 'boolean' },
                  choices: {
                    type: 'array',
                    items: obj({ options: { type: 'array', items: { type: 'string' } } })
                  }
                })
              ]
            },
            files: { type: 'array', items: refTo('TaskFile') },
            account: { ...nullable('string'), description: 'staff scope only' }
          })
        },
        events: {
          type: 'array',
          items: obj({ at: dateTime, kind: { type: 'string' }, text: { type: 'string' } })
        }
      }
    },
    ProfileFile: obj({
      path: { type: 'string' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      group: { type: 'string' },
      editable: { type: 'boolean' }
    }),
    Snapshot: obj({
      id: { type: 'string' },
      reason: { type: 'string' },
      account: nullable('string'),
      files: { type: 'integer' },
      bytes: { type: 'integer' },
      created_at: dateTime
    }),
    Swap: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        from_account: nullable('string'),
        to_account: nullable('string'),
        mode: { type: 'string', enum: ['merge', 'clean'] },
        reason: { type: 'string' },
        reason_label: { type: 'string' },
        status: { type: 'string' },
        label: { type: 'string' },
        step: { type: 'integer' },
        step_label: nullable('string'),
        files_written: { type: 'integer' },
        files_deleted: { type: 'integer' },
        files_matched: { type: 'integer' },
        files_kept: { type: 'integer' },
        error: {
          oneOf: [{ type: 'null' }, obj({ message: { type: 'string' }, path: nullable('string') })]
        },
        started_at: dateTime,
        ended_at: dateTime,
        undone_at: dateTime
      }
    },
    SetAccount: {
      type: 'object',
      required: ['account'],
      additionalProperties: false,
      properties: {
        account: { type: 'string', description: 'Alias or id of an unassigned ready account.' },
        mode: { type: 'string', enum: ['merge', 'clean'] }
      }
    },
    StaffAccount: obj({
      id: { type: 'string' },
      alias: { type: 'string' },
      group: { type: 'string' },
      state: { type: 'string' },
      media_when_staffed: { type: 'boolean' },
      max_concurrent: { type: 'integer' },
      employee: {
        oneOf: [
          { type: 'null' },
          obj({ id: { type: 'string' }, handle: { type: 'string' }, name: { type: 'string' } })
        ]
      },
      available: { type: 'boolean' },
      media_rotation: { type: 'boolean' }
    })
  };
}

function staffPaths(): Json {
  const employeeWrap = obj({ employee: refTo('Employee') });
  const taskWrap = obj({ task: refTo('Task') });
  const swapWrap = obj({ swap: refTo('Swap'), employee: refTo('Employee') });

  return {
    '/v1/employees': {
      get: {
        summary: 'List AI employees',
        description: `${SCOPE_NOTE.read} Account details are returned only with the staff scope.`,
        responses: {
          '200': ok('OK', obj({ employees: { type: 'array', items: refTo('Employee') } })),
          ...errors(401, 403, 429)
        }
      },
      post: {
        summary: 'Create an AI employee',
        description: `${SCOPE_NOTE.staff} When account is provided, adopts that unassigned account and backs up its current profile.`,
        requestBody: { required: true, ...jsonContent(refTo('CreateEmployee')) },
        responses: {
          '201': ok('Created', employeeWrap),
          ...errors(400, 401, 403, 404, 409, 413, 415, 429, 502)
        }
      }
    },
    '/v1/employees/import': {
      post: {
        summary: 'Import an AI employee from an exported ZIP archive',
        description: `${SCOPE_NOTE.staff} Raw ZIP bytes up to ${MB(API_IMPORT_MAX_BYTES)}. Rate limit: ${API_BUCKETS.upload.perMinute}/min.`,
        parameters: [
          {
            name: 'name',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Optional override name for the imported employee'
          }
        ],
        requestBody: {
          required: true,
          content: { 'application/zip': {}, 'application/octet-stream': {} }
        },
        responses: {
          '201': ok('Created', employeeWrap),
          ...errors(400, 401, 403, 409, 413, 429)
        }
      }
    },
    '/v1/employees/{ref}': {
      get: {
        summary: 'Get one AI employee',
        description: SCOPE_NOTE.read,
        parameters: [employeeRefParam],
        responses: { '200': ok('OK', employeeWrap), ...errors(401, 403, 404, 429) }
      },
      patch: {
        summary: 'Update an AI employee',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        requestBody: { required: true, ...jsonContent(refTo('UpdateEmployee')) },
        responses: {
          '200': ok('OK', employeeWrap),
          ...errors(400, 401, 403, 404, 409, 413, 415, 429)
        }
      },
      delete: {
        summary: 'Delete an AI employee',
        description: `${SCOPE_NOTE.staff} Requires exact employee name in confirm_name query parameter or JSON body.`,
        parameters: [
          employeeRefParam,
          { name: 'confirm_name', in: 'query', required: false, schema: { type: 'string' } }
        ],
        responses: {
          '200': ok('Deleted', obj({ deleted: { type: 'boolean' }, id: { type: 'string' } })),
          ...errors(400, 401, 403, 404, 409, 429)
        }
      }
    },
    '/v1/employees/{ref}/sync': {
      post: {
        summary: 'Sync employee profile from its assigned Muse account',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        responses: {
          '200': ok(
            'OK',
            obj({
              changed: { type: 'boolean' },
              changed_files: { type: 'integer' },
              files: { type: 'integer' },
              files_read: { type: 'integer' },
              snapshot_id: nullable('string'),
              employee: refTo('Employee')
            })
          ),
          ...errors(401, 403, 404, 409, 429, 502)
        }
      }
    },
    '/v1/employees/{ref}/files': {
      get: {
        summary: 'List profile files for an employee',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        responses: {
          '200': ok('OK', obj({ files: { type: 'array', items: refTo('ProfileFile') } })),
          ...errors(401, 403, 404, 429)
        }
      }
    },
    '/v1/employees/{ref}/files/{path}': {
      get: {
        summary: 'Read a single profile file',
        description: `${SCOPE_NOTE.staff} Returns raw bytes with ETag set to the file SHA-256.`,
        parameters: [
          employeeRefParam,
          { name: 'path', in: 'path', required: true, schema: { type: 'string' } }
        ],
        responses: { '200': { description: 'Profile file bytes' }, ...errors(400, 401, 403, 404, 429) }
      },
      head: {
        summary: 'Check metadata for a single profile file',
        description: `${SCOPE_NOTE.staff} Returns Content-Type, Content-Length, and ETag headers without body.`,
        parameters: [
          employeeRefParam,
          { name: 'path', in: 'path', required: true, schema: { type: 'string' } }
        ],
        responses: { '200': { description: 'Profile file headers' }, ...errors(400, 401, 403, 404, 429) }
      },
      put: {
        summary: 'Write a single profile file',
        description: `${SCOPE_NOTE.staff} Up to ${MB(PROFILE_FILE_MAX)}. Rate limit: ${API_BUCKETS.upload.perMinute}/min.`,
        parameters: [
          employeeRefParam,
          { name: 'path', in: 'path', required: true, schema: { type: 'string' } }
        ],
        requestBody: {
          required: true,
          content: { 'application/octet-stream': {}, 'text/markdown': {}, 'text/plain': {} }
        },
        responses: {
          '200': ok('Written', obj({ file: refTo('ProfileFile'), snapshot_id: nullable('string') })),
          ...errors(400, 401, 403, 404, 409, 413, 429, 502)
        }
      }
    },
    '/v1/employees/{ref}/snapshots': {
      get: {
        summary: 'List profile snapshots for an employee',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        responses: {
          '200': ok('OK', obj({ snapshots: { type: 'array', items: refTo('Snapshot') } })),
          ...errors(401, 403, 404, 429)
        }
      }
    },
    '/v1/employees/{ref}/snapshots/{id}/restore': {
      post: {
        summary: 'Restore a profile snapshot',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam, idParam('Snapshot id')],
        responses: {
          '200': ok('Restored', employeeWrap),
          ...errors(401, 403, 404, 409, 429, 502)
        }
      }
    },
    '/v1/employees/{ref}/account': {
      post: {
        summary: 'Assign or swap an employee to another Muse account',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        requestBody: { required: true, ...jsonContent(refTo('SetAccount')) },
        responses: {
          '200': ok('OK', swapWrap),
          ...errors(400, 401, 403, 404, 409, 413, 415, 429, 502)
        }
      },
      delete: {
        summary: 'Detach the current account from an employee',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        responses: {
          '200': ok('OK', employeeWrap),
          ...errors(401, 403, 404, 409, 429)
        }
      }
    },
    '/v1/employees/{ref}/swaps': {
      get: {
        summary: 'List account swap history for an employee',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam],
        responses: {
          '200': ok('OK', obj({ swaps: { type: 'array', items: refTo('Swap') } })),
          ...errors(401, 403, 404, 429)
        }
      }
    },
    '/v1/employees/{ref}/swaps/{id}/retry': {
      post: {
        summary: 'Retry a failed account swap',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam, idParam('Swap id')],
        responses: {
          '200': ok('OK', swapWrap),
          ...errors(401, 403, 404, 409, 429, 502)
        }
      }
    },
    '/v1/employees/{ref}/swaps/{id}/undo': {
      post: {
        summary: 'Undo a failed account swap',
        description: SCOPE_NOTE.staff,
        parameters: [employeeRefParam, idParam('Swap id')],
        responses: {
          '200': ok('OK', swapWrap),
          ...errors(401, 403, 404, 409, 429, 502)
        }
      }
    },
    '/v1/employees/{ref}/export': {
      get: {
        summary: 'Download employee profile as a ZIP archive',
        description: `${SCOPE_NOTE.staff} Accepts bearer auth or a signed export token valid for ${EXPORT_LINK_TTL_S / 60} minutes.`,
        parameters: [
          employeeRefParam,
          { name: 'snapshot', in: 'query', schema: { type: 'string' } },
          { name: 'sig', in: 'query', schema: { type: 'string' } }
        ],
        responses: { '200': { description: 'application/zip' }, ...errors(401, 403, 404, 429) }
      }
    },
    '/v1/employees/{ref}/export-link': {
      post: {
        summary: 'Create a signed download link for an employee ZIP export',
        description: `${SCOPE_NOTE.staff} Valid for ${EXPORT_LINK_TTL_S / 60} minutes.`,
        parameters: [
          employeeRefParam,
          { name: 'snapshot', in: 'query', schema: { type: 'string' } }
        ],
        responses: {
          '200': ok(
            'OK',
            obj({
              employee: obj({
                id: { type: 'string' },
                handle: { type: 'string' },
                name: { type: 'string' }
              }),
              files: { type: 'integer' },
              download_url: { type: 'string' },
              download_expires_at: { type: 'string', format: 'date-time' }
            })
          ),
          ...errors(401, 403, 404, 429)
        }
      }
    },
    '/v1/accounts': {
      get: {
        summary: 'List Muse accounts and employee assignments',
        description: SCOPE_NOTE.staff,
        responses: {
          '200': ok('OK', obj({ accounts: { type: 'array', items: refTo('StaffAccount') } })),
          ...errors(401, 403, 429)
        }
      }
    },
    '/v1/tasks': {
      get: {
        summary: 'List employee tasks (newest first)',
        description: SCOPE_NOTE.read,
        parameters: [
          { name: 'employee', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: [...TASK_STATES, 'open'] } },
          { name: 'before', in: 'query', schema: { type: 'string' } },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: API_LIST_MAX, default: 20 }
          }
        ],
        responses: {
          '200': ok(
            'OK',
            obj({
              tasks: { type: 'array', items: refTo('Task') },
              next_before: nullable('string')
            })
          ),
          ...errors(400, 401, 403, 429)
        }
      },
      post: {
        summary: 'Assign a task to an AI employee',
        description: `${SCOPE_NOTE.generate} JSON body up to ${API_CHAT_JSON_MAX_BYTES} bytes. At most ${API_OPEN_TASKS_PER_KEY} open tasks per key. Rate limit: ${API_BUCKETS.create.perMinute}/min.`,
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
          },
          {
            name: 'wait',
            in: 'query',
            schema: { type: 'integer', minimum: 0, maximum: TASK_WAIT_MAX_S, default: 0 }
          }
        ],
        requestBody: { required: true, ...jsonContent(refTo('CreateTask')) },
        responses: {
          '201': ok('Created', taskWrap),
          '200': ok('Idempotent replay', taskWrap),
          ...errors(400, 401, 403, 404, 409, 413, 415, 429)
        }
      }
    },
    '/v1/tasks/{code}': {
      get: {
        summary: 'Get a task with turns, outputs, and events',
        description: SCOPE_NOTE.read,
        parameters: [taskCodeParam],
        responses: { '200': ok('OK', taskWrap), ...errors(401, 403, 404, 429) }
      }
    },
    '/v1/tasks/{code}/wait': {
      get: {
        summary: 'Long-poll until a task reaches a terminal state',
        description: `${SCOPE_NOTE.read} At most ${TASK_WAITS_PER_KEY} concurrent waits per key.`,
        parameters: [
          taskCodeParam,
          {
            name: 'timeout',
            in: 'query',
            schema: {
              type: 'integer',
              minimum: 0,
              maximum: TASK_WAIT_MAX_S,
              default: TASK_WAIT_DEFAULT_S
            }
          }
        ],
        responses: {
          '200': ok('OK', obj({ task: refTo('Task'), timed_out: { type: 'boolean' } })),
          ...errors(400, 401, 403, 404, 429)
        }
      }
    },
    '/v1/tasks/{code}/messages': {
      post: {
        summary: 'Send a follow-up message to a completed task',
        description: SCOPE_NOTE.generate,
        parameters: [taskCodeParam],
        requestBody: {
          required: true,
          ...jsonContent({
            type: 'object',
            required: ['message'],
            additionalProperties: false,
            properties: {
              message: { type: 'string', minLength: 1, maxLength: TASK_PROMPT_MAX }
            }
          })
        },
        responses: {
          '200': ok('OK', taskWrap),
          ...errors(400, 401, 403, 404, 409, 413, 415, 429)
        }
      }
    },
    '/v1/tasks/{code}/cancel': {
      post: {
        summary: 'Cancel an open task',
        description: SCOPE_NOTE.generate,
        parameters: [taskCodeParam],
        responses: { '200': ok('Cancelled', taskWrap), ...errors(401, 403, 404, 409, 429) }
      }
    },
    '/v1/tasks/{code}/rerun': {
      post: {
        summary: 'Rerun the latest turn of a failed or cancelled task',
        description: SCOPE_NOTE.generate,
        parameters: [taskCodeParam],
        responses: { '200': ok('OK', taskWrap), ...errors(401, 403, 404, 409, 429) }
      }
    }
  };
}

export function openApiDocument(version: string, staff = true): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'RJ Musmul Agent API',
      version,
      description:
        'Local-first Meta Muse automation and AI workforce API for RJ Musmul. Queue image, video, and direct chat jobs asynchronously through POST /v1/jobs, poll GET /v1/jobs/{id}?wait=..., extend Muse videos with POST /v1/assets/{id}/extend or POST /v1/conversations/{id}/extend, and download outputs via bearer auth or signed links. All errors follow RFC 9457 application/problem+json with stable machine codes. Streamable HTTP MCP is also served at POST /mcp.' +
        (staff
          ? ' AI Employees and sequenced tasks are available under /v1/employees, /v1/tasks, and /v1/accounts with hierarchical scopes (read < generate < staff).'
          : '')
    },
    servers: [{ url: '/' }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'API key (msk_...) or OAuth 2.1 access token created in RJ Musmul.'
        }
      },
      schemas: {
        ...(staff ? staffSchemas() : {}),
        Problem: {
          type: 'object',
          required: ['type', 'title', 'status', 'detail', 'code', 'request_id'],
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            code: { type: 'string' },
            request_id: { type: 'string' },
            retry_after: { type: 'integer' },
            errors: {
              type: 'array',
              items: obj({ path: { type: 'string' }, message: { type: 'string' } })
            }
          }
        },
        CreateChat: {
          type: 'object',
          required: ['kind', 'prompt'],
          additionalProperties: false,
          properties: {
            kind: { type: 'string', const: 'chat' },
            prompt: { type: 'string', minLength: 1, maxLength: CHAT_PROMPT_MAX },
            attachments: {
              type: 'array',
              maxItems: CHAT_ATTACH_MAX,
              items: { type: 'string' }
            },
            conversation_id: { type: 'string' },
            account: { type: 'string', default: 'auto' },
            request_id: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
          }
        },
        CreateJob: {
          type: 'object',
          required: ['kind', 'prompt'],
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['image', 'video'] },
            prompt: { type: 'string', minLength: 1, maxLength: PROMPT_MAX },
            mode: { type: 'string', enum: ['text', 'reference'] },
            reference_id: { type: 'string' },
            reference_asset_id: { type: 'string' },
            reference_ids: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              maxItems: REF_MAX_PER_JOB
            },
            repeat: { type: 'integer', minimum: REPEAT_MIN, maximum: REPEAT_MAX, default: 1 },
            account: { type: 'string', default: 'auto' },
            site: { type: 'string', enum: ['muse'], default: 'muse' },
            request_id: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
          }
        },
        Extend: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: { type: 'string', enum: ['auto', 'directive'], default: 'auto' },
            directive: { type: 'string', maxLength: EXTEND_DIRECTIVE_MAX },
            times: { type: 'integer', minimum: 1, maximum: MUSE_EXTEND_MAX_STEPS, default: 1 },
            target_seconds: {
              type: 'integer',
              minimum: EXTEND_TARGET_MIN_S,
              maximum: EXTEND_TARGET_MAX_S,
              multipleOf: EXTEND_TARGET_STEP_S
            },
            request_id: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
          }
        },
        ChainStep: obj({
          step: { type: 'integer' },
          job_id: { type: 'string' },
          status: {
            type: 'string',
            enum: ['queued', 'running', 'needs_review', 'succeeded', 'failed', 'cancelled']
          },
          state: { type: 'string' },
          duration_ms: nullable('integer'),
          output: { oneOf: [refTo('Output'), { type: 'null' }] }
        }),
        ExtendChain: obj({
          id: { type: 'string' },
          site: { type: 'string', enum: ['muse'] },
          conversation_id: nullable('string'),
          status: {
            type: 'string',
            enum: ['running', 'waiting', 'completed', 'stopped', 'cancelled', 'needs_review']
          },
          stop_reason: nullable('string'),
          mode: { type: 'string', enum: ['auto', 'directive'] },
          directive: nullable('string'),
          plan: { type: 'object' },
          max_steps: { type: 'integer' },
          steps_done: { type: 'integer' },
          account: nullable('string'),
          source_asset_id: { type: 'string' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          version: { type: 'integer' },
          steps: { type: 'array', items: refTo('ChainStep') },
          latest_output: { oneOf: [refTo('Output'), { type: 'null' }] }
        }),
        Output: obj({
          asset_id: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'video', 'file'] },
          mime: { type: 'string' },
          filename: nullable('string'),
          width: { type: 'integer' },
          height: { type: 'integer' },
          duration_ms: nullable('integer'),
          bytes: { type: 'integer' },
          sha256: { type: 'string' },
          download_url: nullable('string'),
          download_expires_at: dateTime,
          available: { type: 'boolean' },
          conversation_id: nullable('string')
        }),
        Conversation: obj({
          conversation_id: { type: 'string' },
          site: { type: 'string', enum: ['muse'] },
          status: { type: 'string', enum: ['ready', 'busy', 'needs_review'] },
          can_extend: { type: 'boolean' },
          reason: nullable('string'),
          active_chain_id: nullable('string'),
          latest_output: refTo('Output')
        }),
        Job: obj({
          id: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'video', 'chat'] },
          mode: { type: 'string', enum: ['text', 'reference'] },
          prompt: { type: 'string' },
          path: { type: ['string', 'null'], enum: ['http', null] },
          conversation_id: nullable('string'),
          result: {
            oneOf: [
              { type: 'null' },
              obj({
                text: { type: 'string' },
                text_truncated: { type: 'boolean' },
                choices: {
                  type: 'array',
                  items: obj({ options: { type: 'array', items: { type: 'string' } } })
                }
              })
            ]
          },
          warnings: { type: 'array', items: { type: 'string', enum: ['outputs_truncated'] } },
          status: {
            type: 'string',
            enum: ['queued', 'running', 'needs_review', 'succeeded', 'failed', 'cancelled']
          },
          state: { type: 'string' },
          label: { type: 'string' },
          account: nullable('string'),
          error: {
            oneOf: [
              { type: 'null' },
              obj({ code: { type: 'string' }, message: { type: 'string' } })
            ]
          },
          note: nullable('string'),
          needs_human: { type: 'boolean' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          completed_at: dateTime,
          version: { type: 'integer' },
          site: { type: 'string', enum: ['muse'] },
          operation: { type: 'string', enum: ['generate', 'extend'] },
          source_asset_id: nullable('string'),
          chain_id: nullable('string'),
          step: nullable('integer'),
          outputs: { type: 'array', items: refTo('Output') }
        })
      }
    },
    paths: {
      '/v1/health': {
        get: {
          security: [],
          summary: 'Liveness check and instance identifier',
          responses: { '200': { description: 'OK' } }
        },
        head: {
          security: [],
          summary: 'Liveness check without body',
          responses: { '200': { description: 'OK' } }
        }
      },
      '/v1/openapi.json': {
        get: {
          security: [],
          summary: 'OpenAPI 3.1 specification document',
          responses: { '200': { description: 'OK' } }
        }
      },
      '/v1/status': {
        get: {
          summary: 'Capabilities, account health, key usage, and rate limits',
          responses: { '200': { description: 'OK' }, ...errors(401, 429) }
        }
      },
      '/v1/jobs': {
        get: {
          summary: 'List jobs created by this key (newest first)',
          parameters: [
            {
              name: 'status',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['queued', 'running', 'needs_review', 'succeeded', 'failed', 'cancelled']
              }
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: API_LIST_MAX, default: 20 }
            },
            { name: 'cursor', in: 'query', schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'OK' }, ...errors(400, 401, 429) }
        },
        post: {
          summary: 'Queue image, video, or direct chat job(s)',
          description: `Rate limit: ${API_BUCKETS.create.perMinute}/min (burst ${API_BUCKETS.create.capacity}); at most ${API_UNFINISHED_PER_KEY} unfinished jobs per key. JSON body up to ${API_JSON_MAX_BYTES} bytes (chat up to ${API_CHAT_JSON_MAX_BYTES} bytes).`,
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
            },
            {
              name: 'wait',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: API_WAIT_MAX_S, default: 0 }
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { oneOf: [refTo('CreateJob'), refTo('CreateChat')] }
              }
            }
          },
          responses: {
            '202': ok('Accepted', obj({ jobs: { type: 'array', items: refTo('Job') } })),
            ...errors(400, 401, 403, 410, 413, 415, 422, 429)
          }
        }
      },
      '/v1/jobs/{id}': {
        get: {
          summary: 'Get a job and optionally long-poll for changes',
          parameters: [
            idParam('Job id'),
            {
              name: 'wait',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: API_WAIT_MAX_S, default: 0 }
            },
            { name: 'after_version', in: 'query', schema: { type: 'integer' } }
          ],
          responses: { '200': ok('OK', refTo('Job')), ...errors(400, 401, 404, 429) }
        }
      },
      '/v1/jobs/{id}/cancel': {
        post: {
          summary: 'Cancel an unfinished job',
          parameters: [idParam('Job id')],
          responses: { '200': ok('Cancelled', refTo('Job')), ...errors(401, 403, 404, 409, 429) }
        }
      },
      '/v1/references': {
        post: {
          summary: 'Upload a reference image, MP4 video, or chat document',
          description: `Raw file bytes up to ${API_UPLOAD_MAX_BYTES} bytes. Rate limit: ${API_BUCKETS.upload.perMinute}/min.`,
          parameters: [
            {
              name: 'X-File-Name',
              in: 'header',
              required: false,
              schema: { type: 'string' },
              description: 'Optional UTF-8 percent-encoded filename'
            }
          ],
          requestBody: {
            required: true,
            content: {
              'image/png': {},
              'image/jpeg': {},
              'image/webp': {},
              'video/mp4': {},
              'application/octet-stream': {},
              'text/csv': {},
              'text/plain': {},
              'text/markdown': {},
              'application/json': {},
              'application/pdf': {}
            }
          },
          responses: {
            '201': { description: 'Uploaded reference metadata' },
            ...errors(400, 401, 403, 413, 415, 429)
          }
        }
      },
      '/v1/assets/{id}': {
        delete: {
          summary: 'Move an owned output asset to the OS trash',
          parameters: [idParam('Asset id')],
          responses: {
            '200': ok(
              'Trashed',
              obj(
                {
                  asset_id: { type: 'string' },
                  job_id: { type: 'string' },
                  trashed: { type: 'boolean', const: true },
                  already_trashed: { type: 'boolean' }
                },
                ['asset_id', 'job_id', 'trashed', 'already_trashed']
              )
            ),
            ...errors(401, 403, 404, 409, 429)
          }
        }
      },
      '/v1/assets/{id}/content': {
        get: {
          summary: 'Download an output file via bearer auth or signed link',
          parameters: [
            idParam('Asset id'),
            { name: 'sig', in: 'query', schema: { type: 'string' } }
          ],
          responses: {
            '200': { description: 'Output file bytes' },
            '206': { description: 'Partial content' },
            ...errors(401, 403, 404, 410, 416, 429)
          }
        },
        head: {
          summary: 'Check metadata for an output file',
          parameters: [
            idParam('Asset id'),
            { name: 'sig', in: 'query', schema: { type: 'string' } }
          ],
          responses: {
            '200': { description: 'Output file headers' },
            ...errors(401, 403, 404, 410, 429)
          }
        }
      },
      '/v1/assets/{id}/extend': {
        post: {
          summary: 'Start a video extend chain from an owned video asset',
          parameters: [
            idParam('Asset id'),
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
            },
            {
              name: 'wait',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: API_WAIT_MAX_S, default: 0 }
            }
          ],
          requestBody: { required: true, ...jsonContent(refTo('Extend')) },
          responses: {
            '202': ok(
              'Accepted',
              obj({
                chain: refTo('ExtendChain'),
                jobs: { type: 'array', items: refTo('Job') }
              })
            ),
            ...errors(400, 401, 403, 404, 409, 413, 415, 422, 429)
          }
        }
      },
      '/v1/conversations/{id}': {
        get: {
          summary: 'Get an owned Muse chat or video conversation',
          parameters: [idParam('Conversation id')],
          responses: { '200': ok('OK', refTo('Conversation')), ...errors(401, 404, 429) }
        }
      },
      '/v1/conversations/{id}/extend': {
        post: {
          summary: 'Extend the latest video in an owned Muse conversation',
          parameters: [
            idParam('Conversation id'),
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: API_IDEMPOTENCY_MAX }
            },
            {
              name: 'wait',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: API_WAIT_MAX_S, default: 0 }
            }
          ],
          requestBody: { required: true, ...jsonContent(refTo('Extend')) },
          responses: {
            '202': ok(
              'Accepted',
              obj({
                chain: refTo('ExtendChain'),
                jobs: { type: 'array', items: refTo('Job') }
              })
            ),
            ...errors(400, 401, 403, 404, 409, 413, 415, 422, 429)
          }
        }
      },
      '/v1/extend-chains/{id}': {
        get: {
          summary: 'Get an extend chain and optionally long-poll for progress',
          parameters: [
            idParam('Extend chain id'),
            {
              name: 'wait',
              in: 'query',
              schema: { type: 'integer', minimum: 0, maximum: API_WAIT_MAX_S, default: 0 }
            }
          ],
          responses: { '200': ok('OK', refTo('ExtendChain')), ...errors(400, 401, 404, 429) }
        }
      },
      '/v1/extend-chains/{id}/cancel': {
        post: {
          summary: 'Stop an active video extend chain',
          parameters: [idParam('Extend chain id')],
          responses: {
            '200': ok('Stopped', refTo('ExtendChain')),
            ...errors(401, 403, 404, 409, 429)
          }
        }
      },
      ...(staff ? staffPaths() : {})
    }
  };
}
