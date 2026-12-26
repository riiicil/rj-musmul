import { enhanceNumberStepper } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal, openInfoModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { setModalOverlayDelta } from '../router.js';
import { emptyStudioSnapshot, studioApi } from '../services/ipc_bridge.js';
import {
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState
} from '../state.js';

const JOB_STATE_META = {
  queued: { label: 'Queued', badge: 'badge' },
  held: { label: 'Held', badge: 'badge' },
  retry_wait: { label: 'Waiting to retry', badge: 'badge badge--warn' },
  preparing: { label: 'Preparing', badge: 'badge badge--warn' },
  submitting: { label: 'Submitting', badge: 'badge badge--warn' },
  submitted: { label: 'Generating', badge: 'badge badge--warn' },
  generating: { label: 'Generating', badge: 'badge badge--warn' },
  downloading: { label: 'Downloading', badge: 'badge badge--warn' },
  download_retry: { label: 'Retrying download', badge: 'badge badge--warn' },
  completed: { label: 'Completed', badge: 'badge badge--ok' },
  failed: { label: 'Failed', badge: 'badge badge--err' },
  needs_review: { label: 'Needs review', badge: 'badge badge--err' },
  cancelled: { label: 'Cancelled', badge: 'badge' }
};

const BATCH_STATE_META = {
  draft: { label: 'Draft', badge: 'badge' },
  running: { label: 'Running', badge: 'badge badge--warn' },
  paused: { label: 'Paused', badge: 'badge badge--warn' },
  completed: { label: 'Completed', badge: 'badge badge--ok' },
  cancelled: { label: 'Cancelled', badge: 'badge' }
};

const CHAIN_STATE_META = {
  running: { label: 'Running', badge: 'badge badge--warn' },
  waiting: { label: 'Waiting', badge: 'badge badge--warn' },
  needs_review: { label: 'Needs review', badge: 'badge badge--err' },
  completed: { label: 'Completed', badge: 'badge badge--ok' },
  stopped: { label: 'Stopped', badge: 'badge badge--err' },
  cancelled: { label: 'Cancelled', badge: 'badge' }
};

const ACTIVE_JOB_STATES = new Set([
  'queued',
  'held',
  'retry_wait',
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading',
  'download_retry'
]);

const TEXT_PREVIEW_EXT = /\.(txt|md|csv|json)$/i;

let activeRoot = null;
const selectedAssetIds = new Set();

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

function getSnapshot(st = getState()) {
  return st.studioSnapshot || emptyStudioSnapshot();
}

function getAccounts() {
  return getState().deckSnapshot?.accounts || [];
}

function accountAliasOf(accountId) {
  if (!accountId || accountId === 'auto') return 'Auto';
  const hit = getAccounts().find((a) => a.id === accountId);
  return hit ? hit.name : accountId;
}

