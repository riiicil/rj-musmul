import { makeSwitchControl } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { rerenderCurrentRoute, setModalOverlayDelta } from '../router.js';
import { formatIpcError, studioApi, workforceApi } from '../services/ipc_bridge.js';
import {
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState
} from '../state.js';

const SKILLS_DIR = 'workspace/custom-skills';

const MD_TAB_PATHS = {
  identity: 'IDENTITY.md',
  soul: 'SOUL.md',
  memory: 'MEMORY.md'
};

const EMPLOYEE_STATUS_META = {
  idle: { label: 'Idle', dot: 'status-dot status-dot--ok', badge: 'badge badge--ok' },
  working: { label: 'Working', dot: 'status-dot status-dot--warn', badge: 'badge badge--warn' },
  syncing: { label: 'Syncing', dot: 'status-dot status-dot--warn', badge: 'badge badge--warn' },
  swapping: { label: 'Swapping', dot: 'status-dot status-dot--warn', badge: 'badge badge--warn' },
  needs_account: {
    label: 'Unbound',
    dot: 'status-dot status-dot--warn',
    badge: 'badge badge--warn'
  }
};

function resolveEmployeeStatusMeta(emp) {
  const base = EMPLOYEE_STATUS_META[emp?.status] || EMPLOYEE_STATUS_META.idle;
  if (emp?.status === 'working' || emp?.status === 'syncing' || emp?.status === 'swapping') {
    return base;
  }
  if (emp?.syncError) {
    return {
      label: 'Sync Error',
      dot: 'status-dot status-dot--err',
      badge: 'badge badge--err'
    };
  }
  if (emp?.currentTask?.state === 'waiting_account') {
    return {
      label: 'Waiting',
      dot: 'status-dot status-dot--warn',
      badge: 'badge badge--warn'
    };
  }
  return base;
}

const TASK_STATE_META = {
  queued: { label: 'Queued', badge: 'badge' },
  running: { label: 'Running', badge: 'badge badge--warn' },
  waiting_account: { label: 'Waiting for account', badge: 'badge badge--warn' },
  done: { label: 'Done', badge: 'badge badge--ok' },
  failed: { label: 'Failed', badge: 'badge badge--err' },
  cancelled: { label: 'Cancelled', badge: 'badge' }
};

const SWAP_STATE_META = {
  running: { label: 'Swapping', badge: 'badge badge--warn' },
  done: { label: 'Done', badge: 'badge badge--ok' },
  failed: { label: 'Failed', badge: 'badge badge--err' },
  undone: { label: 'Undone', badge: 'badge' }
};

const MEMORY_LOGS_STORAGE_KEY = 'rjmm:wfMemoryLogsOpen';

