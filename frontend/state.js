export function loadUiPref(key, fallback = null, normalize = null) {
  try {
    const raw = globalThis.localStorage?.getItem?.(key);
    if (raw === null || raw === undefined) {
      return fallback;
    }
    return typeof normalize === 'function' ? normalize(raw, fallback) : raw;
  } catch {
    return fallback;
  }
}

export function saveUiPref(key, value) {
  try {
    if (value === null || value === undefined || value === '') {
      globalThis.localStorage?.removeItem?.(key);
      return;
    }
    globalThis.localStorage?.setItem?.(key, String(value));
  } catch {
    // Ignore unavailable or quota-exceeded storage (e.g. Node DOM shim)
  }
}

function makeEnumNormalizer(allowed) {
  const set = new Set(allowed);
  return (raw, fallback) => (set.has(raw) ? raw : fallback);
}

function normalizePositiveIntPref(allowed) {
  const set = new Set(allowed);
  return (raw, fallback) => {
    const n = Number(raw);
    if (Number.isFinite(n) && Number.isInteger(n) && set.has(n)) {
      return n;
    }
    return fallback;
  };
}

function normalizeOptionalIdPref(raw) {
  const s = String(raw || '').trim();
  return s || null;
}

function normalizeStudioTabPref(raw, fallback) {
  if (raw === 'queue') return 'composer';
  if (raw === 'composer' || raw === 'batches' || raw === 'chains' || raw === 'library') {
    return raw;
  }
  return fallback;
}

const PERSISTED_STATE_PREFS = Object.freeze({
  deckFilter: {
    key: 'rjmm:deckFilter',
    fallback: 'all',
    normalize: makeEnumNormalizer(['all', 'active', 'sleeping', 'pinned'])
  },
  deckSidebarTab: {
    key: 'rjmm:deckSidebarTab',
    fallback: 'accounts',
    normalize: makeEnumNormalizer(['accounts', 'projects'])
  },
  settingsTab: {
    key: 'rjmm:settingsTab',
    fallback: 'network',
    normalize: makeEnumNormalizer(['network', 'privacy', 'workspace', 'backup', 'about'])
  },
  workforceSelectedEmployeeId: {
    key: 'rjmm:workforceSelectedId',
    fallback: null,
    normalize: normalizeOptionalIdPref
  },
  workforceTab: {
    key: 'rjmm:workforceTab',
    fallback: 'tasks',
    normalize: makeEnumNormalizer(['tasks', 'identity', 'soul', 'memory', 'skills', 'backups'])
  },
  studioTab: {
    key: 'rjmm:studioTab',
    fallback: 'composer',
    normalize: normalizeStudioTabPref
  },
  studioQueueFilter: {
    key: 'rjmm:studioQueueFilter',
    fallback: 'all',
    normalize: makeEnumNormalizer(['all', 'active', 'review', 'failed', 'completed'])
  },
  studioQueuePageSize: {
    key: 'rjmm:studioQueuePageSize',
    fallback: 50,
    normalize: normalizePositiveIntPref([10, 25, 50, 100, 200])
  },
  studioLibraryFilter: {
    key: 'rjmm:studioLibraryFilter',
    fallback: 'all',
    normalize: makeEnumNormalizer(['all', 'images', 'videos', 'files', 'favorites'])
  },
  studioLibraryPageSize: {
    key: 'rjmm:studioLibraryPageSize',
    fallback: 50,
    normalize: normalizePositiveIntPref([10, 25, 50, 100, 200])
  },
  studioComposerKind: {
    key: 'rjmm:studioComposerKind',
    fallback: 'image',
    normalize: makeEnumNormalizer(['image', 'video'])
  },
  studioComposerMode: {
    key: 'rjmm:studioComposerMode',
    fallback: 'text',
    normalize: makeEnumNormalizer(['text', 'reference'])
  },
  connectTab: {
    key: 'rjmm:connectTab',
    fallback: 'api',
    normalize: makeEnumNormalizer(['api', 'proxy', 'analytics', 'relay'])
  },
  connectUsageRange: {
    key: 'rjmm:connectUsageRange',
    fallback: '7d',
    normalize: makeEnumNormalizer(['24h', 'today', '7d', '30d', 'all'])
  },
  connectApiRequestsPageSize: {
    key: 'rjmm:connectApiReqPageSize',
    fallback: 25,
    normalize: normalizePositiveIntPref([25, 50, 100])
  },
  groupChatTab: {
    key: 'rjmm:groupChatTab',
    fallback: 'groups',
    normalize: makeEnumNormalizer(['groups', 'direct'])
  },
  groupChatSelectedId: {
    key: 'rjmm:groupChatSelectedId',
    fallback: null,
    normalize: normalizeOptionalIdPref
  },
  directChatAccountPref: {
    key: 'rjmm:directChatAccountPref',
    fallback: 'auto',
    normalize: (raw, fallback) => {
      const s = String(raw || '').trim();
      return s || fallback;
    }
  }
});

function readHydratedPrefs() {
  const hydrated = {};
  for (const [field, spec] of Object.entries(PERSISTED_STATE_PREFS)) {
    hydrated[field] = loadUiPref(spec.key, spec.fallback, spec.normalize);
  }
  return hydrated;
}

const initialPrefs = readHydratedPrefs();