function formatBytes(n) {
  const val = Number(n || 0);
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
  return `${(val / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms) {
  const val = Number(ms || 0);
  if (!val) return '';
  return `${(val / 1000).toFixed(1)}s`;
}

function formatRelativeTime(ts) {
  if (!ts) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function isTaskTurnJob(job) {
  return typeof job?.clientRequestId === 'string' && job.clientRequestId.startsWith('staff-turn:');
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

function populateAccountSelect(sel, { includeAuto = true, value = 'auto' } = {}) {
  sel.innerHTML = '';
  if (includeAuto) {
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Auto (Smart Rotation)';
    sel.appendChild(autoOpt);
  }
  for (const acc of getAccounts()) {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = `${acc.name}${acc.routeOpen ? '' : ' (Blocked)'}`;
    sel.appendChild(opt);
  }
  sel.value = value;
}

export async function refreshStudioState({ includeAssets = false } = {}) {
  const snapSeq = nextSliceSeq('studioSnapshot');
  const snap = await studioApi.getSnapshot();
  commitSliceIfCurrent('studioSnapshot', snapSeq, snap || emptyStudioSnapshot());

  if (includeAssets || getState().studioTab === 'library') {
    await refreshStudioAssets();
  }
  if (getState().route === 'studio' && activeRoot) {
    patchStudioLive(getState());
  }
}

export async function refreshStudioAssets() {
  const st = getState();
  const filter = st.studioLibraryFilter || 'all';
  const query = {
    search: String(st.studioLibrarySearch || '').trim() || undefined,
    limit: 120
  };
  if (filter === 'images') query.kind = 'image';
  else if (filter === 'videos') query.kind = 'video';
  else if (filter === 'files') query.kind = 'file';
  else if (filter === 'favorites') query.favoriteOnly = true;

  const seq = nextSliceSeq('studioAssets');
  const res = await studioApi.queryAssets(query);
  commitSliceIfCurrent(
    'studioAssets',
    seq,
    res && Array.isArray(res.items) ? res : { items: [], total: 0 }
  );
  if (getState().route === 'studio' && getState().studioTab === 'library' && activeRoot) {
    renderLibraryGrid(activeRoot.querySelector('#studioLibraryGrid'), getState());
    renderLibrarySelectionBar(activeRoot.querySelector('#studioLibrarySelectionBar'), getState());
  }
}

function openJobDetailModal(jobId) {
  openFormModal({
    title: 'Job Details',
    size: 'lg',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.textContent = 'Loading job details...';
      void studioApi
        .getJobDetail(jobId)
        .then((detail) => {
          if (ctx.isClosed()) return;
          body.innerHTML = '';
          const job = detail.job;
          const meta = JOB_STATE_META[job.state] || JOB_STATE_META.queued;
          const head = document.createElement('div');
          head.className = 'studio-modal-head';
          const kBadge = document.createElement('span');
          kBadge.className = 'badge';
          kBadge.textContent = String(job.kind || '').toUpperCase();
          const sBadge = document.createElement('span');
          sBadge.className = meta.badge;
          sBadge.textContent = meta.label;
          head.appendChild(kBadge);
          head.appendChild(sBadge);
          body.appendChild(head);

          const prompt = document.createElement('div');
          prompt.className = 'wf-turn-prompt wf-mb-10';
          prompt.textContent = job.prompt;
          body.appendChild(prompt);

          if (job.errorMessage) {
            const err = document.createElement('div');
            err.className = 'field-error wf-mb-10';
            err.textContent = `${job.errorClass ? `[${job.errorClass}] ` : ''}${job.errorMessage}`;
            body.appendChild(err);
          }

          const attTitle = document.createElement('div');
          attTitle.className = 'wf-section-label';
          attTitle.textContent = `Attempts (${(detail.attempts || []).length})`;
          body.appendChild(attTitle);
          const attList = document.createElement('div');
          attList.className = 'wf-card-list wf-mb-10';
          for (const a of detail.attempts || []) {
            const row = document.createElement('div');
            row.className = 'wf-item-card wf-item-card--compact';
            row.textContent = `${a.phase} · ${a.outcome || 'open'} · ${accountAliasOf(a.accountId)}${a.note ? ` · ${a.note}` : ''}`;
            attList.appendChild(row);
          }
          body.appendChild(attList);

          const outTitle = document.createElement('div');
          outTitle.className = 'wf-section-label';
          outTitle.textContent = `Outputs (${(detail.assets || []).length})`;
          body.appendChild(outTitle);
          const outList = document.createElement('div');
          outList.className = 'wf-card-list';
          for (const asset of detail.assets || []) {
            const row = document.createElement('div');
            row.className = 'wf-item-card wf-item-card--compact';
            row.textContent = `${asset.filename || asset.path} (${formatBytes(asset.bytes)})`;
            outList.appendChild(row);
          }
          body.appendChild(outList);
        })
        .catch((err) => {
          if (!ctx.isClosed()) {
            body.textContent = String(err?.message || err);
          }
        });
    }
  });
}

function openChangeAccountModal(job) {
  openFormModal({
    title: 'Change Job Account',
    size: 'sm',
    submitLabel: 'Update Account',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      const sel = document.createElement('select');
      sel.className = 'field-select';
      populateAccountSelect(sel, { includeAuto: true, value: job.accountPref || 'auto' });
      body.appendChild(makeFieldGroup('Target Account', sel, 'studioJobAccountSel'));
      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const pref = body.querySelector('#studioJobAccountSel')?.value || 'auto';
      await studioApi.changeJobAccount(job.id, pref);
      showToast('Updated job account', 'ok');
      await refreshStudioState();
    }
  });
}

function openBatchBuilderModal() {
  let parsedResult = null;
  openFormModal({
    title: 'New Batch',
    size: 'lg',
    submitLabel: 'Save & Start',
    onOpenChange: overlayHook,
    renderFooterLeft: (left, close, ctx) => {
      const saveDraftBtn = document.createElement('button');
      saveDraftBtn.type = 'button';
      saveDraftBtn.className = 'btn btn--sm';
      saveDraftBtn.id = 'studioSaveBatchDraftBtn';
      saveDraftBtn.textContent = 'Save Draft';
      saveDraftBtn.addEventListener('click', async () => {
        if (!parsedResult || !parsedResult.rows?.length) {
          showToast('Parse and validate prompts first.', 'warn');
          return;
        }
        saveDraftBtn.disabled = true;
        try {
          const modalBody = ctx.actionsEl.parentNode.querySelector('.rc-modal-body');
          const name = modalBody?.querySelector('#studioBatchName')?.value?.trim() || 'Batch';
          const settings = {
            kind: modalBody?.querySelector('#studioBatchKind')?.value || 'image',
            mode: modalBody?.querySelector('#studioBatchMode')?.value || 'text',
            accountPref: modalBody?.querySelector('#studioBatchAccount')?.value || 'auto',
            repeat: Math.max(1, Math.min(4, Number(modalBody?.querySelector('#studioBatchRepeat')?.value || 1)))
          };
          await studioApi.saveBatchDraft({ name, settings, rows: parsedResult.rows });
          showToast('Saved batch draft', 'ok');
          close({ immediate: true });
          await refreshStudioState();
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        } finally {
          saveDraftBtn.disabled = false;
        }
      });
      left.appendChild(saveDraftBtn);
    },
    renderContent: (body, _close, ctx) => {
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.placeholder = 'e.g. Launch Stills';
      body.appendChild(makeFieldGroup('Batch Name', nameInput, 'studioBatchName'));

      const row = document.createElement('div');
      row.className = 'field-row';
      const kindSel = document.createElement('select');
      kindSel.className = 'field-select';
      kindSel.innerHTML = '<option value="image">Image 2</option><option value="video">Video 2</option>';
      row.appendChild(makeFieldGroup('Default Kind', kindSel, 'studioBatchKind'));

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select';
      modeSel.innerHTML = '<option value="text">Text</option><option value="reference">Reference</option>';
      row.appendChild(makeFieldGroup('Default Mode', modeSel, 'studioBatchMode'));
      body.appendChild(row);

      const row2 = document.createElement('div');
      row2.className = 'field-row';
      const accSel = document.createElement('select');
      accSel.className = 'field-select';
      populateAccountSelect(accSel, { includeAuto: true, value: 'auto' });
      row2.appendChild(makeFieldGroup('Account', accSel, 'studioBatchAccount'));

      const repInput = document.createElement('input');
      repInput.type = 'number';
      repInput.min = '1';
      repInput.max = '4';
      repInput.step = '1';
      repInput.value = '1';
      repInput.setAttribute('data-stepper', 'true');
      row2.appendChild(makeFieldGroup('Repeat', repInput, 'studioBatchRepeat'));
      body.appendChild(row2);
      enhanceNumberStepper(repInput);

      const promptsEl = document.createElement('textarea');
      promptsEl.className = 'field-textarea field-textarea--code';
      promptsEl.placeholder = 'One prompt per line (.txt) or CSV with a "prompt" header column';
      body.appendChild(makeFieldGroup('Prompts', promptsEl, 'studioBatchText'));

      const parseBar = document.createElement('div');
      parseBar.className = 'wf-inline-actions wf-mb-10';
      const parseBtn = document.createElement('button');
      parseBtn.type = 'button';
      parseBtn.id = 'studioParseBatchBtn';
      parseBtn.className = 'btn btn--sm';
      parseBtn.textContent = 'Parse & Validate';
      parseBar.appendChild(parseBtn);
      body.appendChild(parseBar);

      const previewEl = document.createElement('div');
      previewEl.id = 'studioBatchPreview';
      previewEl.className = 'wf-preview-box';
      previewEl.hidden = true;
      body.appendChild(previewEl);

      parseBtn.addEventListener('click', async () => {
        const text = promptsEl.value || '';
        const defaults = {
          kind: kindSel.value === 'video' ? 'video' : 'image',
          mode: modeSel.value === 'reference' ? 'reference' : 'text',
          repeat: Math.max(1, Math.min(4, Number(repInput.value || 1)))
        };
        parseBtn.disabled = true;
        try {
          parsedResult = await studioApi.parseBatch(text, defaults);
          if (ctx.isClosed()) return;
          previewEl.hidden = false;
          previewEl.innerHTML = '';
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary tabular-nums';
          summary.textContent = `Valid: ${parsedResult.validCount} | Errors: ${parsedResult.errorCount} | Total jobs: ${parsedResult.totalJobs}`;
          previewEl.appendChild(summary);
          if (parsedResult.batchError) {
            const err = document.createElement('div');
            err.className = 'field-hint wf-text-err';
            err.textContent = parsedResult.batchError;
            previewEl.appendChild(err);
          }
          for (const r of (parsedResult.rows || []).slice(0, 6)) {
            const line = document.createElement('div');
            line.className = r.error ? 'field-hint wf-text-err' : 'field-hint';
            line.textContent = `L${r.line}: ${r.prompt.slice(0, 60)}${r.error ? ` (${r.error})` : ''}`;
            previewEl.appendChild(line);
          }
        } catch (err) {
          if (!ctx.isClosed()) {
            previewEl.hidden = false;
            previewEl.textContent = String(err?.message || err);
          }
        } finally {
          if (!ctx.isClosed()) parseBtn.disabled = false;
        }
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      if (!parsedResult) {
        const defaults = {
          kind: body.querySelector('#studioBatchKind')?.value === 'video' ? 'video' : 'image',
          mode: body.querySelector('#studioBatchMode')?.value === 'reference' ? 'reference' : 'text',
          repeat: Math.max(1, Math.min(4, Number(body.querySelector('#studioBatchRepeat')?.value || 1)))
        };
        parsedResult = await studioApi.parseBatch(
          body.querySelector('#studioBatchText')?.value || '',
          defaults
        );
      }
      if (!parsedResult || parsedResult.validCount === 0) {
        throw new Error('No valid batch rows to run.');
      }
      const name = body.querySelector('#studioBatchName')?.value?.trim() || 'Batch';
      const settings = {
        kind: body.querySelector('#studioBatchKind')?.value === 'video' ? 'video' : 'image',
        mode: body.querySelector('#studioBatchMode')?.value === 'reference' ? 'reference' : 'text',
        accountPref: body.querySelector('#studioBatchAccount')?.value || 'auto',
        repeat: Math.max(1, Math.min(4, Number(body.querySelector('#studioBatchRepeat')?.value || 1)))
      };
      const draft = await studioApi.saveBatchDraft({ name, settings, rows: parsedResult.rows });
      await studioApi.startBatch(draft.id);
      showToast(`Started batch "${draft.name}"`, 'ok');
      await refreshStudioState();
    }
  });
}

function openChainDetailModal(chainId) {
  openFormModal({
    title: 'Extend Chain Details',
    size: 'md',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.textContent = 'Loading chain details...';
      void studioApi
        .getChainDetail(chainId)
        .then((detail) => {
          if (ctx.isClosed()) return;
          body.innerHTML = '';
          const c = detail.chain;
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary wf-mb-10 tabular-nums';
          summary.textContent = `Status: ${c.status} | Mode: ${c.mode} | Steps: ${c.stepsDone}/${c.maxSteps} | Duration: ${formatDuration(c.lastDurationMs) || '-'}`;
          body.appendChild(summary);
          if (c.reason) {
            const note = document.createElement('div');
            note.className = 'field-hint wf-mb-10';
            note.textContent = c.reason;
            body.appendChild(note);
          }
          const list = document.createElement('div');
          list.className = 'wf-card-list';
          for (const step of detail.steps || []) {
            const row = document.createElement('div');
            row.className = 'wf-item-card wf-item-card--compact tabular-nums';
            row.textContent = `Step ${step.step}: ${step.state} · ${formatDuration(step.durationMs) || '-'}`;
            list.appendChild(row);
          }
          body.appendChild(list);
        })
        .catch((err) => {
          if (!ctx.isClosed()) body.textContent = String(err?.message || err);
        });
    }
  });
}

async function openExtendVideoModal(asset) {
  let eligibility = null;
  try {
    eligibility = await studioApi.getExtendEligibility(asset.id);
  } catch (err) {
    showToast(String(err?.message || err), 'err');
    return;
  }
  if (!eligibility || !eligibility.ok) {
    openInfoModal({
      title: 'Cannot Extend Video',
      body: eligibility?.reason || 'This video is not eligible for cumulative extend.',
      onOpenChange: overlayHook
    });
    return;
  }

  openFormModal({
    title: 'Extend Video',
    size: 'md',
    submitLabel: 'Start Extend Chain',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      if (eligibility.waitNote) {
        const warn = document.createElement('div');
        warn.className = 'notice-banner notice-banner--warn wf-mb-10';
        warn.textContent = eligibility.waitNote;
        body.appendChild(warn);
      }

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select';
      modeSel.innerHTML = '<option value="auto">Auto continuation</option><option value="directive">Directive</option>';
      body.appendChild(makeFieldGroup('Mode', modeSel, 'studioExtendMode'));

      const dirGroup = document.createElement('div');
      dirGroup.hidden = true;
      const dirInput = document.createElement('textarea');
      dirInput.className = 'field-textarea wf-textarea-sm';
      dirInput.placeholder = 'Describe how the next scene should continue';
      dirGroup.appendChild(makeFieldGroup('Scene Direction', dirInput, 'studioExtendDirective'));
      body.appendChild(dirGroup);

      modeSel.addEventListener('change', () => {
        dirGroup.hidden = modeSel.value !== 'directive';
      });

      const row = document.createElement('div');
      row.className = 'field-row';
      const planType = document.createElement('select');
      planType.className = 'field-select';
      planType.innerHTML = '<option value="steps">Number of steps</option><option value="target">Target duration (s)</option>';
      row.appendChild(makeFieldGroup('Stop Condition', planType, 'studioExtendPlanType'));

      const planVal = document.createElement('input');
      planVal.type = 'number';
      planVal.min = '1';
      planVal.max = '6';
      planVal.step = '1';
      planVal.value = '1';
      planVal.setAttribute('data-stepper', 'true');
      row.appendChild(makeFieldGroup('Value', planVal, 'studioExtendPlanVal'));
      body.appendChild(row);
      enhanceNumberStepper(planVal);

      planType.addEventListener('change', () => {
        if (planType.value === 'target') {
          planVal.setAttribute('min', '15');
          planVal.setAttribute('max', '60');
          planVal.setAttribute('step', '5');
          planVal.value = '20';
        } else {
          planVal.setAttribute('min', '1');
          planVal.setAttribute('max', '6');
          planVal.setAttribute('step', '1');
          planVal.value = '1';
        }
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const mode = body.querySelector('#studioExtendMode')?.value === 'directive' ? 'directive' : 'auto';
      const directive = body.querySelector('#studioExtendDirective')?.value?.trim() || null;
      const pType = body.querySelector('#studioExtendPlanType')?.value === 'target' ? 'target' : 'steps';
      const pVal = Number(body.querySelector('#studioExtendPlanVal')?.value || 1);
      await studioApi.startExtend({
        assetId: asset.id,
        mode,
        directive: mode === 'directive' ? directive : null,
        plan: { type: pType, value: pVal }
      });
      showToast('Started video extend chain', 'ok');
      setState({ studioTab: 'chains' });
      await refreshStudioState();
    }
  });
}

function renderHeader(root, st) {
  const snap = getSnapshot(st);
  const warnings = root.querySelector('#studioWarnings');
  if (warnings) {
    warnings.innerHTML = '';
    if (snap.diskState === 'warn' || snap.diskState === 'paused') {
      const pill = document.createElement('span');
      pill.className = snap.diskState === 'paused' ? 'badge badge--err' : 'badge badge--warn';
      pill.textContent = snap.diskState === 'paused' ? 'Disk: Paused' : 'Disk: Low';
      warnings.appendChild(pill);
    }
    if (snap.compat === 'incompatible') {
      const pill = document.createElement('span');
      pill.className = 'badge badge--err';
      pill.textContent = 'Compat: Incompatible';
      warnings.appendChild(pill);
    }
    if (Number(snap.counts?.review || 0) > 0) {
      const pill = document.createElement('span');
      pill.className = 'badge badge--err tabular-nums';
      pill.textContent = `Review: ${snap.counts.review}`;
      warnings.appendChild(pill);
    }
  }

  const tab = st.studioTab || 'composer';
  for (const btn of root.querySelectorAll('[data-studio-tab]')) {
    const id = btn.getAttribute('data-studio-tab');
    const isActive = id === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    const countSpan = btn.querySelector('[data-studio-tab-count]');
    if (countSpan) {
      if (id === 'queue') {
        const n = Number(snap.counts?.unfinished || 0);
        countSpan.textContent = n > 0 ? String(n) : '';
        countSpan.hidden = n <= 0;
      } else if (id === 'library') {
        const n = Number(snap.counts?.assets || 0);
        countSpan.textContent = n > 0 ? String(n) : '';
        countSpan.hidden = n <= 0;
      }
    }
  }
}

function renderComposerRefs(container) {
  if (!container) return;
  const refs = getState().studioComposerRefs || [];
  container.innerHTML = '';
  if (refs.length === 0) {
    const hint = document.createElement('span');
    hint.className = 'field-hint';
    hint.textContent = 'No reference files attached.';
    container.appendChild(hint);
    return;
  }
  for (const ref of refs) {
    const chip = document.createElement('div');
    chip.className = 'studio-ref-chip';
    const label = document.createElement('span');
    const dims = ref.width && ref.height ? ` ${ref.width}x${ref.height}` : '';
    label.textContent = `${ref.filename || ref.id} (${ref.kind}${dims}, ${formatBytes(ref.bytes)})`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn btn--ghost btn--icon';
    rm.setAttribute('aria-label', 'Remove reference');
    rm.innerHTML = ICONS.close;
    rm.addEventListener('click', () => {
      const next = (getState().studioComposerRefs || []).filter((r) => r.id !== ref.id);
      setState({ studioComposerRefs: next });
      renderComposerRefs(container);
    });
    chip.appendChild(label);
    chip.appendChild(rm);
    container.appendChild(chip);
  }
}

function renderRecentQueue(container, snap) {
  if (!container) return;
  container.innerHTML = '';
  const items = (snap.jobs || []).slice(0, 6);
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No jobs queued yet.';
    container.appendChild(empty);
    return;
  }
  for (const job of items) {
    const meta = JOB_STATE_META[job.state] || JOB_STATE_META.queued;
    const row = document.createElement('div');
    row.className = 'studio-mini-job';
    const top = document.createElement('div');
    top.className = 'wf-inline-actions';
    const kBadge = document.createElement('span');
    kBadge.className = 'badge';
    kBadge.textContent = String(job.kind || '').toUpperCase();
    const sBadge = document.createElement('span');
    sBadge.className = meta.badge;
    sBadge.textContent = meta.label;
    top.appendChild(kBadge);
    top.appendChild(sBadge);
    const text = document.createElement('div');
    text.className = 'studio-mini-prompt';
    text.textContent = job.prompt;
    row.appendChild(top);
    row.appendChild(text);
    container.appendChild(row);
  }
}

function renderComposerPane(pane, st) {
  let grid = pane.querySelector('#studioComposerGrid');
  if (!grid) {
    pane.innerHTML = '';
    grid = document.createElement('div');
    grid.id = 'studioComposerGrid';
    grid.className = 'studio-composer-grid';

    const left = document.createElement('div');
    left.className = 'card studio-composer-card';

    const toggles = document.createElement('div');
    toggles.className = 'studio-composer-toggles';

    const kindSeg = document.createElement('div');
    kindSeg.className = 'rj-segment-group';
    const imgBtn = document.createElement('button');
    imgBtn.type = 'button';
    imgBtn.className = 'rj-segment-btn';
    imgBtn.setAttribute('data-studio-kind', 'image');
    imgBtn.textContent = 'Image 2';
    const vidBtn = document.createElement('button');
    vidBtn.type = 'button';
    vidBtn.className = 'rj-segment-btn';
    vidBtn.setAttribute('data-studio-kind', 'video');
    vidBtn.textContent = 'Video 2';
    kindSeg.appendChild(imgBtn);
    kindSeg.appendChild(vidBtn);

    const modeSeg = document.createElement('div');
    modeSeg.className = 'rj-segment-group';
    const textBtn = document.createElement('button');
    textBtn.type = 'button';
    textBtn.className = 'rj-segment-btn';
    textBtn.setAttribute('data-studio-mode', 'text');
    textBtn.textContent = 'Text';
    const refBtn = document.createElement('button');
    refBtn.type = 'button';
    refBtn.className = 'rj-segment-btn';
    refBtn.setAttribute('data-studio-mode', 'reference');
    refBtn.textContent = 'Reference';
    modeSeg.appendChild(textBtn);
    modeSeg.appendChild(refBtn);

    toggles.appendChild(kindSeg);
    toggles.appendChild(modeSeg);
    left.appendChild(toggles);

    const promptEl = document.createElement('textarea');
    promptEl.id = 'studioPromptInput';
    promptEl.className = 'field-textarea studio-prompt-input';
    promptEl.placeholder = 'Describe the image or video to generate';
    const counter = document.createElement('div');
    counter.id = 'studioPromptCounter';
    counter.className = 'field-hint tabular-nums studio-counter';
    counter.textContent = '0 / 4000';
    const promptGroup = makeFieldGroup('Prompt', promptEl, 'studioPromptInput');
    promptGroup.appendChild(counter);
    left.appendChild(promptGroup);

    const refPanel = document.createElement('div');
    refPanel.id = 'studioRefPanel';
    refPanel.className = 'studio-ref-panel';
    const refHead = document.createElement('div');
    refHead.className = 'wf-pane-head';
    const refTitle = document.createElement('span');
    refTitle.className = 'field-label';
    refTitle.textContent = 'Reference Media';
    const addRefBtn = document.createElement('button');
    addRefBtn.type = 'button';
    addRefBtn.id = 'studioAddRefBtn';
    addRefBtn.className = 'btn btn--sm';
    addRefBtn.innerHTML = `${ICONS.plus}<span>Add Reference</span>`;
    addRefBtn.addEventListener('click', async () => {
      try {
        const ref = await studioApi.pickReferenceFile();
        if (!ref) return;
        const cur = getState().studioComposerRefs || [];
        if (!cur.some((r) => r.id === ref.id)) {
          setState({ studioComposerRefs: [...cur, ref] });
        }
        renderComposerRefs(left.querySelector('#studioRefList'));
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      }
    });
    refHead.appendChild(refTitle);
    refHead.appendChild(addRefBtn);
    const refList = document.createElement('div');
    refList.id = 'studioRefList';
    refList.className = 'studio-ref-list';
    refPanel.appendChild(refHead);
    refPanel.appendChild(refList);
    left.appendChild(refPanel);

    const controls = document.createElement('div');
    controls.className = 'field-row';
    const accSel = document.createElement('select');
    accSel.className = 'field-select';
    populateAccountSelect(accSel, { includeAuto: true, value: 'auto' });
    controls.appendChild(makeFieldGroup('Account', accSel, 'studioAccountSelect'));

    const repInput = document.createElement('input');
    repInput.type = 'number';
    repInput.min = '1';
    repInput.max = '4';
    repInput.step = '1';
    repInput.value = '1';
    repInput.setAttribute('data-stepper', 'true');
    controls.appendChild(makeFieldGroup('Repeat', repInput, 'studioRepeatInput'));
    left.appendChild(controls);
    enhanceNumberStepper(repInput);

    const genBtn = document.createElement('button');
    genBtn.type = 'button';
    genBtn.id = 'studioGenerateBtn';
    genBtn.className = 'btn btn--primary studio-submit-btn';
    left.appendChild(genBtn);

    const syncComposerControls = () => {
      const cur = getState();
      const k = cur.studioComposerKind || 'image';
      const m = cur.studioComposerMode || 'text';
      imgBtn.classList.toggle('is-active', k === 'image');
      vidBtn.classList.toggle('is-active', k === 'video');
      textBtn.classList.toggle('is-active', m === 'text');
      refBtn.classList.toggle('is-active', m === 'reference');
      refPanel.hidden = m !== 'reference';
      genBtn.innerHTML = `${ICONS.sparkles}<span>${k === 'video' ? 'Queue Video' : 'Queue Image'}</span>`;
    };

    const submitComposer = async () => {
      const cur = getState();
      const prompt = promptEl.value.trim();
      if (!prompt) {
        showToast('Enter a prompt before submitting.', 'warn');
        return;
      }
      const mode = cur.studioComposerMode || 'text';
      const kind = cur.studioComposerKind || 'image';
      const refIds = mode === 'reference' ? (cur.studioComposerRefs || []).map((r) => r.id) : [];
      if (mode === 'reference' && refIds.length === 0) {
        showToast('Add at least one reference file for reference mode.', 'warn');
        return;
      }
      genBtn.disabled = true;
      try {
        const ids = await studioApi.createJobs({
          kind,
          mode,
          prompt,
          referenceIds: refIds,
          accountPref: accSel.value || 'auto',
          repeat: Math.max(1, Math.min(4, Number(repInput.value || 1)))
        });
        promptEl.value = '';
        counter.textContent = '0 / 4000';
        showToast(`Queued ${ids.length} ${kind} job(s)`, 'ok');
        await refreshStudioState();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      } finally {
        genBtn.disabled = false;
      }
    };

    promptEl.addEventListener('input', () => {
      counter.textContent = `${promptEl.value.length} / 4000`;
    });
    promptEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault?.();
        void submitComposer();
      }
    });
    imgBtn.addEventListener('click', () => {
      setState({ studioComposerKind: 'image' });
      syncComposerControls();
    });
    vidBtn.addEventListener('click', () => {
      setState({ studioComposerKind: 'video' });
      syncComposerControls();
    });
    textBtn.addEventListener('click', () => {
      setState({ studioComposerMode: 'text' });
      syncComposerControls();
    });
    refBtn.addEventListener('click', () => {
      setState({ studioComposerMode: 'reference' });
      syncComposerControls();
    });
    genBtn.addEventListener('click', () => void submitComposer());

    const right = document.createElement('div');
    right.className = 'card studio-recent-card';
    const rHead = document.createElement('div');
    rHead.className = 'wf-pane-head';
    const rTitle = document.createElement('h3');
    rTitle.className = 'rc-settings-section-title';
    rTitle.textContent = 'Recent Queue';
    const openQueueBtn = document.createElement('button');
    openQueueBtn.type = 'button';
    openQueueBtn.className = 'btn btn--ghost btn--sm';
    openQueueBtn.textContent = 'Open Queue';
    openQueueBtn.addEventListener('click', () => {
      setState({ studioTab: 'queue' });
      if (activeRoot) patchStudioLive(getState());
    });
    rHead.appendChild(rTitle);
    rHead.appendChild(openQueueBtn);
    const recentList = document.createElement('div');
    recentList.id = 'studioRecentList';
    recentList.className = 'studio-recent-list';
    right.appendChild(rHead);
    right.appendChild(recentList);

    grid.appendChild(left);
    grid.appendChild(right);
    pane.appendChild(grid);
    CustomSelect.initAll(left, { onOpenChange: overlayHook });
    syncComposerControls();
  } else {
    const k = st.studioComposerKind || 'image';
    const m = st.studioComposerMode || 'text';
    grid.querySelector('[data-studio-kind="image"]')?.classList.toggle('is-active', k === 'image');
    grid.querySelector('[data-studio-kind="video"]')?.classList.toggle('is-active', k === 'video');
    grid.querySelector('[data-studio-mode="text"]')?.classList.toggle('is-active', m === 'text');
    grid.querySelector('[data-studio-mode="reference"]')?.classList.toggle('is-active', m === 'reference');
    const refPanel = grid.querySelector('#studioRefPanel');
    if (refPanel) refPanel.hidden = m !== 'reference';
    const genBtn = grid.querySelector('#studioGenerateBtn');
    if (genBtn) {
      genBtn.innerHTML = `${ICONS.sparkles}<span>${k === 'video' ? 'Queue Video' : 'Queue Image'}</span>`;
    }
    const accSel = grid.querySelector('#studioAccountSelect');
    if (accSel) {
      const prev = accSel.value || 'auto';
      populateAccountSelect(accSel, { includeAuto: true, value: prev });
      CustomSelect.refresh(accSel);
    }
  }

  renderComposerRefs(grid.querySelector('#studioRefList'));
  renderRecentQueue(grid.querySelector('#studioRecentList'), getSnapshot(st));
}

function filterJobs(jobs, filter, search) {
  const q = String(search || '').trim().toLowerCase();
  return (jobs || []).filter((j) => {
    if (filter === 'active' && !ACTIVE_JOB_STATES.has(j.state)) return false;
    if (filter === 'review' && j.state !== 'needs_review') return false;
    if (filter === 'failed' && j.state !== 'failed') return false;
    if (filter === 'completed' && j.state !== 'completed') return false;
    if (q && !String(j.prompt || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderQueueList(container, st) {
  if (!container) return;
  const snap = getSnapshot(st);
  const jobs = filterJobs(snap.jobs, st.studioQueueFilter || 'all', st.studioQueueSearch || '');
  container.innerHTML = '';
  if (jobs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No jobs match the current filter.';
    container.appendChild(empty);
    return;
  }

  for (const job of jobs) {
    const meta = JOB_STATE_META[job.state] || JOB_STATE_META.queued;
    const row = document.createElement('div');
    row.className = 'studio-job-row';
    row.setAttribute('data-studio-job-id', job.id);

    const top = document.createElement('div');
    top.className = 'studio-job-top';
    const badges = document.createElement('div');
    badges.className = 'wf-inline-actions';
    const kBadge = document.createElement('span');
    kBadge.className = 'badge';
    kBadge.textContent = String(job.kind || '').toUpperCase();
    const sBadge = document.createElement('span');
    sBadge.className = meta.badge;
    sBadge.textContent = meta.label;
    const accSpan = document.createElement('span');
    accSpan.className = 'wf-item-meta';
    accSpan.textContent = accountAliasOf(job.accountId || job.accountPref);
    const timeSpan = document.createElement('span');
    timeSpan.className = 'wf-item-meta tabular-nums';
    timeSpan.textContent = formatRelativeTime(job.updatedAt);
    badges.appendChild(kBadge);
    badges.appendChild(sBadge);
    badges.appendChild(accSpan);
    badges.appendChild(timeSpan);
    top.appendChild(badges);

    const actions = document.createElement('div');
    actions.className = 'wf-inline-actions';
    const addBtn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', () => {
        b.disabled = true;
        Promise.resolve(onClick())
          .catch((err) => showToast(String(err?.message || err), 'err'))
          .finally(() => {
            b.disabled = false;
          });
      });
      actions.appendChild(b);
    };

    if (job.state === 'queued') {
      addBtn('Prioritize', 'btn btn--sm', async () => {
        await studioApi.prioritizeJob(job.id);
        await refreshStudioState();
      });
      if (!isTaskTurnJob(job) && !job.boundAccountId) {
        addBtn('Account', 'btn btn--ghost btn--sm', () => openChangeAccountModal(job));
      }
      addBtn('Cancel', 'btn btn--danger-quiet btn--sm', async () => {
        await studioApi.cancelJob(job.id);
        await refreshStudioState();
      });
    } else if (job.state === 'retry_wait') {
      addBtn('Retry Now', 'btn btn--sm', async () => {
        await studioApi.retryNow(job.id);
        await refreshStudioState();
      });
      addBtn('Cancel', 'btn btn--danger-quiet btn--sm', async () => {
        await studioApi.cancelJob(job.id);
        await refreshStudioState();
      });
    } else if (['preparing', 'submitted', 'generating'].includes(job.state)) {
      addBtn('Cancel', 'btn btn--danger-quiet btn--sm', async () => {
        await studioApi.cancelJob(job.id, { stopRemote: true });
        await refreshStudioState();
      });
    } else if (job.state === 'needs_review') {
      addBtn('Import', 'btn btn--accent-soft btn--sm', async () => {
        await studioApi.resolveReview(job.id, 'import');
        await refreshStudioState();
      });
      if (!isTaskTurnJob(job)) {
        addBtn('Resend', 'btn btn--sm', async () => {
          await studioApi.resolveReview(job.id, 'resend');
          await refreshStudioState();
        });
      }
      addBtn('Dismiss', 'btn btn--danger-quiet btn--sm', async () => {
        await studioApi.resolveReview(job.id, 'dismiss');
        await refreshStudioState();
      });
    } else if (
      (job.state === 'failed' || job.state === 'cancelled') &&
      job.errorClass !== 'CONTENT_REFUSED' &&
      !isTaskTurnJob(job)
    ) {
      addBtn('Retry', 'btn btn--sm', async () => {
        await studioApi.retryJob(job.id);
        await refreshStudioState();
      });
    }
    addBtn('Details', 'btn btn--ghost btn--sm', () => openJobDetailModal(job.id));

    top.appendChild(actions);
    row.appendChild(top);

    const prompt = document.createElement('div');
    prompt.className = 'studio-job-prompt';
    prompt.textContent = job.prompt;
    row.appendChild(prompt);

    if (job.errorMessage) {
      const err = document.createElement('div');
      err.className = 'field-hint wf-text-err';
      err.textContent = job.errorMessage;
      row.appendChild(err);
    }
    container.appendChild(row);
  }
}

function renderQueuePane(pane, st) {
  const snap = getSnapshot(st);
  let wrap = pane.querySelector('#studioQueuePane');
  if (!wrap) {
    pane.innerHTML = '';
    wrap = document.createElement('div');
    wrap.id = 'studioQueuePane';
    wrap.className = 'studio-section';

    const bar = document.createElement('div');
    bar.className = 'studio-filter-bar';
    const pills = document.createElement('div');
    pills.className = 'studio-filter-pills';
    for (const [id, label] of [
      ['all', 'All'],
      ['active', 'Active'],
      ['review', 'Review'],
      ['failed', 'Failed'],
      ['completed', 'Completed']
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-tab';
      btn.setAttribute('data-studio-qfilter', id);
      btn.textContent = label;
      btn.addEventListener('click', () => {
        setState({ studioQueueFilter: id });
        for (const p of pills.querySelectorAll('[data-studio-qfilter]')) {
          p.classList.toggle('is-active', p.getAttribute('data-studio-qfilter') === id);
        }
        renderQueueList(wrap.querySelector('#studioQueueList'), getState());
      });
      pills.appendChild(btn);
    }

    const right = document.createElement('div');
    right.className = 'wf-inline-actions';
    const search = document.createElement('input');
    search.type = 'text';
    search.id = 'studioQueueSearch';
    search.className = 'field-input studio-search-input';
    search.placeholder = 'Search queue';
    search.value = st.studioQueueSearch || '';
    search.addEventListener('input', () => {
      setState({ studioQueueSearch: search.value });
      renderQueueList(wrap.querySelector('#studioQueueList'), getState());
    });
    const seenBtn = document.createElement('button');
    seenBtn.type = 'button';
    seenBtn.id = 'studioMarkSeenBtn';
    seenBtn.className = 'btn btn--sm';
    seenBtn.textContent = 'Mark Failed Seen';
    seenBtn.addEventListener('click', async () => {
      try {
        await studioApi.markFailedSeen();
        await refreshStudioState();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      }
    });
    right.appendChild(search);
    right.appendChild(seenBtn);
    bar.appendChild(pills);
    bar.appendChild(right);

    const list = document.createElement('div');
    list.id = 'studioQueueList';
    list.className = 'studio-queue-list';
    wrap.appendChild(bar);
    wrap.appendChild(list);
    pane.appendChild(wrap);
  }

  for (const p of wrap.querySelectorAll('[data-studio-qfilter]')) {
    p.classList.toggle(
      'is-active',
      p.getAttribute('data-studio-qfilter') === (st.studioQueueFilter || 'all')
    );
  }
  const seenBtn = wrap.querySelector('#studioMarkSeenBtn');
  if (seenBtn) {
    seenBtn.hidden = Number(snap.counts?.failedUnseen || 0) <= 0;
  }
  renderQueueList(wrap.querySelector('#studioQueueList'), st);
}

function renderBatchesPane(pane, st) {
  const snap = getSnapshot(st);
  pane.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'wf-pane-head';
  const title = document.createElement('h3');
  title.className = 'rc-settings-section-title';
  title.textContent = `Batches (${(snap.batches || []).length})`;
  const newBtn = document.createElement('button');
  newBtn.type = 'button';
  newBtn.id = 'studioNewBatchBtn';
  newBtn.className = 'btn btn--accent-soft btn--sm';
  newBtn.innerHTML = `${ICONS.plus}<span>New Batch</span>`;
  newBtn.addEventListener('click', openBatchBuilderModal);
  head.appendChild(title);
  head.appendChild(newBtn);
  pane.appendChild(head);

  const list = document.createElement('div');
  list.id = 'studioBatchList';
  list.className = 'wf-card-list';
  const batches = snap.batches || [];
  if (batches.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No batches yet. Create a batch from text or CSV prompts.';
    list.appendChild(empty);
  } else {
    for (const b of batches) {
      const meta = BATCH_STATE_META[b.state] || BATCH_STATE_META.draft;
      const card = document.createElement('div');
      card.className = 'studio-batch-card';
      const top = document.createElement('div');
      top.className = 'studio-job-top';
      const left = document.createElement('div');
      left.className = 'wf-inline-actions';
      const name = document.createElement('span');
      name.className = 'wf-item-title';
      name.textContent = b.name;
      const badge = document.createElement('span');
      badge.className = meta.badge;
      badge.textContent = meta.label;
      left.appendChild(name);
      left.appendChild(badge);

      const acts = document.createElement('div');
      acts.className = 'wf-inline-actions';
      const addBtn = (label, cls, fn) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = cls;
        btn.textContent = label;
        btn.addEventListener('click', () => {
          btn.disabled = true;
          Promise.resolve(fn())
            .then(() => refreshStudioState())
            .catch((err) => showToast(String(err?.message || err), 'err'))
            .finally(() => {
              btn.disabled = false;
            });
        });
        acts.appendChild(btn);
      };

      if (b.state === 'draft') {
        addBtn('Start', 'btn btn--primary btn--sm', () => studioApi.startBatch(b.id));
        addBtn('Delete', 'btn btn--danger-quiet btn--sm', () => studioApi.deleteBatchDraft(b.id));
      } else if (b.state === 'running') {
        addBtn('Pause', 'btn btn--sm', () => studioApi.pauseBatch(b.id));
        addBtn('Cancel Remaining', 'btn btn--danger-quiet btn--sm', () =>
          studioApi.cancelBatchRemaining(b.id)
        );
      } else if (b.state === 'paused') {
        addBtn('Resume', 'btn btn--accent-soft btn--sm', () => studioApi.resumeBatch(b.id));
        addBtn('Cancel Remaining', 'btn btn--danger-quiet btn--sm', () =>
          studioApi.cancelBatchRemaining(b.id)
        );
      }
      if (Number(b.counts?.failed || 0) > 0) {
        addBtn('Retry Failed', 'btn btn--sm', () => studioApi.retryBatchFailed(b.id));
      }
      if (b.state !== 'draft') {
        addBtn('Export CSV', 'btn btn--ghost btn--sm', async () => {
          const res = await studioApi.exportBatchCsv(b.id);
          if (!res?.canceled) showToast('Exported batch CSV', 'ok');
        });
      }

      top.appendChild(left);
      top.appendChild(acts);
      card.appendChild(top);

      const c = b.counts || { total: 0, completed: 0, failed: 0, needsReview: 0 };
      const total = Math.max(0, Number(c.total || 0));
      const pct = total > 0 ? Math.min(100, Math.round((Number(c.completed || 0) / total) * 100)) : 0;
      const track = document.createElement('div');
      track.className = 'studio-progress-track';
      const fill = document.createElement('div');
      fill.className = 'studio-progress-fill';
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      card.appendChild(track);

      const metaLine = document.createElement('div');
      metaLine.className = 'wf-item-meta tabular-nums';
      metaLine.textContent = `${c.completed}/${c.total} completed · Failed: ${c.failed} · Review: ${c.needsReview}`;
      card.appendChild(metaLine);
      list.appendChild(card);
    }
  }
  pane.appendChild(list);
}

function renderChainsPane(pane, st) {
  const snap = getSnapshot(st);
  pane.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'wf-pane-head';
  const title = document.createElement('h3');
  title.className = 'rc-settings-section-title';
  title.textContent = `Video Extend Chains (${(snap.chains || []).length})`;
  head.appendChild(title);
  pane.appendChild(head);

  const list = document.createElement('div');
  list.id = 'studioChainList';
  list.className = 'wf-card-list';
  const chains = snap.chains || [];
  if (chains.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty';
    empty.textContent = 'No video extend chains yet. Start one from a video in Library.';
    list.appendChild(empty);
  } else {
    for (const c of chains) {
      const meta = CHAIN_STATE_META[c.status] || CHAIN_STATE_META.running;
      const card = document.createElement('div');
      card.className = 'studio-chain-card';
      const top = document.createElement('div');
      top.className = 'studio-job-top';
      const left = document.createElement('div');
      left.className = 'wf-inline-actions';
      const badge = document.createElement('span');
      badge.className = meta.badge;
      badge.textContent = meta.label;
      const modeBadge = document.createElement('span');
      modeBadge.className = 'badge';
      modeBadge.textContent = c.mode === 'directive' ? 'Directive' : 'Auto';
      const steps = document.createElement('span');
      steps.className = 'wf-item-meta tabular-nums';
      const targetText =
        c.plan?.type === 'target' ? `Target ${c.plan.value}s` : `${c.stepsDone}/${c.plan?.value || c.maxSteps} step(s)`;
      steps.textContent = `${targetText}${c.lastDurationMs ? ` · ${formatDuration(c.lastDurationMs)}` : ''}`;
      left.appendChild(badge);
      left.appendChild(modeBadge);
      left.appendChild(steps);

      const acts = document.createElement('div');
      acts.className = 'wf-inline-actions';
      const detBtn = document.createElement('button');
      detBtn.type = 'button';
      detBtn.className = 'btn btn--ghost btn--sm';
      detBtn.textContent = 'Details';
      detBtn.addEventListener('click', () => openChainDetailModal(c.id));
      acts.appendChild(detBtn);
      if (['running', 'waiting', 'needs_review'].includes(c.status)) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn--danger-quiet btn--sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', async () => {
          try {
            await studioApi.cancelChain(c.id);
            await refreshStudioState();
          } catch (err) {
            showToast(String(err?.message || err), 'err');
          }
        });
        acts.appendChild(cancelBtn);
      }
      if (['stopped', 'cancelled', 'needs_review'].includes(c.status)) {
        const contBtn = document.createElement('button');
        contBtn.type = 'button';
        contBtn.className = 'btn btn--accent-soft btn--sm';
        contBtn.textContent = 'Continue';
        contBtn.addEventListener('click', async () => {
          try {
            await studioApi.continueChain(c.id);
            await refreshStudioState();
          } catch (err) {
            showToast(String(err?.message || err), 'err');
          }
        });
        acts.appendChild(contBtn);
      }
      top.appendChild(left);
      top.appendChild(acts);
      card.appendChild(top);
      if (c.directive) {
        const dir = document.createElement('div');
        dir.className = 'studio-job-prompt';
        dir.textContent = c.directive;
        card.appendChild(dir);
      }
      if (c.reason) {
        const reason = document.createElement('div');
        reason.className = 'field-hint';
        reason.textContent = c.reason;
        card.appendChild(reason);
      }
      list.appendChild(card);
    }
  }
  pane.appendChild(list);
}

function renderLibrarySelectionBar(bar, st) {
  if (!bar) return;
  const items = st.studioAssets?.items || [];
  for (const id of [...selectedAssetIds]) {
    if (!items.some((a) => a.id === id)) selectedAssetIds.delete(id);
  }
  bar.innerHTML = '';
  if (selectedAssetIds.size === 0) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const count = document.createElement('span');
  count.className = 'field-hint tabular-nums';
  count.textContent = `${selectedAssetIds.size} selected`;
  const batchBtn = document.createElement('button');
  batchBtn.type = 'button';
  batchBtn.className = 'btn btn--accent-soft btn--sm';
  batchBtn.textContent = 'Create Video Batch';
  batchBtn.addEventListener('click', async () => {
    const imgIds = [...selectedAssetIds].filter(
      (id) => items.find((a) => a.id === id)?.kind === 'image'
    );
    if (imgIds.length === 0) {
      showToast('Select at least one image asset.', 'warn');
      return;
    }
    try {
      await studioApi.batchFromAssets(imgIds);
      selectedAssetIds.clear();
      setState({ studioTab: 'batches' });
      showToast('Created video batch draft', 'ok');
      await refreshStudioState();
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  });
  const trashBtn = document.createElement('button');
  trashBtn.type = 'button';
  trashBtn.className = 'btn btn--danger-quiet btn--sm';
  trashBtn.textContent = 'Move to Trash';
  trashBtn.addEventListener('click', () => {
    const ids = [...selectedAssetIds];
    openConfirmModal({
      title: 'Move to Trash',
      body: `Move ${ids.length} selected asset(s) to OS Trash?`,
      confirmLabel: 'Move to Trash',
      danger: true,
      onOpenChange: overlayHook,
      onConfirm: async () => {
        const res = await studioApi.trashAssets(ids);
        selectedAssetIds.clear();
        showToast(`Trashed ${res.trashed} asset(s)`, 'info');
        await refreshStudioState({ includeAssets: true });
      }
    });
  });
  bar.appendChild(count);
  bar.appendChild(batchBtn);
  bar.appendChild(trashBtn);
}

function renderLibraryGrid(grid, st) {
  if (!grid) return;
  const items = st.studioAssets?.items || [];
  grid.innerHTML = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'wf-list-empty studio-grid-empty';
    empty.textContent = 'No assets in library yet.';
    grid.appendChild(empty);
    return;
  }

  for (const asset of items) {
    const card = document.createElement('div');
    card.className = 'studio-asset-card';
    card.setAttribute('data-studio-asset-id', asset.id);

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'studio-asset-thumb';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'rj-checkbox studio-asset-check';
    check.checked = selectedAssetIds.has(asset.id);
    check.setAttribute('aria-label', `Select ${asset.filename || asset.id}`);
    check.addEventListener('change', () => {
      if (check.checked) selectedAssetIds.add(asset.id);
      else selectedAssetIds.delete(asset.id);
      renderLibrarySelectionBar(activeRoot?.querySelector('#studioLibrarySelectionBar'), getState());
    });
    thumbWrap.appendChild(check);

    if (asset.kind !== 'file' && !asset.missing) {
      const img = document.createElement('img');
      img.className = 'studio-asset-img';
      img.src = `app://rjmm/__media/thumb/${encodeURIComponent(asset.id)}`;
      img.loading = 'lazy';
      img.alt = asset.filename || asset.prompt || 'Studio asset';
      img.addEventListener('error', () => {
        if (img.parentNode) img.parentNode.removeChild(img);
        const ph = document.createElement('span');
        ph.className = 'studio-asset-placeholder';
        ph.innerHTML = asset.kind === 'video' ? ICONS.video : ICONS.image;
        thumbWrap.appendChild(ph);
      });
      thumbWrap.appendChild(img);
    } else {
      const ph = document.createElement('span');
      ph.className = 'studio-asset-placeholder';
      ph.innerHTML =
        asset.kind === 'video'
          ? ICONS.video
          : asset.kind === 'image'
            ? ICONS.image
            : ICONS.fileText;
      thumbWrap.appendChild(ph);
    }

    const badges = document.createElement('div');
    badges.className = 'studio-asset-badges';
    const kBadge = document.createElement('span');
    kBadge.className = 'badge';
    kBadge.textContent = asset.kind.toUpperCase();
    badges.appendChild(kBadge);
    if (asset.durationMs) {
      const dBadge = document.createElement('span');
      dBadge.className = 'badge tabular-nums';
      dBadge.textContent = formatDuration(asset.durationMs);
      badges.appendChild(dBadge);
    }
    if (asset.missing) {
      const mBadge = document.createElement('span');
      mBadge.className = 'badge badge--err';
      mBadge.textContent = 'Missing';
      badges.appendChild(mBadge);
    }
    thumbWrap.appendChild(badges);
    card.appendChild(thumbWrap);

    const body = document.createElement('div');
    body.className = 'studio-asset-body';
    const prompt = document.createElement('div');
    prompt.className = 'studio-asset-prompt';
    prompt.textContent = asset.prompt || asset.filename || '';
    const meta = document.createElement('div');
    meta.className = 'wf-item-meta tabular-nums';
    const dims = asset.width && asset.height ? `${asset.width}x${asset.height} · ` : '';
    meta.textContent = `${dims}${formatBytes(asset.bytes)}${asset.accountAlias ? ` · ${asset.accountAlias}` : ''}`;
    body.appendChild(prompt);
    body.appendChild(meta);

    const acts = document.createElement('div');
    acts.className = 'studio-asset-actions';
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = asset.favorite ? 'btn btn--ghost btn--icon is-active' : 'btn btn--ghost btn--icon';
    favBtn.title = asset.favorite ? 'Unfavorite' : 'Favorite';
    favBtn.setAttribute('aria-label', asset.favorite ? 'Unfavorite' : 'Favorite');
    favBtn.innerHTML = ICONS.star;
    favBtn.addEventListener('click', async () => {
      try {
        await studioApi.favoriteAsset(asset.id, !asset.favorite);
        await refreshStudioAssets();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      }
    });
    acts.appendChild(favBtn);

    if (asset.kind === 'image' || asset.kind === 'video') {
      const refBtn = document.createElement('button');
      refBtn.type = 'button';
      refBtn.className = 'btn btn--ghost btn--sm';
      refBtn.textContent = 'Use as Ref';
      refBtn.addEventListener('click', async () => {
        try {
          const ref = await studioApi.referenceFromAsset(asset.id);
          const cur = getState().studioComposerRefs || [];
          const next = cur.some((r) => r.id === ref.id) ? cur : [...cur, ref];
          setState({
            studioComposerRefs: next,
            studioComposerMode: 'reference',
            studioTab: 'composer'
          });
          showToast('Added asset as reference', 'ok');
          if (activeRoot) patchStudioLive(getState());
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        }
      });
      acts.appendChild(refBtn);
    }
    if (asset.kind === 'video') {
      const extBtn = document.createElement('button');
      extBtn.type = 'button';
      extBtn.className = 'btn btn--ghost btn--sm';
      extBtn.textContent = 'Extend';
      extBtn.addEventListener('click', () => void openExtendVideoModal(asset));
      acts.appendChild(extBtn);
    }
    if (asset.kind === 'file' && TEXT_PREVIEW_EXT.test(asset.filename || asset.path || '')) {
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'btn btn--ghost btn--sm';
      prevBtn.textContent = 'Preview';
      prevBtn.addEventListener('click', async () => {
        try {
          const res = await studioApi.readChatText(asset.id);
          openInfoModal({
            title: res.filename || 'File Preview',
            body: res.text,
            size: 'lg',
            onOpenChange: overlayHook
          });
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        }
      });
      acts.appendChild(prevBtn);
    }

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn--ghost btn--icon';
    openBtn.title = 'Open File';
    openBtn.setAttribute('aria-label', 'Open File');
    openBtn.innerHTML = ICONS.externalLink;
    openBtn.addEventListener('click', () => {
      void studioApi.openAssetFile(asset.id).catch((err) => showToast(String(err?.message || err), 'err'));
    });
    const revBtn = document.createElement('button');
    revBtn.type = 'button';
    revBtn.className = 'btn btn--ghost btn--icon';
    revBtn.title = 'Reveal in Folder';
    revBtn.setAttribute('aria-label', 'Reveal in Folder');
    revBtn.innerHTML = ICONS.folderOpen;
    revBtn.addEventListener('click', () => {
      try {
        void Promise.resolve(studioApi.openAssetFolder(asset.id)).catch((err) =>
          showToast(String(err?.message || err), 'err')
        );
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      }
    });
    const trashBtn = document.createElement('button');
    trashBtn.type = 'button';
    trashBtn.className = 'btn btn--ghost btn--icon';
    trashBtn.title = 'Move to Trash';
    trashBtn.setAttribute('aria-label', 'Move to Trash');
    trashBtn.innerHTML = ICONS.trash;
    trashBtn.addEventListener('click', () => {
      openConfirmModal({
        title: 'Move to Trash',
        body: `Move "${asset.filename || asset.id}" to OS Trash?`,
        confirmLabel: 'Move to Trash',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await studioApi.trashAssets([asset.id]);
          showToast('Moved to Trash', 'info');
          await refreshStudioState({ includeAssets: true });
        }
      });
    });

    acts.appendChild(openBtn);
    acts.appendChild(revBtn);
    acts.appendChild(trashBtn);
    body.appendChild(acts);
    card.appendChild(body);
    grid.appendChild(card);
  }
}