function readMemoryLogsExpanded() {
  try {
    return globalThis.localStorage?.getItem(MEMORY_LOGS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeMemoryLogsExpanded(open) {
  try {
    globalThis.localStorage?.setItem(MEMORY_LOGS_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // ignore storage access or quota failures
  }
}

let activeRoot = null;
let loadedEditorKey = null;
let loadedEditorSha = null;
let editorLoading = false;
let detailFetchFailedForId = null;
let memoryLogsExpanded = readMemoryLogsExpanded();
let lastEmployeeListFp = '';
let lastTaskListFp = '';
let lastTaskDetailFp = '';
let lastHeaderFp = '';
let lastBannerFp = '';
let lastSkillsFp = '';
let lastBackupsFp = '';
const syncingEmployeeIds = new Set();

function resetPaneFingerprints() {
  lastTaskListFp = '';
  lastTaskDetailFp = '';
  lastHeaderFp = '';
  lastBannerFp = '';
  lastSkillsFp = '';
  lastBackupsFp = '';
}

function getDraftKey(empId, filePath) {
  return `${empId}:${filePath}`;
}

function getWorkforceDraft(empId, filePath) {
  if (!empId || !filePath) return null;
  return getState().workforceDrafts?.[getDraftKey(empId, filePath)] || null;
}

function setWorkforceDraft(empId, filePath, draft) {
  if (!empId || !filePath) return;
  const st = getState();
  const next = { ...(st.workforceDrafts || {}) };
  const key = getDraftKey(empId, filePath);
  if (draft) {
    next[key] = draft;
  } else {
    delete next[key];
  }
  const activePath = MD_TAB_PATHS[st.workforceTab] || '';
  const activeDirty = Boolean(
    st.workforceSelectedEmployeeId &&
      activePath &&
      next[getDraftKey(st.workforceSelectedEmployeeId, activePath)]?.dirty
  );
  setState({ workforceDrafts: next, workforceEditorDirty: activeDirty });
}

function clearEmployeeDrafts(empId) {
  if (!empId) return;
  const st = getState();
  const prefix = `${empId}:`;
  const next = {};
  for (const [k, v] of Object.entries(st.workforceDrafts || {})) {
    if (!k.startsWith(prefix)) {
      next[k] = v;
    }
  }
  const activePath = MD_TAB_PATHS[st.workforceTab] || '';
  const activeDirty = Boolean(
    st.workforceSelectedEmployeeId &&
      activePath &&
      next[getDraftKey(st.workforceSelectedEmployeeId, activePath)]?.dirty
  );
  setState({ workforceDrafts: next, workforceEditorDirty: activeDirty });
}

function isReadOnlyProfileFile(fileEntry) {
  if (!fileEntry) return false;
  if (fileEntry.restorable === false) return true;
  if (fileEntry.restorable === undefined && /^config\//i.test(String(fileEntry.path || ''))) {
    return true;
  }
  return false;
}

function isMemoryLogFile(filePath) {
  return /^memory\/.+\.md$/i.test(String(filePath || ''));
}

function isCustomSkillFile(filePath) {
  return String(filePath || '').startsWith(`${SKILLS_DIR}/`);
}

function formatSyncToast(filesCount, changedCount) {
  const total = Number(filesCount || 0);
  const changed = Number(changedCount || 0);
  const unit = total === 1 ? 'file' : 'files';
  if (changed === 0) {
    return `Up to date (${total} ${unit})`;
  }
  return `Synced ${total} ${unit} (${changed} changed)`;
}

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

export function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function decodeUtf8Base64(b64) {
  const raw = atob(String(b64 || ''));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i += 1) {
    bin += String.fromCharCode(arr[i]);
  }
  return btoa(bin);
}

function formatBytes(n) {
  const val = Number(n || 0);
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
  return `${(val / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelativeTime(ts) {
  if (!ts) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function formatTimestamp(ts) {
  if (!ts) return '-';
  try {
    return new Date(Number(ts)).toLocaleString();
  } catch {
    return String(ts);
  }
}

function getDeckAccounts() {
  return getState().deckSnapshot?.accounts || [];
}

function getUnattachedAccounts(employees, excludeEmployeeId = null) {
  const attached = new Set();
  for (const e of employees || []) {
    if (e.accountId && e.id !== excludeEmployeeId) {
      attached.add(e.accountId);
    }
  }
  return getDeckAccounts().filter((a) => !attached.has(a.id));
}

function isEditableTextPath(filePath) {
  return /\.(md|txt|json|csv|yaml|yml)$/i.test(String(filePath || ''));
}

function triggerZipDownload(fileName, zipBase64) {
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof Blob !== 'function'
  ) {
    return false;
  }
  const raw = atob(String(zipBase64 || ''));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'employee.zip';
  document.body.appendChild(a);
  a.click?.();
  if (a.parentNode) {
    a.parentNode.removeChild(a);
  }
  URL.revokeObjectURL?.(url);
  return true;
}

export async function refreshWorkforceState({
  employeeId = undefined,
  includeTasks = true
} = {}) {
  const empSeq = nextSliceSeq('workforceEmployees');
  const employees = await workforceApi.listEmployees();
  commitSliceIfCurrent('workforceEmployees', empSeq, Array.isArray(employees) ? employees : []);

  const st = getState();
  const list = st.workforceEmployees || [];
  let selectedId =
    employeeId !== undefined ? employeeId : st.workforceSelectedEmployeeId;
  if (selectedId && !list.some((e) => e.id === selectedId)) {
    selectedId = null;
  }
  if (!selectedId && list.length > 0) {
    selectedId = list[0].id;
  }
  if (selectedId !== st.workforceSelectedEmployeeId) {
    const nextPath = MD_TAB_PATHS[st.workforceTab] || '';
    const nextDirty = Boolean(
      selectedId && nextPath && getWorkforceDraft(selectedId, nextPath)?.dirty
    );
    resetPaneFingerprints();
    memoryLogsExpanded = readMemoryLogsExpanded();
    detailFetchFailedForId = null;
    setState({
      workforceSelectedEmployeeId: selectedId,
      workforceDetail: null,
      workforceSelectedTaskCode: null,
      workforceTaskDetail: null,
      workforceEditorDirty: nextDirty
    });
    loadedEditorKey = null;
    loadedEditorSha = null;
  }

  const promises = [];
  if (selectedId) {
    const detSeq = nextSliceSeq('workforceDetail');
    promises.push(
      workforceApi
        .getEmployeeDetail(selectedId)
        .then((detail) => {
          if (getState().workforceSelectedEmployeeId === selectedId) {
            detailFetchFailedForId = null;
            commitSliceIfCurrent('workforceDetail', detSeq, detail);
          }
        })
        .catch(() => {
          if (getState().workforceSelectedEmployeeId === selectedId) {
            detailFetchFailedForId = selectedId;
          }
        })
    );
  }
  if (includeTasks) {
    const taskSeq = nextSliceSeq('workforceTasks');
    const query = selectedId ? { employee: selectedId } : {};
    promises.push(
      workforceApi
        .listTasks(query)
        .then((tasks) => {
          commitSliceIfCurrent('workforceTasks', taskSeq, Array.isArray(tasks) ? tasks : []);
        })
        .catch(() => undefined)
    );
  }
  await Promise.all(promises);
  if (getState().route === 'workforce' && activeRoot) {
    patchWorkforceLive(getState());
  }
}

async function loadSelectedTaskDetail(code) {
  if (!code) {
    setState({ workforceSelectedTaskCode: null, workforceTaskDetail: null });
    return;
  }
  setState({ workforceSelectedTaskCode: code });
  try {
    const detail = await workforceApi.getTaskDetail(code);
    if (getState().workforceSelectedTaskCode === code) {
      setState({ workforceTaskDetail: detail });
      renderTaskDetailPanel(activeRoot?.querySelector?.('#wfTaskDetail'), detail);
    }
  } catch (err) {
    showToast(formatIpcError(err), 'err');
  }
}

function formatEventLine(ev) {
  const d = ev?.data || {};
  switch (ev?.kind) {
    case 'assigned':
      return `Assigned by ${d.by || 'App'}`;
    case 'replied':
      return `Follow-up by ${d.by || 'App'}`;
    case 'rerun':
      return `Rerun by ${d.by || 'App'}`;
    case 'started':
      return d.account ? `Started on ${d.account}` : 'Started';
    case 'sent':
      return 'Sent to Muse';
    case 'answered':
      return d.files ? `Muse replied with ${d.files} file(s)` : 'Muse replied';
    case 'failed':
      return d.reason ? `Failed: ${d.reason}` : 'Failed';
    case 'waiting_account':
      return d.reason ? `Waiting for account: ${d.reason}` : 'Waiting for account';
    case 'account_changed':
      return `Account changed: ${d.from || 'none'} -> ${d.to || 'none'}`;
    case 'new_conversation':
      return 'Continuing in a new conversation after account swap';
    case 'resumed':
      return 'Resumed';
    case 'cancelled':
      return `Cancelled by ${d.by || 'App'}`;
    case 'synced':
      return `Synced (${d.changed ?? 0} file(s) changed)`;
    default:
      return String(ev?.kind || 'event');
  }
}

function makeFieldGroup(labelText, controlEl, id) {
  const group = document.createElement('div');
  group.className = 'field-group';
  const label = document.createElement('label');
  label.className = 'field-label';
  label.textContent = labelText;
  if (id) {
    label.setAttribute('for', id);
    controlEl.id = id;
  }
  group.appendChild(label);
  group.appendChild(controlEl);
  return group;
}

function makeSwitchRow(title, desc, id, checked = false) {
  const row = document.createElement('label');
  row.className = 'rc-settings-row rc-settings-row-clickable';
  row.setAttribute('for', id);

  const copy = document.createElement('div');
  copy.className = 'rc-toggle-copy';
  const t = document.createElement('span');
  t.className = 'rc-toggle-title';
  t.textContent = title;
  const d = document.createElement('span');
  d.className = 'rc-toggle-desc';
  d.textContent = desc;
  copy.appendChild(t);
  copy.appendChild(d);

  const { wrap: switchWrap, input } = makeSwitchControl(id, checked, {
    ariaLabel: title
  });

  row.appendChild(copy);
  row.appendChild(switchWrap);
  return { row, input };
}

function openCreateEmployeeModal() {
  const employees = getState().workforceEmployees || [];
  let mode = 'blank';

  openFormModal({
    title: 'Create AI Employee',
    size: 'md',
    submitLabel: 'Create Employee',
    submittingLabel: 'Creating\u2026',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const seg = document.createElement('div');
      seg.className = 'rj-segment-group wf-mb-10';
      const blankBtn = document.createElement('button');
      blankBtn.type = 'button';
      blankBtn.className = 'rj-segment-btn is-active';
      blankBtn.setAttribute('data-wf-create-mode', 'blank');
      blankBtn.textContent = 'Blank';
      const adoptBtn = document.createElement('button');
      adoptBtn.type = 'button';
      adoptBtn.className = 'rj-segment-btn';
      adoptBtn.setAttribute('data-wf-create-mode', 'adopt');
      adoptBtn.textContent = 'Adopt from Account';
      seg.appendChild(blankBtn);
      seg.appendChild(adoptBtn);
      body.appendChild(seg);

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.placeholder = 'e.g. Scriptwriter';
      body.appendChild(makeFieldGroup('Name', nameInput, 'wfCreateName'));

      const handleInput = document.createElement('input');
      handleInput.type = 'text';
      handleInput.className = 'field-input';
      handleInput.placeholder = 'Optional lowercase handle (auto-generated if blank)';
      body.appendChild(makeFieldGroup('Handle', handleInput, 'wfCreateHandle'));

      const descInput = document.createElement('textarea');
      descInput.className = 'field-textarea wf-textarea-sm wf-textarea-no-resize';
      descInput.placeholder = 'Short role description';
      body.appendChild(makeFieldGroup('Description', descInput, 'wfCreateDesc'));

      const accGroup = document.createElement('div');
      accGroup.id = 'wfCreateAccountGroup';
      accGroup.hidden = true;
      const accSel = document.createElement('select');
      accSel.className = 'field-select rj-select';
      const loose = getUnattachedAccounts(employees);
      if (loose.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.disabled = true;
        opt.selected = true;
        opt.textContent = 'No unassigned accounts available';
        accSel.appendChild(opt);
      } else {
        let firstOpenId = '';
        const hasOpen = loose.some((a) => a.routeOpen);
        if (!hasOpen) {
          const ph = document.createElement('option');
          ph.value = '';
          ph.disabled = true;
          ph.selected = true;
          ph.textContent = 'No ready accounts (connect VPN/proxy)';
          accSel.appendChild(ph);
        }
        for (const a of loose) {
          const opt = document.createElement('option');
          opt.value = a.id;
          if (!a.routeOpen) {
            opt.disabled = true;
            opt.textContent = `${a.name} (Blocked - connect VPN/proxy)`;
          } else {
            opt.textContent = a.name;
            if (!firstOpenId) {
              firstOpenId = a.id;
            }
          }
          accSel.appendChild(opt);
        }
        accSel.value = firstOpenId;
      }
      accGroup.appendChild(makeFieldGroup('Source Account', accSel, 'wfCreateAccount'));
      body.appendChild(accGroup);

      const swapModeSel = document.createElement('select');
      swapModeSel.className = 'field-select rj-select';
      const mergeOpt = document.createElement('option');
      mergeOpt.value = 'merge';
      mergeOpt.textContent = 'Merge (preserve extra files on destination)';
      const cleanOpt = document.createElement('option');
      cleanOpt.value = 'clean';
      cleanOpt.textContent = 'Clean and replace';
      swapModeSel.appendChild(mergeOpt);
      swapModeSel.appendChild(cleanOpt);
      body.appendChild(makeFieldGroup('Default Swap Mode', swapModeSel, 'wfCreateSwapMode'));

      const autoWrap = document.createElement('div');
      autoWrap.className = 'rc-settings-panel';
      const { row: autoRow } = makeSwitchRow(
        'Auto-swap on account trouble',
        'Allow automatic swap suggestions when login or quota issues arise',
        'wfCreateAutoSwap',
        false
      );
      autoWrap.appendChild(autoRow);
      body.appendChild(autoWrap);

      const setMode = (nextMode) => {
        mode = nextMode;
        blankBtn.classList.toggle('is-active', mode === 'blank');
        adoptBtn.classList.toggle('is-active', mode === 'adopt');
        accGroup.hidden = mode !== 'adopt';
        ctx.setSubmittingLabel?.(mode === 'adopt' ? 'Adopting\u2026' : 'Creating\u2026');
      };
      blankBtn.addEventListener('click', () => setMode('blank'));
      adoptBtn.addEventListener('click', () => setMode('adopt'));

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const name = body.querySelector('#wfCreateName')?.value?.trim() || '';
      const handle = body.querySelector('#wfCreateHandle')?.value?.trim() || '';
      const description = body.querySelector('#wfCreateDesc')?.value?.trim() || '';
      const swapMode = body.querySelector('#wfCreateSwapMode')?.value || 'merge';
      const autoSwap = Boolean(body.querySelector('#wfCreateAutoSwap')?.checked);
      if (!name) {
        throw new Error('Enter an employee name.');
      }
      const payload = { name, description, swapMode, autoSwap };
      if (handle) payload.handle = handle;

      let created;
      if (mode === 'adopt') {
        const accountId = body.querySelector('#wfCreateAccount')?.value || '';
        if (!accountId) {
          throw new Error('Select an unassigned account to adopt from.');
        }
        const selectedAcc = getDeckAccounts().find((a) => a.id === accountId);
        if (selectedAcc && !selectedAcc.routeOpen) {
          throw new Error('Account route is blocked. Connect the VPN/proxy first.');
        }
        created = await workforceApi.createEmployeeFromAccount({ ...payload, accountId });
      } else {
        created = await workforceApi.createEmployee(payload);
      }
      showToast(`Created ${created.name}`, 'ok');
      await refreshWorkforceState({ employeeId: created.id });
    }
  });
}

function openSwapAccountModal(emp, presetToAccountId = null) {
  const employees = getState().workforceEmployees || [];
  const candidates = getUnattachedAccounts(employees, emp.id).filter((a) => a.id !== emp.accountId);
  const isAttach = !emp.accountId;

  openFormModal({
    title: `${isAttach ? 'Attach Account' : 'Swap Account'} - ${emp.name}`,
    size: 'md',
    submitLabel: isAttach ? 'Attach Account' : 'Start Verified Swap',
    submittingLabel: isAttach ? 'Attaching\u2026' : 'Swapping\u2026',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const desc = document.createElement('p');
      desc.className = 'field-hint wf-mb-10';
      desc.textContent = isAttach
        ? 'Back up the destination, transfer profile files, verify SHA-256 read-back, then attach the employee.'
        : 'Back up source and destination, transfer profile files, verify SHA-256 read-back, then attach the employee.';
      body.appendChild(desc);

      const toSel = document.createElement('select');
      toSel.className = 'field-select rj-select';
      if (candidates.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.disabled = true;
        opt.selected = true;
        opt.textContent = 'No available destination accounts';
        toSel.appendChild(opt);
      } else {
        let firstOpenId = '';
        const hasOpen = candidates.some((a) => a.routeOpen);
        if (!hasOpen) {
          const ph = document.createElement('option');
          ph.value = '';
          ph.disabled = true;
          ph.selected = true;
          ph.textContent = 'No ready accounts (connect VPN/proxy)';
          toSel.appendChild(ph);
        }
        for (const a of candidates) {
          const opt = document.createElement('option');
          opt.value = a.id;
          if (!a.routeOpen) {
            opt.disabled = true;
            opt.textContent = `${a.name} (Blocked - connect VPN/proxy)`;
          } else {
            opt.textContent = a.name;
            if (!firstOpenId) {
              firstOpenId = a.id;
            }
          }
          toSel.appendChild(opt);
        }
        if (
          presetToAccountId &&
          candidates.some((c) => c.id === presetToAccountId && c.routeOpen)
        ) {
          toSel.value = presetToAccountId;
        } else {
          toSel.value = firstOpenId;
        }
      }
      body.appendChild(makeFieldGroup('Destination Account', toSel, 'wfSwapDest'));

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select rj-select';
      const mergeOpt = document.createElement('option');
      mergeOpt.value = 'merge';
      mergeOpt.textContent = 'Merge';
      const cleanOpt = document.createElement('option');
      cleanOpt.value = 'clean';
      cleanOpt.textContent = 'Clean and replace';
      modeSel.appendChild(mergeOpt);
      modeSel.appendChild(cleanOpt);
      modeSel.value = emp.swapMode || 'merge';
      body.appendChild(makeFieldGroup('Transfer Mode', modeSel, 'wfSwapMode'));

      const previewBar = document.createElement('div');
      previewBar.className = 'wf-inline-actions';
      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn btn--sm';
      previewBtn.id = 'wfPreviewSwapBtn';
      previewBtn.textContent = 'Preview Swap';
      previewBtn.disabled = !toSel.value;
      toSel.addEventListener('change', () => {
        previewBtn.disabled = !toSel.value;
      });
      previewBar.appendChild(previewBtn);
      body.appendChild(previewBar);

      const previewBox = document.createElement('div');
      previewBox.id = 'wfSwapPreviewResult';
      previewBox.className = 'wf-preview-box';
      previewBox.hidden = true;
      body.appendChild(previewBox);

      previewBtn.addEventListener('click', async () => {
        const toAccountId = toSel.value;
        if (!toAccountId) return;
        previewBtn.disabled = true;
        previewBox.hidden = false;
        previewBox.textContent = 'Computing transfer plan\u2026';
        try {
          const plan = await workforceApi.previewSwap(emp.id, toAccountId, modeSel.value);
          if (ctx.isClosed()) return;
          previewBox.innerHTML = '';
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary wf-preview-metrics tabular-nums';
          const buildMetricChip = (label, value, tone = '') => {
            const chip = document.createElement('span');
            chip.className = tone ? `wf-metric-chip wf-metric-chip--${tone}` : 'wf-metric-chip';
            const lbl = document.createElement('span');
            lbl.className = 'wf-metric-label';
            lbl.textContent = label;
            const val = document.createElement('span');
            val.className = 'wf-metric-val';
            val.textContent = String(value);
            chip.appendChild(lbl);
            chip.appendChild(val);
            return chip;
          };
          summary.appendChild(
            buildMetricChip('Write', plan.written, plan.written > 0 ? 'accent' : '')
          );
          summary.appendChild(
            buildMetricChip('Delete', plan.deleted, plan.deleted > 0 ? 'err' : '')
          );
          summary.appendChild(
            buildMetricChip('Match', plan.matched, plan.matched > 0 ? 'ok' : '')
          );
          summary.appendChild(buildMetricChip('Keep', plan.kept));
          previewBox.appendChild(summary);
          if (Array.isArray(plan.deletePaths) && plan.deletePaths.length > 0) {
            const warn = document.createElement('div');
            warn.className = 'field-hint wf-text-err';
            warn.textContent = `Will delete: ${plan.deletePaths.slice(0, 8).join(', ')}${plan.deletePaths.length > 8 ? ` (+${plan.deletePaths.length - 8} more)` : ''}`;
            previewBox.appendChild(warn);
          }
        } catch (err) {
          if (!ctx.isClosed()) {
            previewBox.textContent = formatIpcError(err);
          }
        } finally {
          if (!ctx.isClosed()) {
            previewBtn.disabled = !toSel.value;
          }
        }
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const toAccountId = body.querySelector('#wfSwapDest')?.value || '';
      const mode = body.querySelector('#wfSwapMode')?.value || 'merge';
      if (!toAccountId) {
        throw new Error('Select a destination account.');
      }
      const selectedAcc = getDeckAccounts().find((a) => a.id === toAccountId);
      if (selectedAcc && !selectedAcc.routeOpen) {
        throw new Error('Account route is blocked. Connect the VPN/proxy first.');
      }
      const res = await workforceApi.swapAccount(emp.id, toAccountId, {
        mode,
        reason: presetToAccountId && emp.suggestion?.reason ? emp.suggestion.reason : 'manual'
      });
      showToast(
        res?.state === 'done'
          ? `Swapped ${emp.name} to ${res.toAlias}`
          : `Swap status: ${res?.state || 'updated'}`,
        res?.state === 'done' ? 'ok' : 'warn'
      );
      await refreshWorkforceState({ employeeId: emp.id });
    }
  });
}

function openDeleteEmployeeConfirm(emp) {
  openFormModal({
    title: `Delete ${emp.name}`,
    size: 'sm',
    submitLabel: 'Delete Permanently',
    submittingLabel: 'Deleting\u2026',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const copy = document.createElement('p');
      copy.className = 'field-hint wf-mb-10';
      copy.textContent = `Type "${emp.name}" to permanently delete this employee, snapshots, and local blobs.`;
      body.appendChild(copy);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'field-input';
      inp.placeholder = 'Type name to confirm';
      inp.setAttribute('autocomplete', 'off');
      body.appendChild(makeFieldGroup('Confirm Employee Name', inp, 'wfDeleteConfirmName'));
      ctx.submitBtn.className = 'btn btn--danger';
      ctx.submitBtn.disabled = true;
      inp.addEventListener('input', () => {
        ctx.submitBtn.disabled = inp.value !== emp.name;
      });
    },
    onSubmit: async (body) => {
      const typed = body.querySelector('#wfDeleteConfirmName')?.value || '';
      if (typed !== emp.name) {
        throw new Error('Type the exact employee name to confirm deletion.');
      }
      await workforceApi.deleteEmployee(emp.id, typed);
      showToast(`Deleted ${emp.name}`, 'info');
      clearEmployeeDrafts(emp.id);
      resetPaneFingerprints();
      setState({ workforceSelectedEmployeeId: null, workforceDetail: null, workforceEditorDirty: false });
      loadedEditorKey = null;
      loadedEditorSha = null;
      await refreshWorkforceState({ employeeId: null });
    }
  });
}

function openEmployeeOptionsModal(emp) {
  openFormModal({
    title: `Options - ${emp.name}`,
    size: 'md',
    submitLabel: 'Save Changes',
    submittingLabel: 'Saving\u2026',
    onOpenChange: overlayHook,
    renderFooterLeft: (left, close) => {
      if (emp.accountId) {
        const detachBtn = document.createElement('button');
        detachBtn.type = 'button';
        detachBtn.className = 'btn';
        detachBtn.id = 'wfDetachBtn';
        detachBtn.textContent = 'Detach Account';
        detachBtn.addEventListener('click', async () => {
          detachBtn.disabled = true;
          try {
            await workforceApi.detachEmployee(emp.id);
            showToast(`Detached account from ${emp.name}`, 'info');
            close({ immediate: true });
            await refreshWorkforceState({ employeeId: emp.id });
          } catch (err) {
            showToast(formatIpcError(err), 'err');
            detachBtn.disabled = false;
          }
        });
        left.appendChild(detachBtn);
      }
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--danger-quiet';
      delBtn.id = 'wfDeleteEmployeeBtn';
      delBtn.textContent = 'Delete Employee';
      delBtn.addEventListener('click', () => {
        close({ immediate: true });
        openDeleteEmployeeConfirm(emp);
      });
      left.appendChild(delBtn);
    },
    renderContent: (body) => {
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.value = emp.name || '';
      body.appendChild(makeFieldGroup('Name', nameInput, 'wfOptName'));

      const handleInput = document.createElement('input');
      handleInput.type = 'text';
      handleInput.className = 'field-input';
      handleInput.value = emp.handle || '';
      body.appendChild(makeFieldGroup('Handle', handleInput, 'wfOptHandle'));

      const descInput = document.createElement('textarea');
      descInput.className = 'field-textarea wf-textarea-sm wf-textarea-no-resize';
      descInput.value = emp.description || '';
      body.appendChild(makeFieldGroup('Description', descInput, 'wfOptDesc'));

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select rj-select';
      const mergeOpt = document.createElement('option');
      mergeOpt.value = 'merge';
      mergeOpt.textContent = 'Merge';
      const cleanOpt = document.createElement('option');
      cleanOpt.value = 'clean';
      cleanOpt.textContent = 'Clean and replace';
      modeSel.appendChild(mergeOpt);
      modeSel.appendChild(cleanOpt);
      modeSel.value = emp.swapMode || 'merge';
      body.appendChild(makeFieldGroup('Default Swap Mode', modeSel, 'wfOptSwapMode'));

      const autoWrap = document.createElement('div');
      autoWrap.className = 'rc-settings-panel';
      const { row: autoRow } = makeSwitchRow(
        'Auto-swap on account trouble',
        'Enable automatic account swap suggestions for login or quota limits',
        'wfOptAutoSwap',
        Boolean(emp.autoSwap)
      );
      autoWrap.appendChild(autoRow);
      body.appendChild(autoWrap);

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const patch = {
        name: body.querySelector('#wfOptName')?.value?.trim() || '',
        handle: body.querySelector('#wfOptHandle')?.value?.trim() || '',
        description: body.querySelector('#wfOptDesc')?.value?.trim() || '',
        swapMode: body.querySelector('#wfOptSwapMode')?.value || 'merge',
        autoSwap: Boolean(body.querySelector('#wfOptAutoSwap')?.checked)
      };
      await workforceApi.updateEmployee(emp.id, patch);
      showToast('Employee updated', 'ok');
      await refreshWorkforceState({ employeeId: emp.id });
    }
  });
}

function openFileEditorModal(emp, filePath, isNewSkill = false, opts = {}) {
  const readOnly = !isNewSkill && Boolean(opts.readOnly);
  openFormModal({
    title: isNewSkill ? 'New Skill' : `${readOnly ? 'View' : 'Edit'} ${filePath}`,
    size: 'lg',
    submitLabel: isNewSkill ? 'Create Skill' : 'Save File',
    submittingLabel: isNewSkill ? 'Creating\u2026' : 'Saving\u2026',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      if (readOnly) {
        ctx.setSubmitVisible?.(false);
        if (ctx.cancelBtn) {
          ctx.cancelBtn.textContent = 'Close';
        }
      }
      if (isNewSkill) {
        const slugInput = document.createElement('input');
        slugInput.type = 'text';
        slugInput.className = 'field-input';
        slugInput.placeholder = 'e.g. launch-hooks';
        body.appendChild(makeFieldGroup('Skill Folder Slug', slugInput, 'wfSkillSlug'));

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'field-input';
        nameInput.placeholder = 'e.g. Launch Hooks';
        body.appendChild(makeFieldGroup('Skill Name', nameInput, 'wfSkillName'));

        const descInput = document.createElement('input');
        descInput.type = 'text';
        descInput.className = 'field-input';
        descInput.placeholder = 'When and how to use this skill';
        body.appendChild(makeFieldGroup('Description', descInput, 'wfSkillDesc'));

        const contentEl = document.createElement('textarea');
        contentEl.className = 'field-textarea field-textarea--code wf-textarea-no-resize';
        contentEl.placeholder = 'Write skill instructions in Markdown';
        body.appendChild(makeFieldGroup('Instructions', contentEl, 'wfSkillBody'));
        return;
      }

      if (readOnly) {
        const note = document.createElement('p');
        note.className = 'field-hint';
        note.textContent = 'Read-only configuration file.';
        body.appendChild(note);
      }

      const contentEl = document.createElement('textarea');
      contentEl.className = readOnly
        ? 'field-textarea field-textarea--code wf-textarea-no-resize wf-readonly-viewer'
        : 'field-textarea field-textarea--code wf-textarea-no-resize';
      contentEl.id = 'wfModalFileText';
      contentEl.value = 'Loading\u2026';
      contentEl.disabled = !readOnly;
      if (readOnly) {
        contentEl.readOnly = true;
        contentEl.setAttribute('aria-readonly', 'true');
      }
      body.appendChild(contentEl);

      void workforceApi
        .readEmployeeFile(emp.id, filePath)
        .then((res) => {
          if (ctx.isClosed()) return;
          if (res?.exists === false) {
            contentEl.value = '';
            contentEl.placeholder = 'File not created yet';
            contentEl.disabled = false;
            return;
          }
          contentEl.value = decodeUtf8Base64(res.contentBase64);
          contentEl.disabled = false;
        })
        .catch((err) => {
          if (ctx.isClosed()) return;
          contentEl.value = '';
          contentEl.disabled = false;
          const clean = formatIpcError(err);
          if (!clean.toLowerCase().includes('not exist')) {
            showToast(clean, 'err');
          }
        });
    },
    onSubmit: readOnly
      ? undefined
      : async (body) => {
          if (isNewSkill) {
            const slug = String(body.querySelector('#wfSkillSlug')?.value || '')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, '-')
              .replace(/^-+|-+$/g, '');
            if (!slug) {
              throw new Error('Enter a valid lowercase skill folder slug.');
            }
            const skillName = body.querySelector('#wfSkillName')?.value?.trim() || slug;
            const skillDesc = body.querySelector('#wfSkillDesc')?.value?.trim() || '';
            const instructions = body.querySelector('#wfSkillBody')?.value || '';
            const md = `---\nname: ${skillName}\ndescription: ${skillDesc}\n---\n\n${instructions}\n`;
            const targetPath = `${SKILLS_DIR}/${slug}/SKILL.md`;
            await workforceApi.writeEmployeeFile(emp.id, targetPath, encodeUtf8Base64(md));
            showToast(`Created ${targetPath}`, 'ok');
          } else {
            const text = body.querySelector('#wfModalFileText')?.value ?? '';
            await workforceApi.writeEmployeeFile(emp.id, filePath, encodeUtf8Base64(text));
            setWorkforceDraft(emp.id, filePath, null);
            if (loadedEditorKey === getDraftKey(emp.id, filePath)) {
              loadedEditorKey = null;
            }
            showToast(`Saved ${filePath}`, 'ok');
          }
          await refreshWorkforceState({ employeeId: emp.id });
        }
  });
}

function renderEmployeeList(container, st) {
  if (!container) return;
  const employees = st.workforceEmployees || [];
  const q = String(st.workforceSearch || '').trim().toLowerCase();
  const filtered = q
    ? employees.filter(
        (e) =>
          String(e.name || '').toLowerCase().includes(q) ||
          String(e.handle || '').toLowerCase().includes(q) ||
          String(e.accountAlias || '').toLowerCase().includes(q)
      )
    : employees;

  const selectedId = st.workforceSelectedEmployeeId;
  const fp = JSON.stringify([
    selectedId,
    q,
    filtered.map((e) => [
      e.id,
      e.name,
      e.handle,
      e.status,
      e.syncError || '',
      e.accountAlias,
      e.syncedAt,
      e.currentTask?.code,
      e.currentTask?.state || '',
      e.progress?.kind,
      e.progress?.done,
      e.progress?.total,
      e.rev
    ])
  ]);
  if (container.getAttribute('data-wf-ready') === '1' && fp === lastEmployeeListFp) return;
  container.setAttribute('data-wf-ready', '1');
  lastEmployeeListFp = fp;

  const prevScrollTop = typeof container.scrollTop === 'number' ? container.scrollTop : 0;
  container.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent =
      employees.length === 0 ? 'No employees yet.' : 'No matching employees.';
    container.appendChild(empty);
    return;
  }

  for (const emp of filtered) {
    const meta = resolveEmployeeStatusMeta(emp);
    const row = document.createElement('div');
    row.className = 'wf-emp-row';
    if (emp.id === selectedId) {
      row.classList.add('is-active');
    }
    row.setAttribute('data-wf-emp-id', emp.id);
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    const top = document.createElement('div');
    top.className = 'wf-emp-top';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'wf-emp-name-wrap';
    const dot = document.createElement('span');
    dot.className = meta.dot;
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'wf-emp-name';
    name.textContent = emp.name;
    nameWrap.appendChild(dot);
    nameWrap.appendChild(name);

    const statusBadge = document.createElement('span');
    statusBadge.className = meta.badge;
    statusBadge.textContent = meta.label;
    top.appendChild(nameWrap);
    top.appendChild(statusBadge);

    const sub = document.createElement('div');
    sub.className = 'wf-emp-sub';
    const accLabel = emp.accountAlias || 'No account attached';
    const syncLabel = emp.syncedAt ? `Synced ${formatRelativeTime(emp.syncedAt)}` : 'Not synced';
    sub.textContent = emp.accountAlias ? `${accLabel} · ${syncLabel}` : accLabel;

    row.appendChild(top);
    row.appendChild(sub);

    if (emp.currentTask?.code || emp.progress) {
      const foot = document.createElement('div');
      foot.className = 'wf-emp-meta';
      if (emp.currentTask?.code) {
        const tBadge = document.createElement('span');
        tBadge.className = 'badge badge--accent tabular-nums';
        tBadge.textContent = emp.currentTask.code;
        foot.appendChild(tBadge);
      }
      if (emp.progress) {
        const pBadge = document.createElement('span');
        pBadge.className = 'badge badge--warn tabular-nums';
        const label = emp.progress.kind === 'swap' ? 'Swap' : 'Sync';
        pBadge.textContent = `${label} ${emp.progress.done}/${emp.progress.total}`;
        foot.appendChild(pBadge);
      }
      row.appendChild(foot);
    }

    const select = () => {
      if (getState().workforceSelectedEmployeeId === emp.id) return;
      const nextPath = MD_TAB_PATHS[getState().workforceTab] || '';
      const nextDirty = Boolean(nextPath && getWorkforceDraft(emp.id, nextPath)?.dirty);
      resetPaneFingerprints();
      memoryLogsExpanded = readMemoryLogsExpanded();
      detailFetchFailedForId = null;
      setState({
        workforceSelectedEmployeeId: emp.id,
        workforceDetail: null,
        workforceSelectedTaskCode: null,
        workforceTaskDetail: null,
        workforceEditorDirty: nextDirty
      });
      loadedEditorKey = null;
      loadedEditorSha = null;
      void refreshWorkforceState({ employeeId: emp.id });
    };
    row.addEventListener('click', select);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault?.();
        select();
      }
    });

    container.appendChild(row);
  }
  if (prevScrollTop > 0) {
    container.scrollTop = prevScrollTop;
  }
}

function renderTaskDetailPanel(container, detail) {
  if (!container) return;
  const codeKey = detail?.task?.code || '';
  const fp = JSON.stringify([
    codeKey,
    detail?.task?.state,
    detail?.task?.rev,
    detail?.task?.error,
    detail?.task?.updatedAt,
    (detail?.turns || []).map((t) => [
      t.no,
      t.state,
      t.message,
      t.error,
      t.answer?.text,
      (t.files || []).length
    ]),
    (detail?.events || []).map((ev) => [ev.id, ev.kind, ev.at])
  ]);
  if (container.getAttribute('data-wf-task-code') === codeKey && fp === lastTaskDetailFp) {
    return;
  }
  container.setAttribute('data-wf-task-code', codeKey);
  lastTaskDetailFp = fp;

  container.innerHTML = '';
  if (!detail?.task) {
    const empty = document.createElement('div');
    empty.className = 'wf-detail-placeholder';
    empty.textContent = 'Select a task to inspect turns, attached files, and timeline events.';
    container.appendChild(empty);
    return;
  }

  const task = detail.task;
  const meta = TASK_STATE_META[task.state] || TASK_STATE_META.queued;

  const head = document.createElement('div');
  head.className = 'wf-task-detail-head';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'wf-task-detail-title-wrap';
  const code = document.createElement('span');
  code.className = 'wf-task-code tabular-nums';
  code.textContent = task.code;
  const title = document.createElement('span');
  title.className = 'wf-task-detail-title';
  title.textContent = task.title;
  const badge = document.createElement('span');
  badge.className = meta.badge;
  badge.textContent = meta.label;
  titleWrap.appendChild(code);
  titleWrap.appendChild(title);
  titleWrap.appendChild(badge);
  head.appendChild(titleWrap);

  const actions = document.createElement('div');
  actions.className = 'wf-inline-actions';
  if (['queued', 'running', 'waiting_account'].includes(task.state)) {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn--sm btn--danger-quiet';
    cancelBtn.id = 'wfTaskCancelBtn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      try {
        await workforceApi.cancelTask(task.code);
        showToast(`Cancelled ${task.code}`, 'info');
        await refreshWorkforceState();
        await loadSelectedTaskDetail(task.code);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    actions.appendChild(cancelBtn);
  }
  if (task.state === 'failed' || task.state === 'cancelled') {
    const rerunBtn = document.createElement('button');
    rerunBtn.type = 'button';
    rerunBtn.className = 'btn btn--sm';
    rerunBtn.id = 'wfTaskRerunBtn';
    rerunBtn.textContent = 'Rerun';
    rerunBtn.addEventListener('click', async () => {
      rerunBtn.disabled = true;
      try {
        await workforceApi.rerunTask(task.code);
        showToast(`Queued rerun for ${task.code}`, 'ok');
        await refreshWorkforceState();
        await loadSelectedTaskDetail(task.code);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    actions.appendChild(rerunBtn);
  }
  if (['done', 'failed', 'cancelled'].includes(task.state)) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn--sm btn--danger-quiet';
    delBtn.id = 'wfTaskDeleteBtn';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      openConfirmModal({
        title: `Delete ${task.code}`,
        body: `Delete task "${task.title}" and its turn history?`,
        confirmLabel: 'Delete Task',
        submittingLabel: 'Deleting\u2026',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await workforceApi.deleteTask(task.code);
          showToast(`Deleted ${task.code}`, 'info');
          lastTaskDetailFp = '';
          setState({ workforceSelectedTaskCode: null, workforceTaskDetail: null });
          await refreshWorkforceState();
        }
      });
    });
    actions.appendChild(delBtn);
  }
  head.appendChild(actions);
  container.appendChild(head);

  if (task.error) {
    const errBox = document.createElement('div');
    errBox.className = 'field-error';
    errBox.textContent = task.error;
    container.appendChild(errBox);
  }

  const turnsWrap = document.createElement('div');
  turnsWrap.className = 'wf-turns-list';
  for (const turn of detail.turns || []) {
    const card = document.createElement('div');
    card.className = 'wf-turn-card';
    const turnHead = document.createElement('div');
    turnHead.className = 'wf-turn-head';
    const turnLabel = document.createElement('span');
    turnLabel.className = 'wf-turn-label';
    turnLabel.textContent = `Turn #${turn.no} (${turn.origin})`;
    const turnState = document.createElement('span');
    turnState.className = 'badge';
    turnState.textContent = turn.state;
    turnHead.appendChild(turnLabel);
    turnHead.appendChild(turnState);
    card.appendChild(turnHead);

    const promptText = document.createElement('div');
    promptText.className = 'wf-turn-prompt';
    promptText.textContent = turn.message;
    card.appendChild(promptText);

    if (turn.answer?.text) {
      const ans = document.createElement('div');
      ans.className = 'wf-turn-answer';
      ans.textContent = turn.answer.text;
      card.appendChild(ans);
      if (turn.answer.truncated) {
        const trunc = document.createElement('div');
        trunc.className = 'field-hint';
        trunc.textContent = 'Output was truncated to size limits.';
        card.appendChild(trunc);
      }
    }

    if (Array.isArray(turn.files) && turn.files.length > 0) {
      const filesRow = document.createElement('div');
      filesRow.className = 'wf-turn-files';
      for (const f of turn.files) {
        const chip = document.createElement('div');
        chip.className = 'wf-file-chip';
        const fname = document.createElement('span');
        fname.textContent = `${f.name} (${formatBytes(f.bytes)})`;
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn--ghost btn--sm';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', () => {
          void studioApi.openAssetFile(f.id).catch((err) => showToast(formatIpcError(err), 'err'));
        });
        const revBtn = document.createElement('button');
        revBtn.type = 'button';
        revBtn.className = 'btn btn--ghost btn--sm';
        revBtn.textContent = 'Reveal';
        revBtn.addEventListener('click', () => {
          try {
            void Promise.resolve(studioApi.openAssetFolder(f.id)).catch((err) =>
              showToast(formatIpcError(err), 'err')
            );
          } catch (err) {
            showToast(formatIpcError(err), 'err');
          }
        });
        chip.appendChild(fname);
        chip.appendChild(openBtn);
        chip.appendChild(revBtn);
        filesRow.appendChild(chip);
      }
      card.appendChild(filesRow);
    }

    if (turn.error) {
      const tErr = document.createElement('div');
      tErr.className = 'field-hint wf-text-err';
      tErr.textContent = turn.error;
      card.appendChild(tErr);
    }
    turnsWrap.appendChild(card);
  }
  container.appendChild(turnsWrap);

  if (task.state === 'done') {
    const replyBox = document.createElement('div');
    replyBox.className = 'wf-reply-bar';
    const replyInput = document.createElement('input');
    replyInput.type = 'text';
    replyInput.className = 'field-input';
    replyInput.id = 'wfTaskReplyInput';
    replyInput.placeholder = 'Send a follow-up reply';
    replyInput.setAttribute('aria-label', 'Follow-up reply');
    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'btn btn--accent-soft btn--sm';
    replyBtn.id = 'wfTaskReplyBtn';
    replyBtn.textContent = 'Reply';
    replyBtn.addEventListener('click', async () => {
      const msg = replyInput.value.trim();
      if (!msg) return;
      replyBtn.disabled = true;
      try {
        await workforceApi.replyTask(task.code, msg);
        replyInput.value = '';
        showToast(`Sent reply to ${task.code}`, 'ok');
        await refreshWorkforceState();
        await loadSelectedTaskDetail(task.code);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      } finally {
        replyBtn.disabled = false;
      }
    });
    replyBox.appendChild(replyInput);
    replyBox.appendChild(replyBtn);
    container.appendChild(replyBox);
  }

  if (Array.isArray(detail.events) && detail.events.length > 0) {
    const evWrap = document.createElement('div');
    evWrap.className = 'wf-events-list';
    const evTitle = document.createElement('div');
    evTitle.className = 'wf-section-label';
    evTitle.textContent = 'Timeline';
    evWrap.appendChild(evTitle);
    for (const ev of detail.events) {
      const line = document.createElement('div');
      line.className = 'wf-event-row';
      const txt = document.createElement('span');
      txt.textContent = formatEventLine(ev);
      const time = document.createElement('span');
      time.className = 'wf-event-time tabular-nums';
      time.textContent = formatRelativeTime(ev.at);
      line.appendChild(txt);
      line.appendChild(time);
      evWrap.appendChild(line);
    }
    container.appendChild(evWrap);
  }
}

function renderTaskList(container, st) {
  if (!container) return;
  const tasks = st.workforceTasks || [];
  const selectedCode = st.workforceSelectedTaskCode;
  const curEmpId = st.workforceSelectedEmployeeId || '';
  const fp = JSON.stringify([
    curEmpId,
    selectedCode,
    tasks.map((t) => [t.code, t.title, t.state, t.turnCount, t.updatedAt, t.rev])
  ]);
  if (container.getAttribute('data-wf-ready') === '1' && fp === lastTaskListFp) return;
  const sameEmployee = container.getAttribute('data-wf-emp-id') === curEmpId;
  const prevScrollTop =
    sameEmployee && typeof container.scrollTop === 'number' ? container.scrollTop : 0;
  container.setAttribute('data-wf-ready', '1');
  container.setAttribute('data-wf-emp-id', curEmpId);
  lastTaskListFp = fp;

  container.innerHTML = '';
  if (tasks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No tasks assigned yet. Use the brief composer below.';
    container.appendChild(empty);
    return;
  }

  for (const task of tasks) {
    const meta = TASK_STATE_META[task.state] || TASK_STATE_META.queued;
    const row = document.createElement('div');
    row.className = 'wf-task-row';
    if (task.code === selectedCode) {
      row.classList.add('is-active');
    }
    row.setAttribute('data-wf-task-code', task.code);
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    const mainGroup = document.createElement('div');
    mainGroup.className = 'wf-task-row-main';

    const code = document.createElement('span');
    code.className = 'wf-task-code tabular-nums';
    code.textContent = task.code;

    const title = document.createElement('span');
    title.className = 'wf-task-title';
    title.textContent = task.title;

    mainGroup.appendChild(code);
    mainGroup.appendChild(title);

    const metaGroup = document.createElement('div');
    metaGroup.className = 'wf-task-row-meta';

    const badge = document.createElement('span');
    badge.className = meta.badge;
    badge.textContent = meta.label;

    const time = document.createElement('span');
    time.className = 'wf-task-time tabular-nums';
    time.textContent = formatRelativeTime(task.updatedAt);

    metaGroup.appendChild(badge);
    metaGroup.appendChild(time);

    row.appendChild(mainGroup);
    row.appendChild(metaGroup);

    const open = () => {
      void loadSelectedTaskDetail(task.code);
      renderTaskList(container, getState());
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault?.();
        open();
      }
    });
    container.appendChild(row);
  }
  if (prevScrollTop > 0) {
    container.scrollTop = prevScrollTop;
  } else if (!sameEmployee && typeof container.scrollTop === 'number') {
    container.scrollTop = 0;
  }
}

