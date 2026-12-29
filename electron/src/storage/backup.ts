// Encrypted backup export/import using pure node:crypto (scrypt + AES-256-GCM).
// Browser sign-in cookies are never exported (they stay inside OS partitions).
// Imported auto-approve rules always arrive disabled, and imported media grants
// keep only 'block' entries so per-machine consent is never bypassed.
//
// Adapted from bahan/muse-deck/src-tauri/src/backup.rs.
// English-only, zero native emoji.

import crypto from 'node:crypto';
import { sanitizeIsolationSettings } from '../network/isolation';
import { safeIdComponent, validateMuseUrl, isValidChatStatus } from '../deck/organize';
import type { SqliteDatabase } from './db';
import type { AsyncVault } from './vault';

export const BACKUP_MAGIC = 'rj-musmul-backup';
export const BACKUP_VERSION = 1;
export const MIN_BACKUP_PASSWORD_LENGTH = 8;

const BACKUP_AAD = Buffer.from('rj-musmul-backup:v1', 'utf8');
const MAX_ACCOUNTS = 100;
const MAX_FOLDERS = 100;
const MAX_PROJECTS = 100;
const MAX_CHATS = 5000;
const MAX_NOTES = 2000;
const MAX_PROFILES = 200;
const MAX_VAULT_ENTRIES = 500;
const DEFAULT_SCRYPT_N = 16384;
const DEFAULT_SCRYPT_R = 8;
const DEFAULT_SCRYPT_P = 1;

const VALID_PROFILE_KINDS = new Set(['wireguard', 'vless', 'vmess', 'ssh', 'socks5', 'http']);
const VALID_ROUTE_MODES = new Set(['global_vpn', 'account_proxy', 'direct']);
const VALID_MEDIA_KINDS = new Set(['microphone', 'camera']);
const VALID_MEDIA_DECISIONS = new Set(['allow', 'block']);

const LOCAL_ONLY_EXPORT_EXCLUDE_KEYS = new Set<string>(['download_dir', 'mobile_relay_room_id']);
const LOCAL_PRESERVED_SETTING_PREFIXES = ['api_', 'muse_code_', 'mobile_relay_'] as const;

function isLocalPreservedSettingKey(key: string): boolean {
  if (key === 'download_dir') {
    return true;
  }
  return LOCAL_PRESERVED_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function tableExists(db: SqliteDatabase, tableName: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tableName)
  );
}

export interface BackupFolderRecord {
  id: string;
  name: string;
  sortOrder: number;
  collapsed: boolean;
  createdAt: number;
}