function renderLibraryPane(pane, st) {
  let wrap = pane.querySelector('#studioLibraryPane');
  if (!wrap) {
    pane.innerHTML = '';
    wrap = document.createElement('div');
    wrap.id = 'studioLibraryPane';
    wrap.className = 'studio-section';

    const bar = document.createElement('div');
    bar.className = 'studio-filter-bar';
    const pills = document.createElement('div');
    pills.className = 'studio-filter-pills';
    for (const [id, label] of [
      ['all', 'All'],
      ['images', 'Images'],
      ['videos', 'Videos'],
      ['files', 'Files'],
      ['favorites', 'Favorites']
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-tab';
      btn.setAttribute('data-studio-lfilter', id);
      btn.textContent = label;
      btn.addEventListener('click', () => {
        setState({ studioLibraryFilter: id });
        for (const p of pills.querySelectorAll('[data-studio-lfilter]')) {
          p.classList.toggle('is-active', p.getAttribute('data-studio-lfilter') === id);
        }
        void refreshStudioAssets();
      });
      pills.appendChild(btn);
    }

    const right = document.createElement('div');
    right.className = 'wf-inline-actions';
    const search = document.createElement('input');
    search.type = 'text';
    search.id = 'studioLibrarySearch';
    search.className = 'field-input studio-search-input';
    search.placeholder = 'Search library';
    search.value = st.studioLibrarySearch || '';
    search.addEventListener('input', () => {
      setState({ studioLibrarySearch: search.value });
      void refreshStudioAssets();
    });
    const rescanBtn = document.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.id = 'studioRescanBtn';
    rescanBtn.className = 'btn btn--sm';
    rescanBtn.innerHTML = `${ICONS.reload}<span>Rescan</span>`;
    rescanBtn.addEventListener('click', async () => {
      rescanBtn.disabled = true;
      try {
        const res = await studioApi.rescanLibrary();
        showToast(
          `Rescan done (missing: ${res.missing}, restored: ${res.restored}, thumbs: ${res.thumbs})`,
          'ok'
        );
        await refreshStudioAssets();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      } finally {
        rescanBtn.disabled = false;
      }
    });
    right.appendChild(search);
    right.appendChild(rescanBtn);
    bar.appendChild(pills);
    bar.appendChild(right);

    const selBar = document.createElement('div');
    selBar.id = 'studioLibrarySelectionBar';
    selBar.className = 'studio-selection-bar';
    selBar.hidden = true;

    const grid = document.createElement('div');
    grid.id = 'studioLibraryGrid';
    grid.className = 'studio-library-grid';

    wrap.appendChild(bar);
    wrap.appendChild(selBar);
    wrap.appendChild(grid);
    pane.appendChild(wrap);
  }

  for (const p of wrap.querySelectorAll('[data-studio-lfilter]')) {
    p.classList.toggle(
      'is-active',
      p.getAttribute('data-studio-lfilter') === (st.studioLibraryFilter || 'all')
    );
  }
  renderLibrarySelectionBar(wrap.querySelector('#studioLibrarySelectionBar'), st);
  renderLibraryGrid(wrap.querySelector('#studioLibraryGrid'), st);
}

export function patchStudioLive(state = getState()) {
  if (!activeRoot) return false;
  renderHeader(activeRoot, state);
  const body = activeRoot.querySelector('#studioBody');
  if (!body) return false;
  const tab = state.studioTab || 'composer';
  if (tab === 'composer') renderComposerPane(body, state);
  else if (tab === 'queue') renderQueuePane(body, state);
  else if (tab === 'batches') renderBatchesPane(body, state);
  else if (tab === 'chains') renderChainsPane(body, state);
  else if (tab === 'library') renderLibraryPane(body, state);
  return true;
}

export function renderStudioPage(container, state = getState()) {
  selectedAssetIds.clear();

  const shell = document.createElement('div');
  shell.className = 'studio-shell';

  const topbar = document.createElement('div');
  topbar.className = 'studio-topbar';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'studio-topbar-left';
  const title = document.createElement('h2');
  title.className = 'page-title';
  title.textContent = 'Studio';
  const warnings = document.createElement('div');
  warnings.id = 'studioWarnings';
  warnings.className = 'wf-inline-actions';
  titleWrap.appendChild(title);
  titleWrap.appendChild(warnings);

  const tabBar = document.createElement('div');
  tabBar.className = 'rc-settings-tabs';
  tabBar.setAttribute('role', 'tablist');
  for (const [id, label, hasCount] of [
    ['composer', 'Composer', false],
    ['queue', 'Queue', true],
    ['batches', 'Batches', false],
    ['chains', 'Chains', false],
    ['library', 'Library', true]
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rc-settings-tab-btn';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-studio-tab', id);
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    if (hasCount) {
      const cnt = document.createElement('span');
      cnt.className = 'studio-tab-count tabular-nums';
      cnt.setAttribute('data-studio-tab-count', id);
      cnt.hidden = true;
      btn.appendChild(cnt);
    }
    btn.addEventListener('click', () => {
      if (getState().studioTab === id) return;
      setState({ studioTab: id });
      if (activeRoot) patchStudioLive(getState());
      if (id === 'library') {
        void refreshStudioAssets();
      }
    });
    tabBar.appendChild(btn);
  }

  topbar.appendChild(titleWrap);
  topbar.appendChild(tabBar);

  const body = document.createElement('div');
  body.id = 'studioBody';
  body.className = 'studio-body';

  shell.appendChild(topbar);
  shell.appendChild(body);
  container.appendChild(shell);

  activeRoot = shell;
  patchStudioLive(state);
  void refreshStudioState({ includeAssets: state.studioTab === 'library' });

  return () => {
    CustomSelect.destroyAll(shell);
    if (activeRoot === shell) {
      activeRoot = null;
    }
    selectedAssetIds.clear();
  };
}