async function ensureMarkdownLoaded(empId, filePath, detail = null, { force = false } = {}) {
  const key = getDraftKey(empId, filePath);
  const editor = activeRoot?.querySelector?.('#wfMarkdownEditor');
  const statusEl = activeRoot?.querySelector?.('#wfEditorStatus');
  if (!editor) return;

  const draft = getWorkforceDraft(empId, filePath);
  if (draft?.dirty && !force) {
    if (editor.value !== draft.content) {
      editor.value = draft.content;
    }
    loadedEditorKey = key;
    loadedEditorSha = draft.sha256 || null;
    if (statusEl) statusEl.textContent = 'Unsaved changes';
    if (!getState().workforceEditorDirty) {
      setState({ workforceEditorDirty: true });
    }
    return;
  }

  if ((loadedEditorKey === key && !force) || editorLoading) return;

  const hasDetail = Boolean(detail && detail.employee?.id === empId && Array.isArray(detail.files));
  if (!hasDetail && !force && detailFetchFailedForId !== empId) {
    if (statusEl) statusEl.textContent = 'Checking profile\u2026';
    return;
  }

  const fileEntry = hasDetail ? detail.files.find((f) => f.path === filePath) : null;
  if (hasDetail && !fileEntry && !force) {
    editor.value = '';
    loadedEditorKey = key;
    loadedEditorSha = null;
    if (statusEl) statusEl.textContent = 'File not created yet';
    return;
  }

  editorLoading = true;
  loadedEditorKey = key;
  if (statusEl) statusEl.textContent = 'Loading\u2026';
  try {
    const res = await workforceApi.readEmployeeFile(empId, filePath);
    if (getState().workforceSelectedEmployeeId !== empId || getWorkforceDraft(empId, filePath)?.dirty) {
      return;
    }
    if (res?.exists === false) {
      editor.value = '';
      loadedEditorSha = null;
      if (statusEl) statusEl.textContent = 'File not created yet';
      return;
    }
    editor.value = decodeUtf8Base64(res.contentBase64);
    loadedEditorSha = res.sha256 || fileEntry?.sha256 || null;
    if (statusEl) statusEl.textContent = `Loaded (${formatBytes(res.size)})`;
  } catch (err) {
    if (getState().workforceSelectedEmployeeId !== empId || getWorkforceDraft(empId, filePath)?.dirty) {
      return;
    }
    const msg = formatIpcError(err);
    if (msg.toLowerCase().includes('not exist') || msg.toLowerCase().includes('not found')) {
      editor.value = '';
      loadedEditorSha = null;
      if (statusEl) statusEl.textContent = 'File not created yet';
    } else {
      if (statusEl) statusEl.textContent = msg;
    }
  } finally {
    editorLoading = false;
  }
}

