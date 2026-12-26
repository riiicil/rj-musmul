import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { rerenderCurrentRoute, setModalOverlayDelta } from '../router.js';
import { studioApi, workforceApi } from '../services/ipc_bridge.js';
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
    label: 'Needs account',
    dot: 'status-dot status-dot--err',
    badge: 'badge badge--err'
  }
};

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

let activeRoot = null;
let loadedEditorKey = null;
let editorLoading = false;
let lastEmployeeListFp = '';
let lastTaskListFp = '';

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
    setState({
      workforceSelectedEmployeeId: selectedId,
      workforceDetail: null,
      workforceSelectedTaskCode: null,
      workforceTaskDetail: null,
      workforceEditorDirty: false
    });
    loadedEditorKey = null;
  }

  const promises = [];
  if (selectedId) {
    const detSeq = nextSliceSeq('workforceDetail');
    promises.push(
      workforceApi
        .getEmployeeDetail(selectedId)
        .then((detail) => {
          if (getState().workforceSelectedEmployeeId === selectedId) {
            commitSliceIfCurrent('workforceDetail', detSeq, detail);
          }
        })
        .catch(() => undefined)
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
    showToast(String(err?.message || err), 'err');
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

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.className = 'rj-switch';
  input.checked = Boolean(checked);

  row.appendChild(copy);
  row.appendChild(input);
  return { row, input };
}

function openCreateEmployeeModal() {
  const employees = getState().workforceEmployees || [];
  let mode = 'blank';

  openFormModal({
    title: 'Create AI Employee',
    size: 'md',
    submitLabel: 'Create Employee',
    onOpenChange: overlayHook,
    renderContent: (body) => {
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
      descInput.className = 'field-textarea wf-textarea-sm';
      descInput.placeholder = 'Short role description';
      body.appendChild(makeFieldGroup('Description', descInput, 'wfCreateDesc'));

      const accGroup = document.createElement('div');
      accGroup.id = 'wfCreateAccountGroup';
      accGroup.hidden = true;
      const accSel = document.createElement('select');
      accSel.className = 'field-select';
      const loose = getUnattachedAccounts(employees);
      if (loose.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No unassigned accounts available';
        accSel.appendChild(opt);
      } else {
        let firstOpenId = '';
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
      swapModeSel.className = 'field-select';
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

  openFormModal({
    title: `Swap Account - ${emp.name}`,
    size: 'md',
    submitLabel: 'Start Verified Swap',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const desc = document.createElement('p');
      desc.className = 'field-hint wf-mb-10';
      desc.textContent =
        'Back up source and destination, transfer profile files, verify SHA-256 read-back, then attach the employee.';
      body.appendChild(desc);

      const toSel = document.createElement('select');
      toSel.className = 'field-select';
      if (candidates.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No available destination accounts';
        toSel.appendChild(opt);
      } else {
        let firstOpenId = '';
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
      modeSel.className = 'field-select';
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
      previewBtn.disabled = candidates.length === 0;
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
        previewBox.textContent = 'Computing transfer plan...';
        try {
          const plan = await workforceApi.previewSwap(emp.id, toAccountId, modeSel.value);
          if (ctx.isClosed()) return;
          previewBox.innerHTML = '';
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary tabular-nums';
          summary.textContent = `Write: ${plan.written} | Delete: ${plan.deleted} | Match: ${plan.matched} | Keep: ${plan.kept}`;
          previewBox.appendChild(summary);
          if (Array.isArray(plan.deletePaths) && plan.deletePaths.length > 0) {
            const warn = document.createElement('div');
            warn.className = 'field-hint wf-text-err';
            warn.textContent = `Will delete: ${plan.deletePaths.slice(0, 8).join(', ')}${plan.deletePaths.length > 8 ? ` (+${plan.deletePaths.length - 8} more)` : ''}`;
            previewBox.appendChild(warn);
          }
        } catch (err) {
          if (!ctx.isClosed()) {
            previewBox.textContent = String(err?.message || err);
          }
        } finally {
          if (!ctx.isClosed()) {
            previewBtn.disabled = false;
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
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const copy = document.createElement('p');
      copy.className = 'field-hint wf-mb-10';
      copy.textContent = `Type "${emp.name}" to permanently delete this employee, snapshots, and local blobs.`;
      body.appendChild(copy);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'field-input';
      inp.placeholder = emp.name;
      body.appendChild(makeFieldGroup('Confirm Employee Name', inp, 'wfDeleteConfirmName'));
      ctx.submitBtn.className = 'btn btn--danger';
    },
    onSubmit: async (body) => {
      const typed = body.querySelector('#wfDeleteConfirmName')?.value || '';
      await workforceApi.deleteEmployee(emp.id, typed);
      showToast(`Deleted ${emp.name}`, 'info');
      setState({ workforceSelectedEmployeeId: null, workforceDetail: null, workforceEditorDirty: false });
      loadedEditorKey = null;
      await refreshWorkforceState({ employeeId: null });
    }
  });
}

function openEmployeeOptionsModal(emp) {
  openFormModal({
    title: `Options - ${emp.name}`,
    size: 'md',
    submitLabel: 'Save Changes',
    onOpenChange: overlayHook,
    renderFooterLeft: (left, close) => {
      if (emp.accountId) {
        const detachBtn = document.createElement('button');
        detachBtn.type = 'button';
        detachBtn.className = 'btn btn--sm';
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
            showToast(String(err?.message || err), 'err');
            detachBtn.disabled = false;
          }
        });
        left.appendChild(detachBtn);
      }
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--danger-quiet btn--sm';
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
      descInput.className = 'field-textarea wf-textarea-sm';
      descInput.value = emp.description || '';
      body.appendChild(makeFieldGroup('Description', descInput, 'wfOptDesc'));

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select';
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

function openFileEditorModal(emp, filePath, isNewSkill = false) {
  openFormModal({
    title: isNewSkill ? 'New Skill' : `Edit ${filePath}`,
    size: 'lg',
    submitLabel: isNewSkill ? 'Create Skill' : 'Save File',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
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
        contentEl.className = 'field-textarea field-textarea--code';
        contentEl.placeholder = 'Write skill instructions in Markdown';
        body.appendChild(makeFieldGroup('Instructions', contentEl, 'wfSkillBody'));
        return;
      }

      const contentEl = document.createElement('textarea');
      contentEl.className = 'field-textarea field-textarea--code';
      contentEl.id = 'wfModalFileText';
      contentEl.value = 'Loading...';
      contentEl.disabled = true;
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
          if (!String(err?.message || '').toLowerCase().includes('not exist')) {
            showToast(String(err?.message || err), 'err');
          }
        });
    },
    onSubmit: async (body) => {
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
      e.accountAlias,
      e.syncedAt,
      e.currentTask?.code,
      e.progress?.kind,
      e.progress?.done,
      e.progress?.total,
      e.rev
    ])
  ]);
  if (fp === lastEmployeeListFp) return;
  lastEmployeeListFp = fp;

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
    const meta = EMPLOYEE_STATUS_META[emp.status] || EMPLOYEE_STATUS_META.idle;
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
      setState({
        workforceSelectedEmployeeId: emp.id,
        workforceDetail: null,
        workforceSelectedTaskCode: null,
        workforceTaskDetail: null,
        workforceEditorDirty: false
      });
      loadedEditorKey = null;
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
}

function renderTaskDetailPanel(container, detail) {
  if (!container) return;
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
        showToast(String(err?.message || err), 'err');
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
        showToast(String(err?.message || err), 'err');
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
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await workforceApi.deleteTask(task.code);
          showToast(`Deleted ${task.code}`, 'info');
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
          void studioApi.openAssetFile(f.id).catch((err) => showToast(String(err?.message || err), 'err'));
        });
        const revBtn = document.createElement('button');
        revBtn.type = 'button';
        revBtn.className = 'btn btn--ghost btn--sm';
        revBtn.textContent = 'Reveal';
        revBtn.addEventListener('click', () => {
          try {
            void Promise.resolve(studioApi.openAssetFolder(f.id)).catch((err) =>
              showToast(String(err?.message || err), 'err')
            );
          } catch (err) {
            showToast(String(err?.message || err), 'err');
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
        showToast(String(err?.message || err), 'err');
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
  const fp = JSON.stringify([
    selectedCode,
    tasks.map((t) => [t.code, t.title, t.state, t.turnCount, t.updatedAt, t.rev])
  ]);
  if (fp === lastTaskListFp) return;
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

    const code = document.createElement('span');
    code.className = 'wf-task-code tabular-nums';
    code.textContent = task.code;

    const title = document.createElement('span');
    title.className = 'wf-task-title';
    title.textContent = task.title;

    const badge = document.createElement('span');
    badge.className = meta.badge;
    badge.textContent = meta.label;

    const time = document.createElement('span');
    time.className = 'wf-task-time tabular-nums';
    time.textContent = formatRelativeTime(task.updatedAt);

    row.appendChild(code);
    row.appendChild(title);
    row.appendChild(badge);
    row.appendChild(time);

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
}

async function ensureMarkdownLoaded(empId, filePath) {
  const key = `${empId}:${filePath}`;
  if (loadedEditorKey === key || editorLoading) return;
  const editor = activeRoot?.querySelector?.('#wfMarkdownEditor');
  const statusEl = activeRoot?.querySelector?.('#wfEditorStatus');
  if (!editor) return;
  editorLoading = true;
  loadedEditorKey = key;
  if (statusEl) statusEl.textContent = 'Loading...';
  try {
    const res = await workforceApi.readEmployeeFile(empId, filePath);
    if (getState().workforceSelectedEmployeeId !== empId || getState().workforceEditorDirty) {
      return;
    }
    if (res?.exists === false) {
      editor.value = '';
      if (statusEl) statusEl.textContent = 'File not created yet';
      return;
    }
    editor.value = decodeUtf8Base64(res.contentBase64);
    if (statusEl) statusEl.textContent = `Loaded (${formatBytes(res.size)})`;
  } catch (err) {
    if (getState().workforceSelectedEmployeeId !== empId || getState().workforceEditorDirty) {
      return;
    }
    const msg = String(err?.message || err);
    if (msg.toLowerCase().includes('not exist') || msg.toLowerCase().includes('not found')) {
      editor.value = '';
      if (statusEl) statusEl.textContent = 'File not created yet';
    } else {
      if (statusEl) statusEl.textContent = msg;
    }
  } finally {
    editorLoading = false;
  }
}

function renderSkillsPane(pane, emp, detail) {
  pane.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'wf-pane-head';
  const title = document.createElement('h3');
  title.className = 'rc-settings-section-title';
  title.textContent = 'Skills & Profile Files';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn btn--accent-soft btn--sm';
  addBtn.id = 'wfNewSkillBtn';
  addBtn.innerHTML = `${ICONS.plus}<span>New Skill</span>`;
  addBtn.addEventListener('click', () => openFileEditorModal(emp, '', true));
  head.appendChild(title);
  head.appendChild(addBtn);
  pane.appendChild(head);

  const skillsList = document.createElement('div');
  skillsList.className = 'wf-card-list';
  const skills = detail?.skills || [];
  if (skills.length === 0) {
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
  }
  pane.appendChild(skillsList);

  const filesTitle = document.createElement('div');
  filesTitle.className = 'wf-section-label wf-mt-16';
  filesTitle.textContent = `Profile Files (${(detail?.files || []).length})`;
  pane.appendChild(filesTitle);

  const filesList = document.createElement('div');
  filesList.className = 'wf-card-list';
  for (const f of detail?.files || []) {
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
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn--ghost btn--sm';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => openFileEditorModal(emp, f.path, false));
      row.appendChild(editBtn);
    }
    filesList.appendChild(row);
  }
  pane.appendChild(filesList);
}

function renderBackupsPane(pane, emp, detail) {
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
          onOpenChange: overlayHook,
          onConfirm: async () => {
            await workforceApi.restoreSnapshot(emp.id, snap.id);
            showToast('Snapshot restored', 'ok');
            loadedEditorKey = null;
            setState({ workforceEditorDirty: false });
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
          showToast(String(err?.message || err), 'err');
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
            showToast(String(err?.message || err), 'err');
          } finally {
            retryBtn.disabled = false;
          }
        });
        acts.appendChild(retryBtn);
      }
      if ((sw.state === 'done' || sw.state === 'failed') && !sw.undoneAt) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'btn btn--ghost btn--sm';
        undoBtn.textContent = 'Undo Swap';
        undoBtn.addEventListener('click', () => {
          openConfirmModal({
            title: 'Undo Account Swap',
            body: `Revert swap to ${sw.toAlias}? External edits made after the swap are preserved.`,
            confirmLabel: 'Undo Swap',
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
  headerEl.innerHTML = '';
  const left = document.createElement('div');
  left.className = 'wf-header-left';
  const titleRow = document.createElement('div');
  titleRow.className = 'wf-header-title-row';
  const name = document.createElement('h2');
  name.className = 'page-title';
  name.id = 'wfHeaderName';
  name.textContent = emp.name;
  const handle = document.createElement('span');
  handle.className = 'wf-handle-chip';
  handle.textContent = `@${emp.handle}`;
  const accPill = document.createElement('span');
  accPill.className = emp.accountAlias ? 'badge badge--accent' : 'badge';
  accPill.id = 'wfHeaderAccount';
  accPill.textContent = emp.accountAlias ? `Attached: ${emp.accountAlias}` : 'Unbound';
  titleRow.appendChild(name);
  titleRow.appendChild(handle);
  titleRow.appendChild(accPill);
  left.appendChild(titleRow);

  if (emp.description) {
    const desc = document.createElement('p');
    desc.className = 'page-subtitle';
    desc.textContent = emp.description;
    left.appendChild(desc);
  }

  const right = document.createElement('div');
  right.className = 'wf-header-actions';
  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.className = 'btn btn--sm';
  syncBtn.id = 'wfSyncBtn';
  syncBtn.innerHTML = `${ICONS.reload}<span>Sync</span>`;
  syncBtn.disabled = !emp.accountId || emp.status === 'syncing' || emp.status === 'swapping';
  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    try {
      const r = await workforceApi.syncEmployee(emp.id);
      showToast(`Synced ${r.files} file(s) (${r.changedFiles} changed)`, 'ok');
      loadedEditorKey = null;
      await refreshWorkforceState({ employeeId: emp.id });
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    } finally {
      syncBtn.disabled = !emp.accountId;
    }
  });

  const swapBtn = document.createElement('button');
  swapBtn.type = 'button';
  swapBtn.className = 'btn btn--accent-soft btn--sm';
  swapBtn.id = 'wfSwapBtn';
  swapBtn.innerHTML = `${ICONS.swap}<span>Swap Account</span>`;
  swapBtn.addEventListener('click', () => openSwapAccountModal(emp));

  const expBtn = document.createElement('button');
  expBtn.type = 'button';
  expBtn.className = 'btn btn--sm';
  expBtn.id = 'wfExportZipBtn';
  expBtn.innerHTML = `${ICONS.download}<span>Export ZIP</span>`;
  expBtn.addEventListener('click', async () => {
    try {
      const exported = await workforceApi.exportZip(emp.id);
      triggerZipDownload(exported.fileName, exported.zipBase64);
      showToast(`Exported ${exported.fileName}`, 'ok');
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  });

  const optBtn = document.createElement('button');
  optBtn.type = 'button';
  optBtn.className = 'btn btn--icon';
  optBtn.id = 'wfOptionsBtn';
  optBtn.title = 'Employee Options';
  optBtn.setAttribute('aria-label', 'Employee Options');
  optBtn.innerHTML = ICONS.sliders;
  optBtn.addEventListener('click', () => openEmployeeOptionsModal(emp));

  right.appendChild(syncBtn);
  right.appendChild(swapBtn);
  right.appendChild(expBtn);
  right.appendChild(optBtn);

  headerEl.appendChild(left);
  headerEl.appendChild(right);
}

function renderActiveTabContent(root, emp, detail, st) {
  const pane = root.querySelector('#wfTabBody');
  if (!pane) return;
  const tab = st.workforceTab || 'tasks';

  for (const btn of root.querySelectorAll('[data-wf-tab]')) {
    const isActive = btn.getAttribute('data-wf-tab') === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  }

  if (tab === 'tasks') {
    let tasksWrap = pane.querySelector('#wfTasksPane');
    if (!tasksWrap) {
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
      const topRow = document.createElement('div');
      topRow.className = 'wf-composer-meta';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.id = 'wfTaskTitle';
      titleInput.className = 'field-input wf-composer-title';
      titleInput.placeholder = 'Optional task title';

      const autoLabel = document.createElement('label');
      autoLabel.className = 'wf-auto-toggle';
      const autoCheck = document.createElement('input');
      autoCheck.type = 'checkbox';
      autoCheck.id = 'wfTaskAutonomous';
      autoCheck.className = 'rj-switch';
      const autoText = document.createElement('span');
      autoText.textContent = 'Autonomous follow-ups (up to 6)';
      autoLabel.appendChild(autoCheck);
      autoLabel.appendChild(autoText);
      topRow.appendChild(titleInput);
      topRow.appendChild(autoLabel);

      const bottomRow = document.createElement('div');
      bottomRow.className = 'wf-composer-row';
      const promptInput = document.createElement('textarea');
      promptInput.id = 'wfTaskPrompt';
      promptInput.className = 'field-textarea wf-composer-input';
      promptInput.placeholder = `Brief ${emp.name}...`;
      const assignBtn = document.createElement('button');
      assignBtn.type = 'button';
      assignBtn.id = 'wfAssignTaskBtn';
      assignBtn.className = 'btn btn--primary';
      assignBtn.innerHTML = `${ICONS.send}<span>Assign</span>`;
      assignBtn.addEventListener('click', async () => {
        const prompt = promptInput.value.trim();
        if (!prompt) {
          showToast('Enter a task prompt.', 'warn');
          return;
        }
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
          showToast(String(err?.message || err), 'err');
        } finally {
          assignBtn.disabled = false;
        }
      });
      bottomRow.appendChild(promptInput);
      bottomRow.appendChild(assignBtn);
      composer.appendChild(topRow);
      composer.appendChild(bottomRow);
      tasksWrap.appendChild(composer);
      pane.appendChild(tasksWrap);
    }
    const promptEl = tasksWrap.querySelector('#wfTaskPrompt');
    if (promptEl) {
      promptEl.placeholder = `Brief ${emp.name}...`;
    }
    renderTaskList(tasksWrap.querySelector('#wfTaskList'), st);
    renderTaskDetailPanel(tasksWrap.querySelector('#wfTaskDetail'), st.workforceTaskDetail);
    return;
  }

  const mdPath = MD_TAB_PATHS[tab];
  if (mdPath) {
    let wrap = pane.querySelector('#wfEditorWrap');
    if (!wrap || wrap.getAttribute('data-wf-file') !== mdPath) {
      if (st.workforceEditorDirty && wrap) {
        return;
      }
      pane.innerHTML = '';
      wrap = document.createElement('div');
      wrap.id = 'wfEditorWrap';
      wrap.className = 'wf-editor-wrap';
      wrap.setAttribute('data-wf-file', mdPath);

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
        loadedEditorKey = null;
        setState({ workforceEditorDirty: false });
        void ensureMarkdownLoaded(emp.id, mdPath);
      });
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn--primary btn--sm';
      saveBtn.id = 'wfEditorSaveBtn';
      saveBtn.textContent = 'Save to Profile';
      saveBtn.addEventListener('click', async () => {
        const curEditor = wrap.querySelector('#wfMarkdownEditor');
        if (!curEditor) return;
        saveBtn.disabled = true;
        try {
          await workforceApi.writeEmployeeFile(
            getState().workforceSelectedEmployeeId,
            mdPath,
            encodeUtf8Base64(curEditor.value)
          );
          setState({ workforceEditorDirty: false });
          if (statusEl) statusEl.textContent = 'Saved';
          showToast(`Saved ${mdPath}`, 'ok');
          await refreshWorkforceState({ employeeId: getState().workforceSelectedEmployeeId });
        } catch (err) {
          showToast(String(err?.message || err), 'err');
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
      editor.className = 'field-textarea wf-markdown-editor';
      editor.placeholder = `Write ${mdPath} in Markdown`;
      editor.addEventListener('input', () => {
        if (!getState().workforceEditorDirty) {
          setState({ workforceEditorDirty: true });
        }
        const sEl = wrap.querySelector('#wfEditorStatus');
        if (sEl) sEl.textContent = 'Unsaved changes';
      });

      wrap.appendChild(bar);
      wrap.appendChild(editor);
      pane.appendChild(wrap);
      loadedEditorKey = null;
    }
    if (!getState().workforceEditorDirty) {
      void ensureMarkdownLoaded(emp.id, mdPath);
    }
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
  renderEmployeeList(activeRoot.querySelector('#wfEmployeeList'), state);

  const mainEl = activeRoot.querySelector('#wfMain');
  if (!mainEl) return false;

  const selected = employees.find((e) => e.id === state.workforceSelectedEmployeeId) || null;
  if (!selected) {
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
        ? 'Store IDENTITY.md, SOUL.md, MEMORY.md, and skills locally with SHA-256 snapshots and verified account swaps.'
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
      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'btn';
      importBtn.id = 'wfEmptyImportBtn';
      importBtn.textContent = 'Import ZIP';
      importBtn.addEventListener('click', () => {
        activeRoot?.querySelector('#wfImportZipInput')?.click?.();
      });
      actions.appendChild(createBtn);
      actions.appendChild(importBtn);
      card.appendChild(actions);
    }
    empty.appendChild(card);
    mainEl.appendChild(empty);
    return true;
  }

  let shell = mainEl.querySelector('#wfDetailShell');
  if (!shell) {
    mainEl.innerHTML = '';
    shell = document.createElement('div');
    shell.id = 'wfDetailShell';
    shell.className = 'wf-detail-shell';

    const header = document.createElement('div');
    header.id = 'wfHeader';
    header.className = 'wf-header';
    shell.appendChild(header);

    const banner = document.createElement('div');
    banner.id = 'wfAlertBanner';
    banner.className = 'notice-banner wf-alert-banner';
    banner.hidden = true;
    shell.appendChild(banner);

    const tabBar = document.createElement('div');
    tabBar.className = 'rc-settings-tabs wf-tabs';
    tabBar.setAttribute('role', 'tablist');
    const tabs = [
      ['tasks', 'Tasks'],
      ['identity', 'IDENTITY.md'],
      ['soul', 'SOUL.md'],
      ['memory', 'MEMORY.md'],
      ['skills', 'Skills'],
      ['backups', 'Backups']
    ];
    for (const [id, label] of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rc-settings-tab-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-wf-tab', id);
      btn.textContent = label;
      btn.addEventListener('click', () => {
        const cur = getState();
        if (cur.workforceTab === id) return;
        const doSwitch = () => {
          setState({ workforceTab: id, workforceEditorDirty: false });
          loadedEditorKey = null;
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
      tabBar.appendChild(btn);
    }
    shell.appendChild(tabBar);

    const body = document.createElement('div');
    body.id = 'wfTabBody';
    body.className = 'wf-tab-body';
    shell.appendChild(body);
    mainEl.appendChild(shell);
  }

  renderMainHeader(shell.querySelector('#wfHeader'), selected);

  const banner = shell.querySelector('#wfAlertBanner');
  if (banner) {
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
    }
  }

  renderActiveTabContent(shell, selected, state.workforceDetail, state);
  return true;
}

export function renderWorkforcePage(container, state = getState()) {
  lastEmployeeListFp = '';
  lastTaskListFp = '';
  loadedEditorKey = null;

  const layout = document.createElement('div');
  layout.className = 'wf-layout';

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
      showToast(String(err?.message || err), 'err');
    }
  });

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.id = 'wfImportZipBtn';
  importBtn.className = 'btn btn--ghost btn--icon';
  importBtn.title = 'Import Employee ZIP';
  importBtn.setAttribute('aria-label', 'Import Employee ZIP');
  importBtn.innerHTML = ICONS.upload;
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
  searchIcon.innerHTML = ICONS.search;
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.id = 'wfSearchInput';
  searchInput.className = 'field-input deck-search-input';
  searchInput.placeholder = 'Search employees';
  searchInput.value = state.workforceSearch || '';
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
  void refreshWorkforceState();

  return () => {
    CustomSelect.destroyAll(layout);
    if (activeRoot === layout) {
      activeRoot = null;
    }
    loadedEditorKey = null;
    lastEmployeeListFp = '';
    lastTaskListFp = '';
  };
}