const state = {
  route: 'deck',
  overlayCount: 0,
  status: null,
  deckSnapshot: null,
  deckFilter: initialPrefs.deckFilter,
  deckSearch: '',
  deckSidebarTab: initialPrefs.deckSidebarTab,
  settingsData: null,
  settingsDirty: false,
  settingsPendingPatch: null,
  settingsTab: initialPrefs.settingsTab,
  workforceEmployees: [],
  workforceSelectedEmployeeId: initialPrefs.workforceSelectedEmployeeId,
  workforceDetail: null,
  workforceTab: initialPrefs.workforceTab,
  workforceSearch: '',
  workforceTasks: [],
  workforceSelectedTaskCode: null,
  workforceTaskDetail: null,
  workforceEditorDirty: false,
  workforceDrafts: {}, // map of `${empId}:${filePath}` -> { content, dirty, sha256 }
  studioSnapshot: null,
  studioTab: initialPrefs.studioTab,
  studioQueueFilter: initialPrefs.studioQueueFilter,
  studioQueueSearch: '',
  studioQueuePage: 1,
  studioQueuePageSize: initialPrefs.studioQueuePageSize,
  studioLibraryFilter: initialPrefs.studioLibraryFilter,
  studioLibrarySearch: '',
  studioLibraryView: 'grid',
  studioLibraryPage: 1,
  studioLibraryPageSize: initialPrefs.studioLibraryPageSize,
  studioAssets: { items: [], total: 0 },
  studioComposerRefs: [],
  studioComposerKind: initialPrefs.studioComposerKind,
  studioComposerMode: initialPrefs.studioComposerMode,
  connectTab: initialPrefs.connectTab,
  connectApiStatus: null,
  connectApiRequests: [],
  connectApiRequestsPage: 1,
  connectApiRequestsPageSize: initialPrefs.connectApiRequestsPageSize,
  connectMuseCodeStatus: null,
  connectMuseCodePresets: [],
  connectMuseCodeProviders: [],
  connectUsageRange: initialPrefs.connectUsageRange,
  connectUsageSummary: null,
  groupChatTab: initialPrefs.groupChatTab,
  groupChatGroups: [],
  groupChatSelectedId: initialPrefs.groupChatSelectedId,
  groupChatDetail: null,
  groupChatTemplates: [],
  groupChatCandidates: { muse: [], providers: [], clis: [] },
  groupChatSearch: '',
  groupChatPage: 1,
  groupChatPageSize: 25,
  directChatAccountPref: initialPrefs.directChatAccountPref,
  directChatConversationId: null,
  directChatConversation: null,
  directChatAttachments: []
};

export function hydrateUiPrefs() {
  const hydrated = readHydratedPrefs();
  Object.assign(state, hydrated);
  for (const listener of listeners) {
    listener(state);
  }
  return hydrated;
}

const listeners = new Set();
const sliceIssuedSeq = {
  status: 0,
  deckSnapshot: 0,
  settingsData: 0,
  workforceEmployees: 0,
  workforceDetail: 0,
  workforceTasks: 0,
  studioSnapshot: 0,
  studioAssets: 0,
  connectApiStatus: 0,
  connectApiRequests: 0,
  connectMuseCodeStatus: 0,
  connectUsageSummary: 0,
  groupChatGroups: 0,
  groupChatDetail: 0,
  groupChatCandidates: 0,
  directChatConversation: 0
};
const sliceCommittedSeq = {
  status: 0,
  deckSnapshot: 0,
  settingsData: 0,
  workforceEmployees: 0,
  workforceDetail: 0,
  workforceTasks: 0,
  studioSnapshot: 0,
  studioAssets: 0,
  connectApiStatus: 0,
  connectApiRequests: 0,
  connectMuseCodeStatus: 0,
  connectUsageSummary: 0,
  groupChatGroups: 0,
  groupChatDetail: 0,
  groupChatCandidates: 0,
  directChatConversation: 0
};

export function mergeSettingsOverlay(base, patch) {
  if (!patch || typeof patch !== 'object') {
    return base;
  }
  const src = base && typeof base === 'object' ? base : {};
  const merged = { ...src, ...patch };
  if (patch.defaultIsolation && typeof patch.defaultIsolation === 'object') {
    merged.defaultIsolation = {
      ...(src.defaultIsolation && typeof src.defaultIsolation === 'object'
        ? src.defaultIsolation
        : {}),
      ...patch.defaultIsolation
    };
  }
  return merged;
}

export function nextSliceSeq(slice) {
  sliceIssuedSeq[slice] = (sliceIssuedSeq[slice] || 0) + 1;
  return sliceIssuedSeq[slice];
}

export function bumpSliceSeq(slice) {
  const next = nextSliceSeq(slice);
  sliceCommittedSeq[slice] = next;
  return next;
}

export function commitSliceIfCurrent(slice, seq, value, extraPatch = {}) {
  const committed = sliceCommittedSeq[slice] || 0;
  if (typeof seq === 'number' && seq < committed) {
    return false;
  }
  if (typeof seq === 'number') {
    sliceCommittedSeq[slice] = seq;
  }
  let nextValue = value;
  const hasExplicitPendingPatch = Object.prototype.hasOwnProperty.call(
    extraPatch,
    'settingsPendingPatch'
  );
  if (slice === 'settingsData' && !hasExplicitPendingPatch && state.settingsPendingPatch) {
    nextValue = mergeSettingsOverlay(value, state.settingsPendingPatch);
  }
  setState({ [slice]: nextValue, ...extraPatch });
  return true;
}

export function getState() {
  return state;
}

export function setState(patch) {
  Object.assign(state, patch);
  if (patch && typeof patch === 'object') {
    for (const [field, spec] of Object.entries(PERSISTED_STATE_PREFS)) {
      if (Object.prototype.hasOwnProperty.call(patch, field)) {
        const val = patch[field];
        const normalized =
          val === null || val === undefined
            ? null
            : spec.normalize(String(val), spec.fallback);
        if (normalized !== null) {
          state[field] = normalized;
          saveUiPref(spec.key, normalized);
        } else {
          state[field] = spec.fallback;
          saveUiPref(spec.key, null);
        }
      }
    }
  }
  for (const listener of listeners) {
    listener(state);
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