function buildProfileFileRow(emp, f) {
  const row = document.createElement('div');
  row.className = 'wf-item-card wf-item-card--compact';
  const info = document.createElement('div');
  info.className = 'wf-item-info';
  const pathEl = document.createElement('span');
  pathEl.className = 'wf-mono-path';
  pathEl.textContent = f.path;
  const meta = document.createElement('div');
  meta.className = 'wf-inline-actions';
  const grp = document.createElement('span');
  grp.className = 'badge';
  grp.textContent = f.group;
  const size = document.createElement('span');
  size.className = 'wf-item-meta tabular-nums';
  size.textContent = formatBytes(f.size);
  meta.appendChild(grp);
  meta.appendChild(size);
  info.appendChild(pathEl);
  info.appendChild(meta);
  row.appendChild(info);
  if (isEditableTextPath(f.path)) {
    const readOnly = isReadOnlyProfileFile(f);
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'btn btn--ghost btn--sm';
    if (readOnly) {
      actionBtn.innerHTML = `${ICONS.eye}<span>View</span>`;
      actionBtn.setAttribute('aria-label', `View ${f.path}`);
      actionBtn.addEventListener('click', () =>
        openFileEditorModal(emp, f.path, false, { readOnly: true })
      );
    } else {
      actionBtn.textContent = 'Edit';
      actionBtn.setAttribute('aria-label', `Edit ${f.path}`);
      actionBtn.addEventListener('click', () => openFileEditorModal(emp, f.path, false));
    }
    row.appendChild(actionBtn);
  }
  return row;
}