export interface BackupNetworkProfileRecord {
  id: string;
  kind: 'wireguard' | 'vless' | 'vmess' | 'ssh' | 'socks5' | 'http';
  label: string;
  host: string;
  port: number;
  countryHint: string | null;
  frontProxy: string | null;
  tofuFingerprint: string | null;
  secretRef: string | null;
  configHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BackupAccountRecord {
  id: string;
  name: string;
  partitionKey: string;
  folderId: string | null;
  email: string | null;
  emailAutofill: boolean;
  sleeping: boolean;
  pinned: boolean;
  routeMode: 'global_vpn' | 'account_proxy' | 'direct';
  routeProfileId: string | null;
  isolationJson: string;
  lastUrl: string | null;
  lastActiveAt: number | null;
  weeklyUsedPct: number | null;
  additionalMillions: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BackupProjectRecord {
  id: string;
  name: string;
  sortOrder: number;
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface BackupProjectChatRecord {
  id: string;
  projectId: string;
  title: string;
  url: string;
  accountId: string;
  tagsJson: string;
  status: string;
  sortOrder: number;
  createdAt: number;
}

export interface BackupProjectNoteRecord {
  id: string;
  projectId: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface BackupAutoApproveRuleRecord {
  accountId: string;
  enabled: boolean;
  smart: boolean;
  warned: boolean;
  trustedSitesJson: string;
  trustedCategoriesJson: string;
  trustedChatsJson: string;
  updatedAt: number;
}

export interface BackupMediaPermissionRecord {
  accountId: string;
  host: string;
  kind: 'microphone' | 'camera';
  decision: 'allow' | 'block';
  updatedAt: number;
}

export interface BackupPayload {
  appVersion: string;
  exportedAt: number;
  settings: Record<string, string>;
  folders: BackupFolderRecord[];
  networkProfiles: BackupNetworkProfileRecord[];
  accounts: BackupAccountRecord[];
  projects: BackupProjectRecord[];
  projectChats: BackupProjectChatRecord[];
  projectNotes: BackupProjectNoteRecord[];
  autoApproveRules: BackupAutoApproveRuleRecord[];
  mediaPermissions: BackupMediaPermissionRecord[];
  vaultEntries: Record<string, string>;
}

interface BackupEnvelope {
  magic: string;
  version: number;
  kdf: 'scrypt';
  kdfParams: { N: number; r: number; p: number };
  salt: string;
  nonce: string;
  tag: string;
  ciphertext: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isSafeMuseHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === 'https:' &&
      (host === 'muse.ai' || host.endsWith('.muse.ai')) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function deriveKey(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number }
): Buffer {
  return crypto.scryptSync(password, salt, 32, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 64 * 1024 * 1024
  });
}

export function encryptBackup(payload: BackupPayload, password: string): string {
  if (typeof password !== 'string' || Array.from(password).length < MIN_BACKUP_PASSWORD_LENGTH) {
    throw new Error(`Choose a backup password of at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16);
  const nonce = crypto.randomBytes(12);
  const kdfParams = { N: DEFAULT_SCRYPT_N, r: DEFAULT_SCRYPT_R, p: DEFAULT_SCRYPT_P };
  const key = deriveKey(password, salt, kdfParams);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(BACKUP_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: BackupEnvelope = {
    magic: BACKUP_MAGIC,
    version: BACKUP_VERSION,
    kdf: 'scrypt',
    kdfParams,
    salt: salt.toString('base64'),
    nonce: nonce.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
  return JSON.stringify(envelope, null, 2);
}

export function decryptBackup(rawJson: string, password: string): BackupPayload {
  if (typeof password !== 'string' || !password) {
    throw new Error('Enter the backup password first.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Backup file format is invalid.');
  }
  if (parsed.magic !== BACKUP_MAGIC || parsed.version !== BACKUP_VERSION || parsed.kdf !== 'scrypt') {
    throw new Error('Unsupported backup file format or version.');
  }
  const kp = parsed.kdfParams;
  if (!isPlainObject(kp)) {
    throw new Error('Backup KDF parameters are missing.');
  }
  const N = Number(kp.N);
  const r = Number(kp.r);
  const p = Number(kp.p);
  if (
    !Number.isInteger(N) ||
    N < 1024 ||
    N > 131072 ||
    (N & (N - 1)) !== 0 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 4
  ) {
    throw new Error('Backup KDF parameters are out of safe bounds.');
  }
  if (
    typeof parsed.salt !== 'string' ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.tag !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  ) {
    throw new Error('Backup envelope is incomplete.');
  }

  const salt = Buffer.from(parsed.salt, 'base64');
  const nonce = Buffer.from(parsed.nonce, 'base64');
  const tag = Buffer.from(parsed.tag, 'base64');
  const ciphertext = Buffer.from(parsed.ciphertext, 'base64');
  if (salt.length !== 16 || nonce.length !== 12 || tag.length !== 16) {
    throw new Error('Backup cryptographic fields are malformed.');
  }

  let plaintext: Buffer;
  try {
    const key = deriveKey(password, salt, { N, r, p });
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(BACKUP_AAD);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Could not decrypt backup. Check your password or file integrity.');
  }

  let payloadRaw: unknown;
  try {
    payloadRaw = JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new Error('Decrypted backup payload is corrupted.');
  }
  return validateBackupPayload(payloadRaw);
}

export function validateBackupPayload(raw: unknown): BackupPayload {
  if (!isPlainObject(raw)) {
    throw new Error('Backup payload must be an object.');
  }

  const foldersRaw = Array.isArray(raw.folders) ? raw.folders : [];
  const profilesRaw = Array.isArray(raw.networkProfiles) ? raw.networkProfiles : [];
  const accountsRaw = Array.isArray(raw.accounts) ? raw.accounts : [];
  const projectsRaw = Array.isArray(raw.projects) ? raw.projects : [];
  const chatsRaw = Array.isArray(raw.projectChats) ? raw.projectChats : [];
  const notesRaw = Array.isArray(raw.projectNotes) ? raw.projectNotes : [];
  const rulesRaw = Array.isArray(raw.autoApproveRules) ? raw.autoApproveRules : [];
  const mediaRaw = Array.isArray(raw.mediaPermissions) ? raw.mediaPermissions : [];
  const vaultRaw = isPlainObject(raw.vaultEntries) ? raw.vaultEntries : {};
  const settingsRaw = isPlainObject(raw.settings) ? raw.settings : {};

  if (
    accountsRaw.length > MAX_ACCOUNTS ||
    foldersRaw.length > MAX_FOLDERS ||
    projectsRaw.length > MAX_PROJECTS ||
    chatsRaw.length > MAX_CHATS ||
    notesRaw.length > MAX_NOTES ||
    profilesRaw.length > MAX_PROFILES ||
    Object.keys(vaultRaw).length > MAX_VAULT_ENTRIES
  ) {
    throw new Error('Backup contains an implausible number of items. Nothing was changed.');
  }

  const settings: Record<string, string> = {};
  for (const [key, value] of Object.entries(settingsRaw)) {
    if (key === 'download_dir') {
      continue;
    }
    if (typeof key === 'string' && typeof value === 'string') {
      settings[key] = value;
    }
  }

  const folderIds = new Set<string>();
  const folders: BackupFolderRecord[] = [];
  for (const entry of foldersRaw) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      throw new Error('Backup contains an invalid folder entry.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || folderIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid folder ID.');
    }
    folderIds.add(entry.id);
    folders.push({
      id: entry.id,
      name: entry.name.trim().slice(0, 80) || 'Folder',
      sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Math.trunc(Number(entry.sortOrder)) : 0,
      collapsed: Boolean(entry.collapsed),
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0
    });
  }

  const profileIds = new Set<string>();
  const referencedSecrets = new Set<string>();
  const networkProfiles: BackupNetworkProfileRecord[] = [];
  for (const entry of profilesRaw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.kind !== 'string' ||
      typeof entry.label !== 'string'
    ) {
      throw new Error('Backup contains an invalid network profile.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || profileIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid network profile ID.');
    }
    if (!VALID_PROFILE_KINDS.has(entry.kind)) {
      throw new Error('Backup contains an unsupported network profile kind.');
    }
    const secretRef =
      typeof entry.secretRef === 'string' && entry.secretRef.trim()
        ? entry.secretRef.trim()
        : null;
    if (secretRef) {
      referencedSecrets.add(secretRef);
    }
    profileIds.add(entry.id);
    const portNum = Number(entry.port ?? 0);
    networkProfiles.push({
      id: entry.id,
      kind: entry.kind as BackupNetworkProfileRecord['kind'],
      label: entry.label.trim().slice(0, 120) || 'Profile',
      host: typeof entry.host === 'string' ? entry.host.trim() : '',
      port: Number.isInteger(portNum) && portNum >= 0 && portNum <= 65535 ? portNum : 0,
      countryHint: typeof entry.countryHint === 'string' ? entry.countryHint : null,
      frontProxy: typeof entry.frontProxy === 'string' ? entry.frontProxy : null,
      tofuFingerprint: typeof entry.tofuFingerprint === 'string' ? entry.tofuFingerprint : null,
      secretRef,
      configHash: typeof entry.configHash === 'string' ? entry.configHash : null,
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0,
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  const vaultEntries: Record<string, string> = {};
  for (const [ref, val] of Object.entries(vaultRaw)) {
    if (!referencedSecrets.has(ref)) {
      throw new Error('Backup contains an unknown vault entry not referenced by any profile.');
    }
    if (typeof val !== 'string') {
      throw new Error('Backup contains a malformed vault entry value.');
    }
    vaultEntries[ref] = val;
  }

  const accountIds = new Set<string>();
  const partitionKeys = new Set<string>();
  const accounts: BackupAccountRecord[] = [];
  for (const entry of accountsRaw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string' ||
      typeof entry.partitionKey !== 'string'
    ) {
      throw new Error('Backup contains an invalid account entry.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || accountIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid account ID.');
    }
    if (!entry.partitionKey.trim() || partitionKeys.has(entry.partitionKey)) {
      throw new Error('Backup contains accounts sharing the same browser partition.');
    }
    const routeMode =
      typeof entry.routeMode === 'string' && VALID_ROUTE_MODES.has(entry.routeMode)
        ? (entry.routeMode as BackupAccountRecord['routeMode'])
        : 'global_vpn';
    let isolationObj: unknown = {};
    if (typeof entry.isolationJson === 'string' && entry.isolationJson.trim()) {
      try {
        isolationObj = JSON.parse(entry.isolationJson);
      } catch {
        isolationObj = {};
      }
    }
    const sanitizedIso = sanitizeIsolationSettings(
      isPlainObject(isolationObj) ? isolationObj : {}
    );
    const folderId =
      typeof entry.folderId === 'string' && folderIds.has(entry.folderId) ? entry.folderId : null;
    const routeProfileId =
      typeof entry.routeProfileId === 'string' && profileIds.has(entry.routeProfileId)
        ? entry.routeProfileId
        : null;
    const lastUrl =
      typeof entry.lastUrl === 'string' && isSafeMuseHttpsUrl(entry.lastUrl) ? entry.lastUrl : null;

    accountIds.add(entry.id);
    partitionKeys.add(entry.partitionKey);
    accounts.push({
      id: entry.id,
      name: entry.name.trim().slice(0, 80) || 'Account',
      partitionKey: entry.partitionKey.trim(),
      folderId,
      email: typeof entry.email === 'string' ? entry.email : null,
      emailAutofill: entry.emailAutofill !== undefined ? Boolean(entry.emailAutofill) : true,
      sleeping: Boolean(entry.sleeping),
      pinned: Boolean(entry.pinned),
      routeMode,
      routeProfileId,
      isolationJson: JSON.stringify(sanitizedIso),
      lastUrl,
      lastActiveAt:
        entry.lastActiveAt !== null && Number.isFinite(Number(entry.lastActiveAt))
          ? Math.trunc(Number(entry.lastActiveAt))
          : null,
      weeklyUsedPct:
        entry.weeklyUsedPct !== null && Number.isFinite(Number(entry.weeklyUsedPct))
          ? Math.trunc(Number(entry.weeklyUsedPct))
          : null,
      additionalMillions:
        entry.additionalMillions !== null && Number.isFinite(Number(entry.additionalMillions))
          ? Math.trunc(Number(entry.additionalMillions))
          : null,
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0,
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  const projectIds = new Set<string>();
  const projects: BackupProjectRecord[] = [];
  for (const entry of projectsRaw) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      throw new Error('Backup contains an invalid project entry.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || projectIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid project ID.');
    }
    projectIds.add(entry.id);
    projects.push({
      id: entry.id,
      name: entry.name.trim().slice(0, 80) || 'Project',
      sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Math.trunc(Number(entry.sortOrder)) : 0,
      collapsed: Boolean(entry.collapsed),
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0,
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  const projectChats: BackupProjectChatRecord[] = [];
  const chatIds = new Set<string>();
  for (const entry of chatsRaw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.projectId !== 'string' ||
      typeof entry.title !== 'string' ||
      typeof entry.url !== 'string'
    ) {
      throw new Error('Backup contains an invalid saved chat entry.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || chatIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid saved chat ID.');
    }
    if (!projectIds.has(entry.projectId)) {
      continue;
    }
    const validUrl = validateMuseUrl(entry.url);
    const status = typeof entry.status === 'string' && isValidChatStatus(entry.status) ? entry.status : '';
    chatIds.add(entry.id);
    projectChats.push({
      id: entry.id,
      projectId: entry.projectId,
      title: entry.title.trim().slice(0, 120) || 'Saved Chat',
      url: validUrl,
      accountId:
        typeof entry.accountId === 'string' && accountIds.has(entry.accountId)
          ? entry.accountId
          : '',
      tagsJson: typeof entry.tagsJson === 'string' ? entry.tagsJson : '[]',
      status,
      sortOrder: Number.isFinite(Number(entry.sortOrder)) ? Math.trunc(Number(entry.sortOrder)) : 0,
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0
    });
  }

  const projectNotes: BackupProjectNoteRecord[] = [];
  const noteIds = new Set<string>();
  for (const entry of notesRaw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.projectId !== 'string' ||
      typeof entry.text !== 'string'
    ) {
      throw new Error('Backup contains an invalid project note entry.');
    }
    if (!entry.id || safeIdComponent(entry.id) !== entry.id || noteIds.has(entry.id)) {
      throw new Error('Backup contains a duplicate or invalid note ID.');
    }
    if (!projectIds.has(entry.projectId)) {
      continue;
    }
    noteIds.add(entry.id);
    projectNotes.push({
      id: entry.id,
      projectId: entry.projectId,
      text: entry.text.trim().slice(0, 2000),
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Math.trunc(Number(entry.createdAt)) : 0,
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  // Per-machine consent: auto-approve rules always arrive switched off.
  const autoApproveRules: BackupAutoApproveRuleRecord[] = [];
  for (const entry of rulesRaw) {
    if (!isPlainObject(entry) || typeof entry.accountId !== 'string') {
      continue;
    }
    if (!accountIds.has(entry.accountId)) {
      continue;
    }
    autoApproveRules.push({
      accountId: entry.accountId,
      enabled: false,
      smart: false,
      warned: Boolean(entry.warned),
      trustedSitesJson: typeof entry.trustedSitesJson === 'string' ? entry.trustedSitesJson : '[]',
      trustedCategoriesJson:
        typeof entry.trustedCategoriesJson === 'string' ? entry.trustedCategoriesJson : '[]',
      trustedChatsJson: typeof entry.trustedChatsJson === 'string' ? entry.trustedChatsJson : '[]',
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  // Per-machine consent: never import pre-granted microphone/camera permissions.
  const mediaPermissions: BackupMediaPermissionRecord[] = [];
  for (const entry of mediaRaw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.accountId !== 'string' ||
      typeof entry.host !== 'string' ||
      typeof entry.kind !== 'string' ||
      typeof entry.decision !== 'string'
    ) {
      continue;
    }
    if (
      !accountIds.has(entry.accountId) ||
      !VALID_MEDIA_KINDS.has(entry.kind) ||
      !VALID_MEDIA_DECISIONS.has(entry.decision) ||
      entry.decision !== 'block'
    ) {
      continue;
    }
    mediaPermissions.push({
      accountId: entry.accountId,
      host: entry.host.trim().toLowerCase(),
      kind: entry.kind as BackupMediaPermissionRecord['kind'],
      decision: 'block',
      updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Math.trunc(Number(entry.updatedAt)) : 0
    });
  }

  return {
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '0.1.0-dev.0',
    exportedAt: Number.isFinite(Number(raw.exportedAt)) ? Math.trunc(Number(raw.exportedAt)) : 0,
    settings,
    folders,
    networkProfiles,
    accounts,
    projects,
    projectChats,
    projectNotes,
    autoApproveRules,
    mediaPermissions,
    vaultEntries
  };
}

export async function exportBackupFromDb(
  db: SqliteDatabase,
  vault: AsyncVault,
  appVersion: string,
  now: number = Date.now()
): Promise<BackupPayload> {
  const settingsRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const settings: Record<string, string> = {};
  for (const row of settingsRows) {
    if (LOCAL_ONLY_EXPORT_EXCLUDE_KEYS.has(row.key) || isLocalPreservedSettingKey(row.key)) {
      continue;
    }
    settings[row.key] = row.value;
  }

  const folders = (
    db
      .prepare('SELECT id, name, sort_order, collapsed, created_at FROM folders ORDER BY sort_order ASC')
      .all() as Array<{
      id: string;
      name: string;
      sort_order: number;
      collapsed: number;
      created_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: Number(r.sort_order),
    collapsed: Boolean(r.collapsed),
    createdAt: Number(r.created_at)
  }));

  const networkProfiles = (
    db
      .prepare(
        'SELECT id, kind, label, host, port, country_hint, front_proxy, tofu_fingerprint, secret_ref, config_hash, created_at, updated_at FROM network_profiles'
      )
      .all() as Array<{
      id: string;
      kind: BackupNetworkProfileRecord['kind'];
      label: string;
      host: string;
      port: number;
      country_hint: string | null;
      front_proxy: string | null;
      tofu_fingerprint: string | null;
      secret_ref: string | null;
      config_hash: string | null;
      created_at: number;
      updated_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    host: r.host,
    port: Number(r.port),
    countryHint: r.country_hint,
    frontProxy: r.front_proxy,
    tofuFingerprint: r.tofu_fingerprint,
    secretRef: r.secret_ref,
    configHash: r.config_hash,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  }));

  const accounts = (
    db
      .prepare(
        'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions, created_at, updated_at FROM accounts'
      )
      .all() as Array<{
      id: string;
      name: string;
      partition_key: string;
      folder_id: string | null;
      email: string | null;
      email_autofill: number;
      sleeping: number;
      pinned: number;
      route_mode: BackupAccountRecord['routeMode'];
      route_profile_id: string | null;
      isolation_json: string;
      last_url: string | null;
      last_active_at: number | null;
      weekly_used_pct: number | null;
      additional_millions: number | null;
      created_at: number;
      updated_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    name: r.name,
    partitionKey: r.partition_key,
    folderId: r.folder_id,
    email: r.email,
    emailAutofill: Boolean(r.email_autofill),
    sleeping: Boolean(r.sleeping),
    pinned: Boolean(r.pinned),
    routeMode: r.route_mode,
    routeProfileId: r.route_profile_id,
    isolationJson: r.isolation_json,
    lastUrl: r.last_url,
    lastActiveAt: r.last_active_at !== null ? Number(r.last_active_at) : null,
    weeklyUsedPct: r.weekly_used_pct !== null ? Number(r.weekly_used_pct) : null,
    additionalMillions: r.additional_millions !== null ? Number(r.additional_millions) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  }));

  const projects = (
    db
      .prepare('SELECT id, name, sort_order, collapsed, created_at, updated_at FROM projects ORDER BY sort_order ASC')
      .all() as Array<{
      id: string;
      name: string;
      sort_order: number;
      collapsed: number;
      created_at: number;
      updated_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: Number(r.sort_order),
    collapsed: Boolean(r.collapsed),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  }));

  const projectChats = (
    db
      .prepare(
        'SELECT id, project_id, title, url, account_id, tags_json, status, sort_order, created_at FROM project_chats ORDER BY sort_order ASC'
      )
      .all() as Array<{
      id: string;
      project_id: string;
      title: string;
      url: string;
      account_id: string;
      tags_json: string;
      status: string;
      sort_order: number;
      created_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    url: r.url,
    accountId: r.account_id,
    tagsJson: r.tags_json,
    status: r.status,
    sortOrder: Number(r.sort_order),
    createdAt: Number(r.created_at)
  }));

  const projectNotes = (
    db
      .prepare('SELECT id, project_id, text, created_at, updated_at FROM project_notes')
      .all() as Array<{
      id: string;
      project_id: string;
      text: string;
      created_at: number;
      updated_at: number;
    }>
  ).map((r) => ({
    id: r.id,
    projectId: r.project_id,
    text: r.text,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  }));

  const autoApproveRules = (
    db
      .prepare(
        'SELECT account_id, enabled, smart, warned, trusted_sites_json, trusted_categories_json, trusted_chats_json, updated_at FROM auto_approve_rules'
      )
      .all() as Array<{
      account_id: string;
      enabled: number;
      smart: number;
      warned: number;
      trusted_sites_json: string;
      trusted_categories_json: string;
      trusted_chats_json: string;
      updated_at: number;
    }>
  ).map((r) => ({
    accountId: r.account_id,
    enabled: Boolean(r.enabled),
    smart: Boolean(r.smart),
    warned: Boolean(r.warned),
    trustedSitesJson: r.trusted_sites_json,
    trustedCategoriesJson: r.trusted_categories_json,
    trustedChatsJson: r.trusted_chats_json,
    updatedAt: Number(r.updated_at)
  }));

  const mediaPermissions = (
    db
      .prepare('SELECT account_id, host, kind, decision, updated_at FROM media_permissions')
      .all() as Array<{
      account_id: string;
      host: string;
      kind: BackupMediaPermissionRecord['kind'];
      decision: BackupMediaPermissionRecord['decision'];
      updated_at: number;
    }>
  ).map((r) => ({
    accountId: r.account_id,
    host: r.host,
    kind: r.kind,
    decision: r.decision,
    updatedAt: Number(r.updated_at)
  }));

  const exported = await vault.exportAll();
  const referencedRefs = new Set(
    networkProfiles.map((p) => p.secretRef).filter((ref): ref is string => Boolean(ref))
  );
  const unreadableReferenced = exported.unreadableRefs.filter((ref) => referencedRefs.has(ref));
  if (unreadableReferenced.length > 0) {
    throw new Error('One or more stored profile secrets cannot be decrypted on this machine.');
  }

  const vaultEntries: Record<string, string> = {};
  for (const ref of referencedRefs) {
    if (exported.entries[ref] !== undefined) {
      vaultEntries[ref] = exported.entries[ref];
    }
  }

  return {
    appVersion,
    exportedAt: Math.trunc(now / 1000),
    settings,
    folders,
    networkProfiles,
    accounts,
    projects,
    projectChats,
    projectNotes,
    autoApproveRules,
    mediaPermissions,
    vaultEntries
  };
}

export async function importBackupToDb(
  db: SqliteDatabase,
  vault: AsyncVault,
  payloadInput: BackupPayload
): Promise<{ accounts: number; folders: number; projects: number; networkProfiles: number }> {
  const payload = validateBackupPayload(payloadInput);

  const existingProfileRows = db
    .prepare('SELECT secret_ref FROM network_profiles WHERE secret_ref IS NOT NULL')
    .all() as Array<{ secret_ref: string | null }>;
  const oldProfileRefs = existingProfileRows
    .map((row) => (typeof row.secret_ref === 'string' ? row.secret_ref.trim() : ''))
    .filter(Boolean);

  // Snapshot existing vault values for keys that will be overwritten so DB failures can roll back cleanly.
  const incomingVaultKeys = Object.keys(payload.vaultEntries);
  const previousVaultValues: Record<string, string> = {};
  const newlyAddedVaultKeys: string[] = [];
  for (const ref of incomingVaultKeys) {
    try {
      const prev = await vault.get(ref);
      if (prev !== null) {
        previousVaultValues[ref] = prev;
      } else {
        newlyAddedVaultKeys.push(ref);
      }
    } catch {
      // Unreadable pre-existing entry; cannot restore prior plaintext on rollback.
    }
  }

  // Stage incoming vault secrets BEFORE mutating SQLite so vault write failures leave DB untouched.
  if (incomingVaultKeys.length > 0) {
    try {
      await vault.mergeScoped([], payload.vaultEntries);
    } catch (err) {
      throw new Error(
        `Failed to update encrypted vault during backup import: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const existingSettings = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const preservedLocalSettings: Record<string, string> = {};
    for (const row of existingSettings) {
      if (row.key === 'mobile_relay_room_id') {
        continue;
      }
      if (isLocalPreservedSettingKey(row.key)) {
        preservedLocalSettings[row.key] =
          row.key === 'mobile_relay_enabled' ? '0' : row.value;
      }
    }

    db.exec('DELETE FROM media_permissions');
    db.exec('DELETE FROM auto_approve_rules');
    db.exec('DELETE FROM project_notes');
    db.exec('DELETE FROM project_chats');
    db.exec('DELETE FROM projects');
    db.exec('DELETE FROM accounts');
    db.exec('DELETE FROM network_profiles');
    db.exec('DELETE FROM folders');
    db.exec('DELETE FROM settings');

    const upsertSetting = db.prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
    );
    for (const [k, v] of Object.entries(preservedLocalSettings)) {
      upsertSetting.run(k, v);
    }
    for (const [k, v] of Object.entries(payload.settings)) {
      if (k === 'download_dir' || k === 'mobile_relay_room_id') {
        continue;
      }
      if (k === 'mobile_relay_enabled') {
        upsertSetting.run(k, '0');
        continue;
      }
      if (isLocalPreservedSettingKey(k) && Object.prototype.hasOwnProperty.call(preservedLocalSettings, k)) {
        continue;
      }
      upsertSetting.run(k, v);
    }

    const insertFolder = db.prepare(
      'INSERT INTO folders(id, name, sort_order, collapsed, created_at) VALUES(?, ?, ?, ?, ?)'
    );
    for (const f of payload.folders) {
      insertFolder.run(f.id, f.name, f.sortOrder, f.collapsed ? 1 : 0, f.createdAt);
    }

    const insertProfile = db.prepare(
      `INSERT INTO network_profiles(
        id, kind, label, host, port, country_hint, front_proxy, tofu_fingerprint, secret_ref, config_hash, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of payload.networkProfiles) {
      insertProfile.run(
        p.id,
        p.kind,
        p.label,
        p.host,
        p.port,
        p.countryHint,
        p.frontProxy,
        p.tofuFingerprint,
        p.secretRef,
        p.configHash,
        p.createdAt,
        p.updatedAt
      );
    }

    const insertAccount = db.prepare(
      `INSERT INTO accounts(
        id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned,
        route_mode, route_profile_id, isolation_json, last_url, last_active_at,
        weekly_used_pct, additional_millions, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const a of payload.accounts) {
      insertAccount.run(
        a.id,
        a.name,
        a.partitionKey,
        a.folderId,
        a.email,
        a.emailAutofill ? 1 : 0,
        a.sleeping ? 1 : 0,
        a.pinned ? 1 : 0,
        a.routeMode,
        a.routeProfileId,
        a.isolationJson,
        a.lastUrl,
        a.lastActiveAt,
        a.weeklyUsedPct,
        a.additionalMillions,
        a.createdAt,
        a.updatedAt
      );
    }

    const insertProject = db.prepare(
      'INSERT INTO projects(id, name, sort_order, collapsed, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)'
    );
    for (const p of payload.projects) {
      insertProject.run(p.id, p.name, p.sortOrder, p.collapsed ? 1 : 0, p.createdAt, p.updatedAt);
    }

    const insertChat = db.prepare(
      'INSERT INTO project_chats(id, project_id, title, url, account_id, tags_json, status, sort_order, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const c of payload.projectChats) {
      insertChat.run(
        c.id,
        c.projectId,
        c.title,
        c.url,
        c.accountId,
        c.tagsJson,
        c.status,
        c.sortOrder,
        c.createdAt
      );
    }

    const insertNote = db.prepare(
      'INSERT INTO project_notes(id, project_id, text, created_at, updated_at) VALUES(?, ?, ?, ?, ?)'
    );
    for (const n of payload.projectNotes) {
      insertNote.run(n.id, n.projectId, n.text, n.createdAt, n.updatedAt);
    }

    const insertRule = db.prepare(
      `INSERT INTO auto_approve_rules(
        account_id, enabled, smart, warned, trusted_sites_json, trusted_categories_json, trusted_chats_json, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of payload.autoApproveRules) {
      insertRule.run(
        r.accountId,
        0,
        0,
        r.warned ? 1 : 0,
        r.trustedSitesJson,
        r.trustedCategoriesJson,
        r.trustedChatsJson,
        r.updatedAt
      );
    }

    const insertMedia = db.prepare(
      'INSERT INTO media_permissions(account_id, host, kind, decision, updated_at) VALUES(?, ?, ?, ?, ?)'
    );
    for (const m of payload.mediaPermissions) {
      insertMedia.run(m.accountId, m.host, m.kind, 'block', m.updatedAt);
    }

    // Reconcile/detach removed account_id references in unbacked Phase 2-4 tables atomically.
    const importedAccountIds = payload.accounts.map((a) => a.id);
    const nowMs = Date.now();
    const placeholders = importedAccountIds.map(() => '?').join(', ');

    if (tableExists(db, 'group_chat_members')) {
      if (importedAccountIds.length === 0) {
        db.prepare(
          "DELETE FROM group_chat_members WHERE account_id IS NOT NULL AND account_id != ''"
        ).run();
      } else {
        db.prepare(
          `DELETE FROM group_chat_members WHERE account_id IS NOT NULL AND account_id != '' AND account_id NOT IN (${placeholders})`
        ).run(...importedAccountIds);
      }
    }

    if (tableExists(db, 'employees')) {
      if (importedAccountIds.length === 0) {
        db.prepare(
          "UPDATE employees SET account_id = NULL, sync_error = NULL, sync_error_at = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != ''"
        ).run(nowMs);
      } else {
        db.prepare(
          `UPDATE employees SET account_id = NULL, sync_error = NULL, sync_error_at = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != '' AND account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
      }
    }

    if (tableExists(db, 'jobs')) {
      if (importedAccountIds.length === 0) {
        db.prepare(
          "UPDATE jobs SET state = 'cancelled', error_message = 'Account removed during backup import.', state_until = NULL, account_id = NULL, bound_account_id = NULL, updated_at = ?, rev = rev + 1 WHERE state NOT IN ('completed', 'failed', 'cancelled') AND bound_account_id IS NOT NULL AND bound_account_id != ''"
        ).run(nowMs);
        db.prepare(
          "UPDATE jobs SET account_pref = 'auto', updated_at = ?, rev = rev + 1 WHERE state NOT IN ('completed', 'failed', 'cancelled') AND account_pref != 'auto'"
        ).run(nowMs);
        db.prepare(
          "UPDATE jobs SET account_id = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != ''"
        ).run(nowMs);
        db.prepare(
          "UPDATE jobs SET bound_account_id = NULL, updated_at = ?, rev = rev + 1 WHERE bound_account_id IS NOT NULL AND bound_account_id != ''"
        ).run(nowMs);
      } else {
        db.prepare(
          `UPDATE jobs SET state = 'cancelled', error_message = 'Account removed during backup import.', state_until = NULL, account_id = NULL, bound_account_id = NULL, updated_at = ?, rev = rev + 1 WHERE state NOT IN ('completed', 'failed', 'cancelled') AND bound_account_id IS NOT NULL AND bound_account_id != '' AND bound_account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
        db.prepare(
          `UPDATE jobs SET account_pref = 'auto', updated_at = ?, rev = rev + 1 WHERE state NOT IN ('completed', 'failed', 'cancelled') AND account_pref != 'auto' AND account_pref NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
        db.prepare(
          `UPDATE jobs SET account_id = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != '' AND account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
        db.prepare(
          `UPDATE jobs SET bound_account_id = NULL, updated_at = ?, rev = rev + 1 WHERE bound_account_id IS NOT NULL AND bound_account_id != '' AND bound_account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
      }
    }

    if (tableExists(db, 'muse_conversations')) {
      if (importedAccountIds.length === 0) {
        db.prepare('DELETE FROM muse_conversations').run();
      } else {
        db.prepare(
          `DELETE FROM muse_conversations WHERE account_id NOT IN (${placeholders})`
        ).run(...importedAccountIds);
      }
    }

    if (tableExists(db, 'extend_chains')) {
      if (importedAccountIds.length === 0) {
        db.prepare(
          "UPDATE extend_chains SET status = 'stopped', reason = 'Account removed during backup import.', account_id = NULL, updated_at = ?, rev = rev + 1 WHERE status IN ('running', 'waiting', 'needs_review') AND account_id IS NOT NULL AND account_id != ''"
        ).run(nowMs);
        db.prepare(
          "UPDATE extend_chains SET account_id = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != ''"
        ).run(nowMs);
      } else {
        db.prepare(
          `UPDATE extend_chains SET status = 'stopped', reason = 'Account removed during backup import.', account_id = NULL, updated_at = ?, rev = rev + 1 WHERE status IN ('running', 'waiting', 'needs_review') AND account_id IS NOT NULL AND account_id != '' AND account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
        db.prepare(
          `UPDATE extend_chains SET account_id = NULL, updated_at = ?, rev = rev + 1 WHERE account_id IS NOT NULL AND account_id != '' AND account_id NOT IN (${placeholders})`
        ).run(nowMs, ...importedAccountIds);
      }
    }

    if (tableExists(db, 'remote_sources')) {
      if (importedAccountIds.length === 0) {
        db.prepare("UPDATE remote_sources SET status = 'removed'").run();
      } else {
        db.prepare(
          `UPDATE remote_sources SET status = 'removed' WHERE owner_account_id NOT IN (${placeholders})`
        ).run(...importedAccountIds);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Already rolled back.
    }
    if (newlyAddedVaultKeys.length > 0 || Object.keys(previousVaultValues).length > 0) {
      try {
        await vault.mergeScoped(newlyAddedVaultKeys, previousVaultValues);
      } catch {
        // Best-effort vault rollback after DB transaction failure.
      }
    }
    throw err;
  }

  const incomingKeySet = new Set(incomingVaultKeys);
  const staleProfileRefs = oldProfileRefs.filter((ref) => !incomingKeySet.has(ref));
  if (staleProfileRefs.length > 0) {
    try {
      await vault.mergeScoped(staleProfileRefs, {});
    } catch (err) {
      throw new Error(
        `Backup imported into database, but pruning obsolete vault profile secrets failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    accounts: payload.accounts.length,
    folders: payload.folders.length,
    projects: payload.projects.length,
    networkProfiles: payload.networkProfiles.length
  };
}
