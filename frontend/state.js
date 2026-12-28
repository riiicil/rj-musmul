const state = {
  route: 'deck',
  overlayCount: 0,
  status: null,
  deckSnapshot: null,
  deckFilter: 'all',
  deckSearch: '',
  deckSidebarTab: 'accounts',
  settingsData: null,
  settingsDirty: false,
  settingsPendingPatch: null,
  settingsTab: 'network',
  workforceEmployees: [],
  workforceSelectedEmployeeId: null,
  workforceDetail: null,
  workforceTab: 'tasks',
  workforceSearch: '',
  workforceTasks: [],
  workforceSelectedTaskCode: null,
  workforceTaskDetail: null,
  workforceEditorDirty: false,
  workforceDrafts: {}, // map of `${empId}:${filePath}` -> { content, dirty, sha256 }
  studioSnapshot: null,
  studioTab: 'composer',
  studioQueueFilter: 'all',
  studioQueueSearch: '',
  studioQueuePage: 1,
  studioQueuePageSize: 50,
  studioLibraryFilter: 'all',
  studioLibrarySearch: '',
  studioLibraryView: 'grid',
  studioLibraryPage: 1,
  studioLibraryPageSize: 50,
  studioAssets: { items: [], total: 0 },
  studioComposerRefs: [],
  studioComposerKind: 'image',
  studioComposerMode: 'text',
  connectTab: 'api',
  connectApiStatus: null,
  connectApiRequests: [],
  connectApiRequestsPage: 1,
  connectApiRequestsPageSize: 25,
  connectMuseCodeStatus: null,
  connectMuseCodePresets: [],
  connectMuseCodeProviders: [],
  connectUsageRange: '7d',
  connectUsageSummary: null,
  groupChatTab: 'groups',
  groupChatGroups: [],
  groupChatSelectedId: null,
  groupChatDetail: null,
  groupChatTemplates: [],
  groupChatCandidates: { muse: [], providers: [], clis: [] },
  groupChatSearch: '',
  groupChatPage: 1,
  groupChatPageSize: 25,
  directChatAccountPref: 'auto',
  directChatConversationId: null,
  directChatConversation: null,
  directChatAttachments: []
};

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
  for (const listener of listeners) {
    listener(state);
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