function renderSkillsPane(pane, emp, detail) {
  const fp = JSON.stringify([
    emp.id,
    Boolean(detail),
    (detail?.skills || []).map((s) => [s.dir, s.name, s.description, s.path, s.files]),
    (detail?.files || []).map((f) => [f.path, f.size, f.sha256, f.group, f.restorable]),
    memoryLogsExpanded
  ]);
  if (pane.getAttribute('data-wf-pane') === 'skills' && fp === lastSkillsFp) {
    return;
  }
  pane.setAttribute('data-wf-pane', 'skills');
  lastSkillsFp = fp;

  pane.innerHTML = '';

  const skillsSection = document.createElement('section');
  skillsSection.className = 'wf-section-block';
  skillsSection.setAttribute('data-wf-section', 'skills');

  const head = document.createElement('div');
  head.className = 'wf-pane-head';
  const title = document.createElement('h3');
  title.className = 'rc-settings-section-title';
  title.textContent = 'Skills';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn btn--accent-soft btn--sm';
  addBtn.id = 'wfNewSkillBtn';
  addBtn.innerHTML = `${ICONS.plus}<span>New Skill</span>`;
  addBtn.addEventListener('click', () => openFileEditorModal(emp, '', true));
  head.appendChild(title);
  head.appendChild(addBtn);
  skillsSection.appendChild(head);

  const skills = detail?.skills || [];
  const skillPaths = new Set(skills.map((s) => s.path));
  const allFiles = detail?.files || [];
  const extraCustomSkillFiles = allFiles.filter(
    (f) => isCustomSkillFile(f.path) && !skillPaths.has(f.path)
  );
  const nonSkillFiles = allFiles.filter(
    (f) => !isCustomSkillFile(f.path) && !skillPaths.has(f.path)
  );
  const dailyMemoryFiles = nonSkillFiles.filter((f) => isMemoryLogFile(f.path));
  const otherProfileFiles = nonSkillFiles.filter((f) => !isMemoryLogFile(f.path));

  const skillsList = document.createElement('div');
  skillsList.className = 'wf-card-list';
  if (skills.length === 0 && extraCustomSkillFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No skills installed in this employee profile.';
    skillsList.appendChild(empty);
  } else {
    for (const sk of skills) {
      const card = document.createElement('div');
      card.className = 'wf-item-card';
      const info = document.createElement('div');
      info.className = 'wf-item-info';
      const name = document.createElement('div');
      name.className = 'wf-item-title';
      name.textContent = sk.name;
      const meta = document.createElement('div');
      meta.className = 'wf-item-meta';
      meta.textContent = `${sk.dir} · ${sk.files} file(s)${sk.description ? ` · ${sk.description}` : ''}`;
      info.appendChild(name);
      info.appendChild(meta);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn--sm';
      editBtn.textContent = 'Edit SKILL.md';
      editBtn.addEventListener('click', () => openFileEditorModal(emp, sk.path, false));

      card.appendChild(info);
      card.appendChild(editBtn);
      skillsList.appendChild(card);
    }
    for (const cf of extraCustomSkillFiles) {
      skillsList.appendChild(buildProfileFileRow(emp, cf));
    }
  }
  skillsSection.appendChild(skillsList);
  pane.appendChild(skillsSection);

  const filesSection = document.createElement('section');
  filesSection.className = 'wf-section-block wf-mt-16';
  filesSection.setAttribute('data-wf-section', 'files');

  const filesTitle = document.createElement('h3');
  filesTitle.className = 'rc-settings-section-title wf-mb-10';
  filesTitle.textContent = `Files / Memory Logs (${nonSkillFiles.length})`;
  filesSection.appendChild(filesTitle);

  if (otherProfileFiles.length === 0 && dailyMemoryFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No additional profile files or memory logs.';
    filesSection.appendChild(empty);
  } else {
    if (otherProfileFiles.length > 0) {
      const filesList = document.createElement('div');
      filesList.className = 'wf-card-list';
      for (const f of otherProfileFiles) {
        filesList.appendChild(buildProfileFileRow(emp, f));
      }
      filesSection.appendChild(filesList);
    }

    if (dailyMemoryFiles.length > 0) {
      const details = document.createElement('details');
      details.className = 'wf-collapsible';
      details.id = 'wfMemoryLogsDetails';
      if (memoryLogsExpanded) {
        details.open = true;
      }
      details.addEventListener('toggle', () => {
        memoryLogsExpanded = Boolean(details.open);
        writeMemoryLogsExpanded(memoryLogsExpanded);
      });
      const summary = document.createElement('summary');
      summary.className = 'wf-collapsible-summary';
      summary.innerHTML = `${ICONS.chevronRight}<span class="wf-collapsible-title">Daily Memory Logs (${dailyMemoryFiles.length})</span>`;
      const logsList = document.createElement('div');
      logsList.className = 'wf-card-list wf-collapsible-body';
      for (const mf of dailyMemoryFiles) {
        logsList.appendChild(buildProfileFileRow(emp, mf));
      }
      details.appendChild(summary);
      details.appendChild(logsList);
      filesSection.appendChild(details);
    }
  }
  pane.appendChild(filesSection);
}

function renderBackupsPane(pane, emp, detail) {
  const fp = JSON.stringify([
    emp.id,
    Boolean(detail),
    (detail?.snapshots || []).map((s) => [
      s.id,
      s.reason,
      s.createdAt,
      s.accountAlias,
      s.fileCount,
      s.totalBytes
    ]),
    (detail?.swaps || []).map((sw) => [
      sw.id,
      sw.fromAlias,
      sw.toAlias,
      sw.mode,
      sw.state,
      sw.written,
      sw.deleted,
      sw.matched,
      sw.kept,
      sw.startedAt,
      sw.error,
      sw.errorPath,
      sw.undoneAt,
      sw.rev
    ])
  ]);
  if (pane.getAttribute('data-wf-pane') === 'backups' && fp === lastBackupsFp) {
    return;
  }
  pane.setAttribute('data-wf-pane', 'backups');
  lastBackupsFp = fp;

  pane.innerHTML = '';
  const snapLabel = document.createElement('div');
  snapLabel.className = 'wf-section-label';
  snapLabel.textContent = `Snapshots (${(detail?.snapshots || []).length})`;
  pane.appendChild(snapLabel);

  const snapList = document.createElement('div');
  snapList.className = 'wf-card-list';
  const snaps = detail?.snapshots || [];
  if (snaps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No snapshots recorded yet.';
    snapList.appendChild(empty);
  } else {
    for (const snap of snaps) {
      const card = document.createElement('div');
      card.className = 'wf-item-card';
      const info = document.createElement('div');
      info.className = 'wf-item-info';
      const title = document.createElement('div');
      title.className = 'wf-item-title';
      title.textContent = snap.reason;
      const meta = document.createElement('div');
      meta.className = 'wf-item-meta tabular-nums';
      meta.textContent = `${formatTimestamp(snap.createdAt)} · ${snap.accountAlias || 'Local'} · ${snap.fileCount} file(s) · ${formatBytes(snap.totalBytes)}`;
      info.appendChild(title);
      info.appendChild(meta);

      const acts = document.createElement('div');
      acts.className = 'wf-inline-actions';
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn btn--sm';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', () => {
        openConfirmModal({
          title: 'Restore Snapshot',
          body: `Restore "${snap.reason}" (${snap.fileCount} files) to ${emp.name}?`,
          confirmLabel: 'Restore',
          submittingLabel: 'Restoring\u2026',
          onOpenChange: overlayHook,
          onConfirm: async () => {
            await workforceApi.restoreSnapshot(emp.id, snap.id);
            showToast('Snapshot restored', 'ok');
            clearEmployeeDrafts(emp.id);
            loadedEditorKey = null;
            loadedEditorSha = null;
            lastSkillsFp = '';
            lastBackupsFp = '';
            await refreshWorkforceState({ employeeId: emp.id });
          }
        });
      });
      const expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'btn btn--ghost btn--sm';
      expBtn.textContent = 'Export ZIP';
      expBtn.addEventListener('click', async () => {
        try {
          const exported = await workforceApi.exportZip(emp.id, snap.id);
          triggerZipDownload(exported.fileName, exported.zipBase64);
          showToast(`Exported ${exported.fileName}`, 'ok');
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        }
      });
      acts.appendChild(restoreBtn);
      acts.appendChild(expBtn);
      card.appendChild(info);
      card.appendChild(acts);
      snapList.appendChild(card);
    }
  }
  pane.appendChild(snapList);

  const swapLabel = document.createElement('div');
  swapLabel.className = 'wf-section-label wf-mt-16';
  swapLabel.textContent = `Swap History (${(detail?.swaps || []).length})`;
  pane.appendChild(swapLabel);

  const swapList = document.createElement('div');
  swapList.className = 'wf-card-list';
  const swaps = detail?.swaps || [];
  if (swaps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No account swaps yet.';
    swapList.appendChild(empty);
  } else {
    for (const sw of swaps) {
      const metaState = SWAP_STATE_META[sw.state] || SWAP_STATE_META.done;
      const card = document.createElement('div');
      card.className = 'wf-item-card';
      const info = document.createElement('div');
      info.className = 'wf-item-info';
      const title = document.createElement('div');
      title.className = 'wf-inline-actions';
      const routeText = document.createElement('span');
      routeText.className = 'wf-item-title';
      routeText.textContent = `${sw.fromAlias || 'Unbound'} -> ${sw.toAlias}`;
      const badge = document.createElement('span');
      badge.className = metaState.badge;
      badge.textContent = metaState.label;
      const modeBadge = document.createElement('span');
      modeBadge.className = 'badge';
      modeBadge.textContent = sw.mode;
      title.appendChild(routeText);
      title.appendChild(badge);
      title.appendChild(modeBadge);

      const sub = document.createElement('div');
      sub.className = 'wf-item-meta tabular-nums';
      sub.textContent = `${formatTimestamp(sw.startedAt)} · W:${sw.written} D:${sw.deleted} M:${sw.matched} K:${sw.kept}`;
      info.appendChild(title);
      info.appendChild(sub);

      if (sw.error) {
        const errLine = document.createElement('div');
        errLine.className = 'field-hint wf-text-err';
        errLine.textContent = `${sw.error}${sw.errorPath ? ` (${sw.errorPath})` : ''}`;
        info.appendChild(errLine);
      }

      const acts = document.createElement('div');
      acts.className = 'wf-inline-actions';
      if (sw.state === 'failed') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn btn--sm';
        retryBtn.textContent = 'Retry Swap';
        retryBtn.addEventListener('click', async () => {
          retryBtn.disabled = true;
          try {
            await workforceApi.retrySwap(sw.id);
            showToast('Swap retried', 'ok');
            await refreshWorkforceState({ employeeId: emp.id });
          } catch (err) {
            showToast(formatIpcError(err), 'err');
          } finally {
            retryBtn.disabled = false;
          }
        });
        acts.appendChild(retryBtn);
      }
      if (sw.state === 'failed' && !sw.undoneAt && Boolean(sw.destSnapshotId)) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'btn btn--ghost btn--sm';
        undoBtn.textContent = 'Undo Swap';
        undoBtn.addEventListener('click', () => {
          openConfirmModal({
            title: 'Undo Account Swap',
            body: `Revert swap to ${sw.toAlias}? External edits made after the swap are preserved.`,
            confirmLabel: 'Undo Swap',
            submittingLabel: 'Undoing\u2026',
            onOpenChange: overlayHook,
            onConfirm: async () => {
              await workforceApi.undoSwap(sw.id);
              showToast('Swap undone', 'info');
              await refreshWorkforceState({ employeeId: emp.id });
            }
          });
        });
        acts.appendChild(undoBtn);
      }

      card.appendChild(info);
      card.appendChild(acts);
      swapList.appendChild(card);
    }
  }
  pane.appendChild(swapList);
}

function renderMainHeader(headerEl, emp) {
  if (!headerEl) return;
  const isSyncing = syncingEmployeeIds.has(emp.id) || emp.status === 'syncing';
  const isUnbound = !emp.accountId;
  const fp = JSON.stringify([
    emp.id,
    emp.name,
    emp.handle,
    emp.description,
    emp.accountId,
    emp.accountAlias,
    emp.status,
    isSyncing
  ]);
  if (headerEl.getAttribute('data-wf-emp-id') === emp.id && fp === lastHeaderFp) {
    return;
  }
  headerEl.setAttribute('data-wf-emp-id', emp.id);
  lastHeaderFp = fp;

  const accountSummary = emp.accountAlias ? `Attached: ${emp.accountAlias}` : 'Unbound';
  headerEl.setAttribute('aria-label', `${emp.name} (${accountSummary})`);
  headerEl.removeAttribute('title');

  let right = headerEl.querySelector('#wfHeaderActions');
  if (!right) {
    right = document.createElement('div');
    right.id = 'wfHeaderActions';
    right.className = 'wf-header-actions';
    headerEl.appendChild(right);
  }
  right.innerHTML = '';

  if (isUnbound) {
    const accPill = document.createElement('span');
    accPill.className = 'wf-topbar-meta';
    accPill.id = 'wfHeaderAccount';
    accPill.textContent = 'No account attached';
    right.appendChild(accPill);
  }

  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.className = isSyncing ? 'btn btn--sm is-submitting' : 'btn btn--sm';
  syncBtn.id = 'wfSyncBtn';
  if (isSyncing) {
    syncBtn.setAttribute('aria-busy', 'true');
    syncBtn.innerHTML = `<span class="rc-btn-spinner" aria-hidden="true">${ICONS.loader}</span><span class="rc-btn-label">Syncing\u2026</span>`;
  } else {
    syncBtn.innerHTML = `${ICONS.reload}<span>Sync</span>`;
  }
  syncBtn.disabled = isUnbound || isSyncing || emp.status === 'swapping';
  if (isUnbound) {
    syncBtn.title = 'Attach an account first';
    syncBtn.setAttribute('data-tooltip-disabled', 'true');
  } else {
    syncBtn.removeAttribute('title');
    syncBtn.removeAttribute('data-tooltip-disabled');
  }
  syncBtn.addEventListener('click', async () => {
    syncingEmployeeIds.add(emp.id);
    syncBtn.disabled = true;
    syncBtn.classList.add('is-submitting');
    syncBtn.setAttribute('aria-busy', 'true');
    syncBtn.innerHTML = `<span class="rc-btn-spinner" aria-hidden="true">${ICONS.loader}</span><span class="rc-btn-label">Syncing\u2026</span>`;
    try {
      const r = await workforceApi.syncEmployee(emp.id);
      showToast(formatSyncToast(r.files, r.changedFiles), 'ok');
      const activePath = MD_TAB_PATHS[getState().workforceTab] || '';
      if (!activePath || !getWorkforceDraft(emp.id, activePath)?.dirty) {
        loadedEditorKey = null;
      }
      await refreshWorkforceState({ employeeId: emp.id });
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      syncingEmployeeIds.delete(emp.id);
      lastHeaderFp = '';
      const latest = (getState().workforceEmployees || []).find((e) => e.id === emp.id) || emp;
      const curHeader = activeRoot?.querySelector?.('#wfHeader');
      if (curHeader && getState().workforceSelectedEmployeeId === emp.id) {
        renderMainHeader(curHeader, latest);
      }
    }
  });

  const swapBtn = document.createElement('button');
  swapBtn.type = 'button';
  swapBtn.className = 'btn btn--accent-soft btn--sm';
  swapBtn.id = 'wfSwapBtn';
  const swapLabel = isUnbound ? `Attach account to ${emp.name}` : `Swap account for ${emp.name}`;
  swapBtn.setAttribute('aria-label', swapLabel);
  swapBtn.innerHTML = `${ICONS.swap}<span>${isUnbound ? 'Attach' : 'Swap'}</span>`;
  swapBtn.addEventListener('click', () => openSwapAccountModal(emp));

  const expBtn = document.createElement('button');
  expBtn.type = 'button';
  expBtn.className = 'btn btn--sm';
  expBtn.id = 'wfExportZipBtn';
  expBtn.setAttribute('aria-label', `Export ZIP for ${emp.name}`);
  expBtn.innerHTML = `${ICONS.download}<span>Export</span>`;
  expBtn.addEventListener('click', async () => {
    try {
      const exported = await workforceApi.exportZip(emp.id);
      triggerZipDownload(exported.fileName, exported.zipBase64);
      showToast(`Exported ${exported.fileName}`, 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  });

  const optBtn = document.createElement('button');
  optBtn.type = 'button';
  optBtn.className = 'btn btn--icon';
  optBtn.id = 'wfOptionsBtn';
  optBtn.title = `Employee options for ${emp.name} (rename, delete, account)`;
  optBtn.setAttribute('aria-label', `Employee options for ${emp.name}`);
  optBtn.innerHTML = ICONS.sliders;
  optBtn.addEventListener('click', () => openEmployeeOptionsModal(emp));

  right.appendChild(syncBtn);
  right.appendChild(swapBtn);
  right.appendChild(expBtn);
  right.appendChild(optBtn);
}

function syncAssignTaskState(tasksWrap, emp) {
  if (!tasksWrap) return;
  const assignBtn = tasksWrap.querySelector('#wfAssignTaskBtn');
  if (!assignBtn) return;
  if (assignBtn.dataset?.submitting === '1') {
    assignBtn.disabled = true;
    return;
  }
  const promptEl = tasksWrap.querySelector('#wfTaskPrompt');
  const isUnbound = !emp?.accountId;
  const hasBrief = String(promptEl?.value || '').trim().length > 0;
  if (!isUnbound && hasBrief) {
    assignBtn.disabled = false;
    assignBtn.removeAttribute('title');
    assignBtn.removeAttribute('data-tooltip-disabled');
    return;
  }
  assignBtn.disabled = true;
  assignBtn.setAttribute('data-tooltip-disabled', 'true');
  if (isUnbound && !hasBrief) {
    assignBtn.title = 'Attach an account and enter a task brief first.';
  } else if (isUnbound) {
    assignBtn.title = 'Attach an account first.';
  } else {
    assignBtn.title = 'Enter a task brief to assign.';
  }
}

function renderActiveTabContent(root, emp, detail, st) {
  const pane = root.querySelector('#wfTabBody');
  if (!pane) return;
  const tab = st.workforceTab || 'tasks';

  for (const btn of root.querySelectorAll('[data-wf-tab]')) {
    const isActive = btn.getAttribute('data-wf-tab') === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    btn.setAttribute('tabindex', isActive ? '0' : '-1');
  }
  pane.setAttribute('aria-labelledby', `wfTab_${tab}`);

  if (tab === 'tasks') {
    let tasksWrap = pane.querySelector('#wfTasksPane');
    if (!tasksWrap) {
      pane.setAttribute('data-wf-pane', 'tasks');
      pane.innerHTML = '';
      tasksWrap = document.createElement('div');
      tasksWrap.id = 'wfTasksPane';
      tasksWrap.className = 'wf-tasks-pane';

      const split = document.createElement('div');
      split.className = 'wf-tasks-split';
      const listCol = document.createElement('div');
      listCol.id = 'wfTaskList';
      listCol.className = 'wf-task-list';
      const detailCol = document.createElement('div');
      detailCol.id = 'wfTaskDetail';
      detailCol.className = 'wf-task-detail';
      split.appendChild(listCol);
      split.appendChild(detailCol);
      tasksWrap.appendChild(split);

      const composer = document.createElement('div');
      composer.className = 'wf-composer';

      const headRow = document.createElement('div');
      headRow.className = 'wf-composer-head';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.id = 'wfTaskTitle';
      titleInput.className = 'field-input wf-composer-title';
      titleInput.placeholder = 'Optional task title';
      titleInput.setAttribute('aria-label', 'Task title (optional)');

      const autoLabel = document.createElement('label');
      autoLabel.className = 'wf-auto-toggle';
      autoLabel.setAttribute('for', 'wfTaskAutonomous');
      autoLabel.title = 'Lets the employee complete up to 6 follow-up steps automatically without waiting for approval.';
      const { wrap: autoSwitchWrap, input: autoCheck } = makeSwitchControl(
        'wfTaskAutonomous',
        false,
        { ariaLabel: 'Autonomous (max 6 follow-up steps)' }
      );
      const autoText = document.createElement('span');
      autoText.textContent = 'Autonomous (max 6)';
      autoLabel.appendChild(autoSwitchWrap);
      autoLabel.appendChild(autoText);
      headRow.appendChild(titleInput);
      headRow.appendChild(autoLabel);

      const promptInput = document.createElement('textarea');
      promptInput.id = 'wfTaskPrompt';
      promptInput.className = 'field-textarea wf-composer-input wf-textarea-no-resize';
      promptInput.rows = 3;
      promptInput.placeholder = `Brief ${emp.name}`;
      promptInput.setAttribute('aria-label', `Task prompt for ${emp.name}`);

      const footRow = document.createElement('div');
      footRow.className = 'wf-composer-foot';
      const hintEl = document.createElement('span');
      hintEl.className = 'studio-submit-hint field-hint';
      hintEl.innerHTML = '<kbd class="keycap">Ctrl</kbd>+<kbd class="keycap">Enter</kbd> to assign';

      const assignBtn = document.createElement('button');
      assignBtn.type = 'button';
      assignBtn.id = 'wfAssignTaskBtn';
      assignBtn.className = 'btn btn--primary btn--sm';
      assignBtn.innerHTML = `${ICONS.send}<span>Assign</span>`;

      const submitAssignTask = async () => {
        if (assignBtn.disabled) return;
        const prompt = promptInput.value.trim();
        if (!prompt) {
          showToast('Enter a task prompt.', 'warn');
          return;
        }
        assignBtn.dataset.submitting = '1';
        assignBtn.disabled = true;
        try {
          const created = await workforceApi.assignTask({
            employee: getState().workforceSelectedEmployeeId,
            prompt,
            title: titleInput.value.trim() || undefined,
            autonomous: Boolean(autoCheck.checked)
          });
          promptInput.value = '';
          titleInput.value = '';
          showToast(`Assigned ${created.code}`, 'ok');
          await refreshWorkforceState();
          await loadSelectedTaskDetail(created.code);
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          assignBtn.dataset.submitting = '';
          const curEmp =
            (getState().workforceEmployees || []).find(
              (e) => e.id === getState().workforceSelectedEmployeeId
            ) || emp;
          syncAssignTaskState(tasksWrap, curEmp);
        }
      };

      assignBtn.addEventListener('click', () => {
        void submitAssignTask();
      });
      promptInput.addEventListener('input', () => {
        const curEmp =
          (getState().workforceEmployees || []).find(
            (e) => e.id === getState().workforceSelectedEmployeeId
          ) || emp;
        syncAssignTaskState(tasksWrap, curEmp);
      });
      promptInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault?.();
          void submitAssignTask();
        }
      });

      footRow.appendChild(hintEl);
      footRow.appendChild(assignBtn);
      composer.appendChild(headRow);
      composer.appendChild(promptInput);
      composer.appendChild(footRow);
      tasksWrap.appendChild(composer);
      pane.appendChild(tasksWrap);
    }
    const promptEl = tasksWrap.querySelector('#wfTaskPrompt');
    if (promptEl) {
      promptEl.placeholder = `Brief ${emp.name}`;
      promptEl.setAttribute('aria-label', `Task prompt for ${emp.name}`);
    }
    syncAssignTaskState(tasksWrap, emp);
    renderTaskList(tasksWrap.querySelector('#wfTaskList'), st);
    renderTaskDetailPanel(tasksWrap.querySelector('#wfTaskDetail'), st.workforceTaskDetail);
    return;
  }

  const mdPath = MD_TAB_PATHS[tab];
  if (mdPath) {
    const draft = getWorkforceDraft(emp.id, mdPath);
    let wrap = pane.querySelector('#wfEditorWrap');
    if (
      !wrap ||
      wrap.getAttribute('data-wf-file') !== mdPath ||
      wrap.getAttribute('data-wf-emp-id') !== emp.id
    ) {
      if (draft?.dirty && wrap && wrap.getAttribute('data-wf-emp-id') === emp.id && wrap.getAttribute('data-wf-file') === mdPath) {
        return;
      }
      pane.setAttribute('data-wf-pane', tab);
      pane.innerHTML = '';
      wrap = document.createElement('div');
      wrap.id = 'wfEditorWrap';
      wrap.className = 'wf-editor-wrap';
      wrap.setAttribute('data-wf-file', mdPath);
      wrap.setAttribute('data-wf-emp-id', emp.id);

      const bar = document.createElement('div');
      bar.className = 'wf-pane-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'wf-inline-actions';
      const fname = document.createElement('span');
      fname.className = 'wf-mono-path';
      fname.textContent = mdPath;
      const statusEl = document.createElement('span');
      statusEl.id = 'wfEditorStatus';
      statusEl.className = 'field-hint';
      statusEl.textContent = '';
      titleWrap.appendChild(fname);
      titleWrap.appendChild(statusEl);

      const actions = document.createElement('div');
      actions.className = 'wf-inline-actions';
      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'btn btn--sm';
      reloadBtn.id = 'wfEditorReloadBtn';
      reloadBtn.textContent = 'Reload';
      reloadBtn.addEventListener('click', () => {
        const doReload = () => {
          setWorkforceDraft(emp.id, mdPath, null);
          loadedEditorKey = null;
          loadedEditorSha = null;
          void ensureMarkdownLoaded(emp.id, mdPath, getState().workforceDetail, { force: true });
        };
        if (getWorkforceDraft(emp.id, mdPath)?.dirty || getState().workforceEditorDirty) {
          openConfirmModal({
            title: 'Discard Unsaved Changes',
            body: `Reload ${mdPath} from the profile and discard your unsaved edits?`,
            confirmLabel: 'Discard & Reload',
            danger: true,
            onOpenChange: overlayHook,
            onConfirm: doReload
          });
          return;
        }
        doReload();
      });
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn--primary btn--sm';
      saveBtn.id = 'wfEditorSaveBtn';
      saveBtn.textContent = 'Save to Profile';
      saveBtn.addEventListener('click', async () => {
        const curEditor = wrap.querySelector('#wfMarkdownEditor');
        if (!curEditor) return;
        const activeEmpId = getState().workforceSelectedEmployeeId;
        saveBtn.disabled = true;
        try {
          const writeRes = await workforceApi.writeEmployeeFile(
            activeEmpId,
            mdPath,
            encodeUtf8Base64(curEditor.value)
          );
          loadedEditorSha = writeRes?.sha256 || loadedEditorSha;
          setWorkforceDraft(activeEmpId, mdPath, null);
          if (statusEl) statusEl.textContent = 'Saved';
          showToast(`Saved ${mdPath}`, 'ok');
          await refreshWorkforceState({ employeeId: activeEmpId });
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          saveBtn.disabled = false;
        }
      });
      actions.appendChild(reloadBtn);
      actions.appendChild(saveBtn);
      bar.appendChild(titleWrap);
      bar.appendChild(actions);

      const editor = document.createElement('textarea');
      editor.id = 'wfMarkdownEditor';
      editor.className = 'field-textarea wf-markdown-editor wf-textarea-no-resize';
      editor.placeholder = `Write ${mdPath} in Markdown`;
      editor.setAttribute('aria-label', `Markdown editor for ${mdPath}`);
      editor.addEventListener('input', () => {
        setWorkforceDraft(emp.id, mdPath, {
          content: editor.value,
          dirty: true,
          sha256: loadedEditorSha
        });
        const sEl = wrap.querySelector('#wfEditorStatus');
        if (sEl) sEl.textContent = 'Unsaved changes';
      });

      wrap.appendChild(bar);
      wrap.appendChild(editor);
      pane.appendChild(wrap);
      loadedEditorKey = null;
    }
    void ensureMarkdownLoaded(emp.id, mdPath, detail);
    return;
  }

  if (tab === 'skills') {
    renderSkillsPane(pane, emp, detail);
    return;
  }

  if (tab === 'backups') {
    renderBackupsPane(pane, emp, detail);
  }
}

export function patchWorkforceLive(state = getState()) {
  if (!activeRoot) return false;
  const employees = state.workforceEmployees || [];
  const countEl = activeRoot.querySelector('#wfEmployeeCount');
  if (countEl) {
    countEl.textContent = `EMPLOYEES (${employees.length})`;
  }
  const searchEl = activeRoot.querySelector('#wfSearchInput');
  if (searchEl) {
    searchEl.disabled = employees.length === 0;
    if (employees.length === 0) {
      searchEl.title = 'Create or import an employee to search';
    } else {
      searchEl.removeAttribute('title');
    }
  }
  renderEmployeeList(activeRoot.querySelector('#wfEmployeeList'), state);

  const mainEl = activeRoot.querySelector('#wfMain');
  if (!mainEl) return false;

  const selected = employees.find((e) => e.id === state.workforceSelectedEmployeeId) || null;
  if (!selected) {
    const emptyKey = employees.length === 0 ? 'empty' : 'pick';
    if (mainEl.getAttribute('data-wf-empty') === emptyKey) {
      return true;
    }
    resetPaneFingerprints();
    mainEl.setAttribute('data-wf-empty', emptyKey);
    mainEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'wf-empty-stage';
    const card = document.createElement('div');
    card.className = 'card empty-state';
    const head = document.createElement('h2');
    head.className = 'page-title';
    head.textContent = employees.length === 0 ? 'Create your first AI employee' : 'Select an employee';
    const copy = document.createElement('p');
    copy.className = 'vp-card-copy';
    copy.textContent =
      employees.length === 0
        ? 'Store Identity, Soul, Memory, and skills locally with SHA-256 snapshots and verified account swaps.'
        : 'Choose an employee on the left to manage tasks, profile markdown, skills, and snapshots.';
    card.appendChild(head);
    card.appendChild(copy);
    if (employees.length === 0) {
      const actions = document.createElement('div');
      actions.className = 'vp-card-actions';
      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'btn btn--primary';
      createBtn.id = 'wfEmptyCreateBtn';
      createBtn.textContent = 'Create Employee';
      createBtn.addEventListener('click', openCreateEmployeeModal);
      actions.appendChild(createBtn);
      card.appendChild(actions);

      const hint = document.createElement('p');
      hint.className = 'field-hint';
      hint.textContent = 'Have a backup ZIP? Use Import in the sidebar header.';
      card.appendChild(hint);
    }
    empty.appendChild(card);
    mainEl.appendChild(empty);
    return true;
  }

  mainEl.removeAttribute('data-wf-empty');
  let shell = mainEl.querySelector('#wfDetailShell');
  if (!shell) {
    resetPaneFingerprints();
    mainEl.innerHTML = '';
    shell = document.createElement('div');
    shell.id = 'wfDetailShell';
    shell.className = 'wf-detail-shell';

    const header = document.createElement('div');
    header.id = 'wfHeader';
    header.className = 'wf-topbar';

    const tabBar = document.createElement('div');
    tabBar.className = 'rc-settings-tabs wf-tabs';
    tabBar.setAttribute('role', 'tablist');
    tabBar.setAttribute('aria-label', 'Employee workspace sections');
    const tabs = [
      ['tasks', 'Tasks'],
      ['identity', 'Identity'],
      ['soul', 'Soul'],
      ['memory', 'Memory'],
      ['skills', 'Skills'],
      ['backups', 'Backups']
    ];
    const wfTabBtns = [];
    for (const [id, label] of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `wfTab_${id}`;
      btn.className = 'rc-settings-tab-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-wf-tab', id);
      btn.setAttribute('aria-controls', 'wfTabBody');
      btn.textContent = label;
      btn.addEventListener('keydown', (event) => {
        const idx = wfTabBtns.indexOf(btn);
        if (idx === -1) return;
        let nextIdx = -1;
        if (event.key === 'ArrowRight') nextIdx = (idx + 1) % wfTabBtns.length;
        else if (event.key === 'ArrowLeft')
          nextIdx = (idx - 1 + wfTabBtns.length) % wfTabBtns.length;
        else if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = wfTabBtns.length - 1;
        if (nextIdx !== -1) {
          event.preventDefault?.();
          wfTabBtns[nextIdx]?.focus?.();
          wfTabBtns[nextIdx]?.click?.();
        }
      });
      btn.addEventListener('click', () => {
        const cur = getState();
        if (cur.workforceTab === id) return;
        const curEmpId = cur.workforceSelectedEmployeeId;
        const curPath = MD_TAB_PATHS[cur.workforceTab] || '';
        const doSwitch = () => {
          if (curEmpId && curPath) {
            setWorkforceDraft(curEmpId, curPath, null);
          }
          setState({ workforceTab: id, workforceEditorDirty: false });
          loadedEditorKey = null;
          loadedEditorSha = null;
          if (activeRoot) {
            patchWorkforceLive(getState());
          }
        };
        if (cur.workforceEditorDirty) {
          openConfirmModal({
            title: 'Discard Unsaved Changes',
            body: 'You have unsaved edits in the markdown editor. Discard them and switch tabs?',
            confirmLabel: 'Discard & Switch',
            danger: true,
            onOpenChange: overlayHook,
            onConfirm: doSwitch
          });
          return;
        }
        doSwitch();
      });
      wfTabBtns.push(btn);
      tabBar.appendChild(btn);
    }
    header.appendChild(tabBar);

    const headerActions = document.createElement('div');
    headerActions.id = 'wfHeaderActions';
    headerActions.className = 'wf-header-actions';
    header.appendChild(headerActions);

    shell.appendChild(header);

    const banner = document.createElement('div');
    banner.id = 'wfAlertBanner';
    banner.className = 'notice-banner wf-alert-banner';
    banner.hidden = true;
    shell.appendChild(banner);

    const body = document.createElement('div');
    body.id = 'wfTabBody';
    body.className = 'wf-tab-body';
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', `wfTab_${state.workforceTab || 'tasks'}`);
    shell.appendChild(body);
    mainEl.appendChild(shell);
  }

  renderMainHeader(shell.querySelector('#wfHeader'), selected);

  const banner = shell.querySelector('#wfAlertBanner');
  if (banner) {
    const bannerFp = JSON.stringify([
      selected.id,
      selected.accountTrouble || '',
      selected.syncError || '',
      selected.suggestion?.accountId || '',
      selected.suggestion?.alias || '',
      selected.suggestion?.reason || ''
    ]);
    if (bannerFp !== lastBannerFp) {
      lastBannerFp = bannerFp;
      if (selected.accountTrouble || selected.suggestion || selected.syncError) {
        banner.hidden = false;
        banner.innerHTML = '';
        const msg = document.createElement('span');
        if (selected.suggestion) {
          msg.textContent = `Account issue (${selected.accountTrouble}). Suggested swap target: ${selected.suggestion.alias}.`;
        } else if (selected.accountTrouble) {
          msg.textContent = `Account trouble: ${selected.accountTrouble}.`;
        } else {
          msg.textContent = `Sync error: ${selected.syncError}`;
        }
        banner.appendChild(msg);
        if (selected.suggestion) {
          const swapSugBtn = document.createElement('button');
          swapSugBtn.type = 'button';
          swapSugBtn.className = 'btn btn--accent-soft btn--sm';
          swapSugBtn.textContent = `Swap to ${selected.suggestion.alias}`;
          swapSugBtn.addEventListener('click', () =>
            openSwapAccountModal(selected, selected.suggestion.accountId)
          );
          banner.appendChild(swapSugBtn);
        }
      } else {
        banner.hidden = true;
        banner.innerHTML = '';
      }
    }
  }

  renderActiveTabContent(shell, selected, state.workforceDetail, state);
  return true;
}

export function renderWorkforcePage(container, state = getState()) {
  lastEmployeeListFp = '';
  resetPaneFingerprints();
  loadedEditorKey = null;
  loadedEditorSha = null;
  memoryLogsExpanded = readMemoryLogsExpanded();
  detailFetchFailedForId = null;

  const layout = document.createElement('div');
  layout.className = 'wf-layout';
  const wfHeading = document.createElement('h1');
  wfHeading.className = 'sr-only';
  wfHeading.textContent = 'Workforce';
  layout.appendChild(wfHeading);

  const sidebar = document.createElement('aside');
  sidebar.className = 'wf-sidebar';

  const sideHead = document.createElement('div');
  sideHead.className = 'wf-sidebar-head';
  const countLabel = document.createElement('span');
  countLabel.id = 'wfEmployeeCount';
  countLabel.className = 'wf-section-label';
  countLabel.textContent = `EMPLOYEES (${(state.workforceEmployees || []).length})`;

  const headActions = document.createElement('div');
  headActions.className = 'wf-inline-actions';
  const importInput = document.createElement('input');
  importInput.type = 'file';
  importInput.id = 'wfImportZipInput';
  importInput.accept = '.zip';
  importInput.hidden = true;
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const created = await workforceApi.importZip(bytesToBase64(new Uint8Array(buf)));
      showToast(`Imported ${created.name}`, 'ok');
      await refreshWorkforceState({ employeeId: created.id });
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  });

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.id = 'wfImportZipBtn';
  importBtn.className = 'btn btn--sm wf-import-btn';
  importBtn.title = 'Import Employee ZIP';
  importBtn.setAttribute('aria-label', 'Import Employee ZIP');
  importBtn.innerHTML = `${ICONS.upload}<span>Import</span>`;
  importBtn.addEventListener('click', () => importInput.click?.());

  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.id = 'wfCreateBtn';
  createBtn.className = 'btn btn--accent-soft btn--sm';
  createBtn.innerHTML = `${ICONS.plus}<span>Create</span>`;
  createBtn.addEventListener('click', openCreateEmployeeModal);

  headActions.appendChild(importInput);
  headActions.appendChild(importBtn);
  headActions.appendChild(createBtn);
  sideHead.appendChild(countLabel);
  sideHead.appendChild(headActions);

  const searchWrap = document.createElement('div');
  searchWrap.className = 'wf-search-wrap';
  const searchBox = document.createElement('div');
  searchBox.className = 'deck-search-wrap';
  const searchIcon = document.createElement('span');
  searchIcon.className = 'deck-search-icon';
  searchIcon.setAttribute('aria-hidden', 'true');
  searchIcon.innerHTML = ICONS.search;
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.id = 'wfSearchInput';
  searchInput.className = 'field-input deck-search-input';
  searchInput.placeholder = 'Search employees';
  searchInput.setAttribute('aria-label', 'Search employees');
  searchInput.value = state.workforceSearch || '';
  searchInput.disabled = (state.workforceEmployees || []).length === 0;
  if (searchInput.disabled) {
    searchInput.title = 'Create or import an employee to search';
  }
  searchInput.addEventListener('input', () => {
    setState({ workforceSearch: searchInput.value });
    renderEmployeeList(layout.querySelector('#wfEmployeeList'), getState());
  });
  searchBox.appendChild(searchIcon);
  searchBox.appendChild(searchInput);
  searchWrap.appendChild(searchBox);

  const listEl = document.createElement('div');
  listEl.id = 'wfEmployeeList';
  listEl.className = 'wf-emp-list';

  sidebar.appendChild(sideHead);
  sidebar.appendChild(searchWrap);
  sidebar.appendChild(listEl);

  const mainEl = document.createElement('section');
  mainEl.id = 'wfMain';
  mainEl.className = 'wf-main';

  layout.appendChild(sidebar);
  layout.appendChild(mainEl);
  container.appendChild(layout);

  activeRoot = layout;
  patchWorkforceLive(state);
  CustomSelect.initAll(layout, { onOpenChange: overlayHook });
  void refreshWorkforceState();

  return () => {
    CustomSelect.destroyAll(layout);
    if (activeRoot === layout) {
      activeRoot = null;
    }
    loadedEditorKey = null;
    loadedEditorSha = null;
    lastEmployeeListFp = '';
    resetPaneFingerprints();
    memoryLogsExpanded = readMemoryLogsExpanded();
    detailFetchFailedForId = null;
  };
}
