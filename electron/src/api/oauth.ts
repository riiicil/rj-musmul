// OAuth 2.1 Authorization Server for RJ Musmul Agent API.
// Pure Node built-ins only (node:crypto, node:http) — zero external dependencies.
// Implements:
// - RFC 7591 Dynamic Client Registration (loopback http or https redirects only, stale eviction)
// - RFC 7636 PKCE S256 (plain rejected)
// - 6-digit pairing-code consent gate with attempt limit and explicit opt-in staff scope checkbox
// - Pure Node ES256 (P-256) JWK keypair + RFC 7515 JWT sign/verify (ieee-p1363)
// - Rotating refresh tokens with reuse detection (entire family revoked on replay) & no scope widening
// - RFC 9728 Protected Resource Metadata + RFC 8414 Authorization Server Metadata + JWKS + RFC 7009 Revocation
// - Self-contained dark English HTML consent UI with strict CSP and meta-refresh completion

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomBytes,
  type JsonWebKey
} from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SqliteDatabase } from '../storage/db';
import {
  API_SCOPE_LABEL,
  ApiError,
  scopeAllows,
  sha256Hex,
  timingSafeStringEqual,
  widestScope,
  type ApiScope,
  type KeyCtx
} from './types';

// ------------------------------------------------------------------ constants & pure helpers

export const OAUTH_ACCESS_TTL_S = 3600;
export const OAUTH_REFRESH_TTL_S = 30 * 86_400;
export const OAUTH_CODE_TTL_S = 300;
export const OAUTH_CONSENT_TTL_S = 600;
export const OAUTH_CONSENT_TRIES_MAX = 5;
export const OAUTH_CLIENT_MAX = 50;
export const OAUTH_CLIENT_IDLE_S = 600;
export const OAUTH_CLIENT_NAME_MAX = 60;
export const OAUTH_BODY_MAX = 64 * 1024;
export const VAULT_OAUTH_KEYS = 'oauth-es256';

export const OAUTH_SCOPES = ['read', 'generate', 'staff'] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export const OAUTH_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
export const OAUTH_RESPONSE_TYPES = ['code'] as const;

export const OAUTH_SCOPE_LABEL: Record<OAuthScope, string> = {
  read: API_SCOPE_LABEL.read,
  generate: API_SCOPE_LABEL.generate,
  staff: API_SCOPE_LABEL.staff
};

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const GRANTS_ALLOWED = new Set<string>(OAUTH_GRANT_TYPES);

export const b64url = (input: Buffer | string): string =>
  (typeof input === 'string' ? Buffer.from(input, 'utf8') : input).toString('base64url');

export const unb64url = (input: string): Buffer => Buffer.from(input, 'base64url');

export function looksLikeJwt(token: string): boolean {
  return JWT_RE.test(token);
}

export function opaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Unbiased 6-digit numeric pairing code using rejection sampling. */
export function numericCode(len = 6, rand: (n: number) => Buffer = randomBytes): string {
  let out = '';
  while (out.length < len) {
    for (const b of rand(len * 2)) {
      if (b >= 250) {
        continue;
      }
      out += String(b % 10);
      if (out.length === len) {
        break;
      }
    }
  }
  return out;
}

export function digestSha256(value: string): string {
  return sha256Hex(value);
}

export function digestMatches(given: string, storedHex: string | null): boolean {
  const actual = digestSha256(given);
  const expected = storedHex ?? '0'.repeat(64);
  return timingSafeStringEqual(actual, expected);
}

export function pkceChallenge(verifier: string, method: string): string | null {
  if (method !== 'S256') {
    return null;
  }
  if (!B64URL_RE.test(verifier) || verifier.length < 43 || verifier.length > 128) {
    return null;
  }
  return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

export function pkceMatches(verifier: string, challenge: string, method: string): boolean {
  const computed = pkceChallenge(verifier, method);
  if (computed === null) {
    return false;
  }
  return timingSafeStringEqual(computed, challenge);
}

/** Allows only https origins or loopback http origins; rejects fragments, whitespace, javascript:, data:. */
export function validRedirectUri(uri: string): boolean {
  if (!uri || uri.length > 512 || /[\s\r\n]/.test(uri)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.hash) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return true;
  }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return true;
  }
  return false;
}

export function redirectAllowed(registered: readonly string[], requested: string): boolean {
  return registered.includes(requested);
}

export function originOf(uri: string): string | null {
  try {
    return new URL(uri).origin;
  } catch {
    return null;
  }
}

export function parseOAuthScopes(raw: string | null | undefined): OAuthScope[] {
  const want = new Set((raw ?? '').split(/[\s,]+/).filter(Boolean));
  return OAUTH_SCOPES.filter((s) => want.has(s));
}

export function unknownOAuthScopes(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .filter((s) => s.length > 0 && !(OAUTH_SCOPES as readonly string[]).includes(s));
}

export function scopeText(scopes: readonly string[]): string {
  return scopes.join(' ');
}

export function apiScopeOf(scopes: readonly string[]): ApiScope {
  return widestScope(scopes);
}

export function parseForm(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of body.split('&')) {
    if (!pair) {
      continue;
    }
    const idx = pair.indexOf('=');
    const k = (idx < 0 ? pair : pair.slice(0, idx)).replace(/\+/g, ' ');
    const v = idx < 0 ? '' : pair.slice(idx + 1).replace(/\+/g, ' ');
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function cleanClientName(raw: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = (raw ?? '').replace(/[\u0000-\u001f\u007f<>"]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, OAUTH_CLIENT_NAME_MAX) || 'Agent Client';
}

// ------------------------------------------------------------------ metadata (RFC 9728 & RFC 8414)

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: string[];
  scopes_supported: string[];
  resource_name: string;
  resource_documentation: string;
}

export function protectedResourceMetadata(base: string, mcpPath = '/mcp'): ProtectedResourceMetadata {
  return {
    resource: `${base}${mcpPath}`,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    scopes_supported: [...OAUTH_SCOPES],
    resource_name: 'RJ Musmul',
    resource_documentation: `${base}/v1/openapi.json`
  };
}

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  registration_endpoint: string;
  scopes_supported: string[];
  response_types_supported: string[];
  grant_types_supported: string[];
  code_challenge_methods_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  token_endpoint_auth_signing_alg_values_supported: string[];
  revocation_endpoint: string;
  service_documentation: string;
}

export function authorizationServerMetadata(base: string): AuthorizationServerMetadata {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    jwks_uri: `${base}/oauth/jwks`,
    registration_endpoint: `${base}/oauth/register`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: [...OAUTH_RESPONSE_TYPES],
    grant_types_supported: [...OAUTH_GRANT_TYPES],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    token_endpoint_auth_signing_alg_values_supported: [],
    revocation_endpoint: `${base}/oauth/revoke`,
    service_documentation: `${base}/v1/openapi.json`
  };
}

export function bearerChallenge(base: string, error: 'missing_token' | 'invalid_token'): string {
  return `Bearer realm="rj-musmul", error="${error}", resource_metadata="${base}/.well-known/oauth-protected-resource"`;
}

// ------------------------------------------------------------------ ES256 keys & JWT (pure node:crypto)

export interface SecretStore {
  set(key: string, value: string): void;
  get(key: string): string | null;
}

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  alg: 'ES256';
  use: 'sig';
  kid: string;
}

export interface PrivateJwk extends PublicJwk {
  d: string;
}

export interface KeyPair {
  kid: string;
  privateJwk: PrivateJwk;
  jwk: PublicJwk;
  sign(payload: string): string;
  verify(payload: string, signature: string): boolean;
}

export function jwkThumbprint(jwk: Pick<PublicJwk, 'crv' | 'kty' | 'x' | 'y'>): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(canonical, 'utf8').digest('base64url').slice(0, 16);
}

function makeKeyPairFromPrivateJwk(privateJwk: PrivateJwk): KeyPair {
  const jwk: PublicJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: privateJwk.x,
    y: privateJwk.y,
    alg: 'ES256',
    use: 'sig',
    kid: privateJwk.kid || jwkThumbprint(privateJwk)
  };
  const normalizedPrivate: PrivateJwk = { ...jwk, d: privateJwk.d };
  const privateKeyObj = createPrivateKey({ key: normalizedPrivate as unknown as JsonWebKey, format: 'jwk' });
  const publicKeyObj = createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' });

  return {
    kid: jwk.kid,
    privateJwk: normalizedPrivate,
    jwk,
    sign(payload: string): string {
      const signer = createSign('sha256');
      signer.update(payload, 'utf8');
      signer.end();
      const sig = signer.sign({ key: privateKeyObj, dsaEncoding: 'ieee-p1363' });
      return sig.toString('base64url');
    },
    verify(payload: string, signature: string): boolean {
      const sig = Buffer.from(signature, 'base64url');
      if (sig.length !== 64) {
        return false;
      }
      try {
        const verifier = createVerify('sha256');
        verifier.update(payload, 'utf8');
        verifier.end();
        return verifier.verify({ key: publicKeyObj, dsaEncoding: 'ieee-p1363' }, sig);
      } catch {
        return false;
      }
    }
  };
}

export function createEphemeralKeyPair(): KeyPair {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const exported = privateKey.export({ format: 'jwk' }) as {
    kty: string;
    crv: string;
    x: string;
    y: string;
    d: string;
  };
  const kid = jwkThumbprint({ kty: 'EC', crv: 'P-256', x: exported.x, y: exported.y });
  return makeKeyPairFromPrivateJwk({
    kty: 'EC',
    crv: 'P-256',
    x: exported.x,
    y: exported.y,
    d: exported.d,
    alg: 'ES256',
    use: 'sig',
    kid
  });
}

export function loadOrCreateKeyPair(vault: SecretStore): KeyPair {
  let stored: string | null;
  try {
    stored = vault.get(VAULT_OAUTH_KEYS);
  } catch {
    return createEphemeralKeyPair();
  }
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as { privateJwk?: Partial<PrivateJwk> };
      const pj = parsed.privateJwk;
      if (pj && pj.kty === 'EC' && pj.crv === 'P-256' && pj.x && pj.y && pj.d) {
        return makeKeyPairFromPrivateJwk({
          kty: 'EC',
          crv: 'P-256',
          x: pj.x,
          y: pj.y,
          d: pj.d,
          alg: 'ES256',
          use: 'sig',
          kid: pj.kid || jwkThumbprint({ kty: 'EC', crv: 'P-256', x: pj.x, y: pj.y })
        });
      }
    } catch {
      // Regenerate if corrupt.
    }
  }
  const pair = createEphemeralKeyPair();
  vault.set(VAULT_OAUTH_KEYS, JSON.stringify({ privateJwk: pair.privateJwk, jwk: pair.jwk }));
  return pair;
}

export function verifyWithJwk(payload: string, signature: string, jwk: PublicJwk): boolean {
  const sig = Buffer.from(signature, 'base64url');
  if (sig.length !== 64) {
    return false;
  }
  try {
    const key = createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' });
    const verifier = createVerify('sha256');
    verifier.update(payload, 'utf8');
    verifier.end();
    return verifier.verify({ key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch {
    return false;
  }
}

export interface AccessClaims {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  nbf: number;
  exp: number;
  jti: string;
  client_id: string;
  scope: string;
}

export type JwtVerifyResult =
  | { ok: true; claims: AccessClaims; jti: string }
  | { ok: false; error: 'invalid_token' };

const encodeJsonB64 = (obj: unknown): string => b64url(JSON.stringify(obj));

export function signAccessToken(keys: KeyPair, claims: AccessClaims): string {
  const header = encodeJsonB64({ alg: 'ES256', kid: keys.kid, typ: 'JWT' });
  const payload = encodeJsonB64(claims);
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${keys.sign(signingInput)}`;
}

export function splitJwt(token: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  body: string;
  signature: string;
} | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null;
  }
  try {
    const header = JSON.parse(unb64url(parts[0]).toString('utf8')) as Record<string, unknown>;
    const payload = JSON.parse(unb64url(parts[1]).toString('utf8')) as Record<string, unknown>;
    return { header, payload, body: `${parts[0]}.${parts[1]}`, signature: parts[2] };
  } catch {
    return null;
  }
}

export function verifyJwtSignature(
  token: string,
  keys: KeyPair
): JwtVerifyResult {
  const jws = splitJwt(token);
  if (!jws) {
    return { ok: false, error: 'invalid_token' };
  }
  if (jws.header.alg !== 'ES256') {
    return { ok: false, error: 'invalid_token' };
  }
  if (!keys.verify(jws.body, jws.signature)) {
    return { ok: false, error: 'invalid_token' };
  }
  const c = jws.payload as Partial<AccessClaims>;
  if (
    typeof c.iss !== 'string' ||
    typeof c.sub !== 'string' ||
    typeof c.jti !== 'string' ||
    typeof c.client_id !== 'string'
  ) {
    return { ok: false, error: 'invalid_token' };
  }
  return { ok: true, claims: c as AccessClaims, jti: c.jti };
}

export function verifyAccessTokenJwt(
  token: string,
  keys: KeyPair,
  expect: { iss?: string; aud?: string; now: number }
): JwtVerifyResult {
  const signed = verifyJwtSignature(token, keys);
  if (!signed.ok) {
    return signed;
  }
  const c = signed.claims;
  if (expect.iss !== undefined && c.iss !== expect.iss) {
    return { ok: false, error: 'invalid_token' };
  }
  if (expect.aud !== undefined && c.aud !== expect.aud) {
    return { ok: false, error: 'invalid_token' };
  }
  if (typeof c.exp !== 'number' || c.exp * 1000 <= expect.now) {
    return { ok: false, error: 'invalid_token' };
  }
  if (typeof c.nbf === 'number' && c.nbf * 1000 > expect.now) {
    return { ok: false, error: 'invalid_token' };
  }
  if (typeof c.iat === 'number' && c.iat * 1000 > expect.now + 60_000) {
    return { ok: false, error: 'invalid_token' };
  }
  return signed;
}

// ------------------------------------------------------------------ SQLite store

type Row = Record<string, unknown>;
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const strOr = (v: unknown, fallback = ''): string => (v === null || v === undefined ? fallback : String(v));
const parseJson = <T>(v: unknown, fallback: T): T => {
  try {
    return JSON.parse(strOr(v)) as T;
  } catch {
    return fallback;
  }
};
const changesCount = (res: unknown): number =>
  Number((res as { changes?: number | bigint } | undefined)?.changes ?? 0);

export interface OAuthClientRow {
  id: string;
  name: string;
  redirectUris: string[];
  scope: string[];
  grantTypes: string[];
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface OAuthCodeRow {
  id: string;
  clientId: string;
  redirectUri: string;
  scope: string[];
  codeSha256: string;
  challenge: string;
  method: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

export interface OAuthTokenRow {
  id: string;
  clientId: string;
  family: string;
  scope: string[];
  refreshSha256: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  replacedAt: number | null;
}

export interface OAuthConsentRow {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scope: string[];
  challenge: string;
  method: string;
  state: string | null;
  pairing: string;
  tries: number;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
  decision: string | null;
}

const mapClient = (r: Row): OAuthClientRow => ({
  id: strOr(r.id),
  name: strOr(r.name),
  redirectUris: parseJson<string[]>(r.redirect_uris, []),
  scope: parseJson<string[]>(r.scope, []),
  grantTypes: parseJson<string[]>(r.grant_types, ['authorization_code', 'refresh_token']),
  createdAt: Number(r.created_at),
  lastUsedAt: numOrNull(r.last_used_at),
  revokedAt: numOrNull(r.revoked_at)
});

const mapCode = (r: Row): OAuthCodeRow => ({
  id: strOr(r.id),
  clientId: strOr(r.client_id),
  redirectUri: strOr(r.redirect_uri),
  scope: parseJson<string[]>(r.scope, []),
  codeSha256: strOr(r.code_sha256),
  challenge: strOr(r.challenge),
  method: strOr(r.method),
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  usedAt: numOrNull(r.used_at)
});

const mapToken = (r: Row): OAuthTokenRow => ({
  id: strOr(r.id),
  clientId: strOr(r.client_id),
  family: strOr(r.family),
  scope: parseJson<string[]>(r.scope, []),
  refreshSha256: strOr(r.refresh_sha256),
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  lastUsedAt: numOrNull(r.last_used_at),
  revokedAt: numOrNull(r.revoked_at),
  replacedAt: numOrNull(r.replaced_at)
});

const mapConsent = (r: Row): OAuthConsentRow => ({
  id: strOr(r.id),
  clientId: strOr(r.client_id),
  clientName: strOr(r.client_name),
  redirectUri: strOr(r.redirect_uri),
  scope: parseJson<string[]>(r.scope, []),
  challenge: strOr(r.challenge),
  method: strOr(r.method),
  state: r.state === null || r.state === undefined ? null : strOr(r.state),
  pairing: strOr(r.pairing),
  tries: Number(r.tries ?? 0),
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  decidedAt: numOrNull(r.decided_at),
  decision: r.decision === null || r.decision === undefined ? null : strOr(r.decision)
});

export class OAuthStore {
  constructor(private readonly db: SqliteDatabase) {}

  insertClient(c: {
    id: string;
    name: string;
    redirectUris: string[];
    scope: string[];
    grantTypes: string[];
    now: number;
  }): OAuthClientRow {
    this.db
      .prepare(
        'INSERT INTO oauth_clients(id,name,redirect_uris,scope,grant_types,created_at) VALUES(?,?,?,?,?,?)'
      )
      .run(
        c.id,
        c.name,
        JSON.stringify(c.redirectUris),
        JSON.stringify(c.scope),
        JSON.stringify(c.grantTypes),
        c.now
      );
    return this.getClient(c.id)!;
  }

  getClient(id: string): OAuthClientRow | null {
    const r = this.db.prepare('SELECT * FROM oauth_clients WHERE id=?').get(id) as Row | undefined;
    return r ? mapClient(r) : null;
  }

  listClients(): OAuthClientRow[] {
    return (
      this.db.prepare('SELECT * FROM oauth_clients ORDER BY created_at DESC').all() as Row[]
    ).map(mapClient);
  }

  activeClientCount(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM oauth_clients WHERE revoked_at IS NULL')
      .get() as Row;
    return Number(row.n ?? 0);
  }

  staleClient(now: number, before: number): OAuthClientRow | null {
    const r = this.db
      .prepare(
        `SELECT * FROM oauth_clients c WHERE c.revoked_at IS NULL AND COALESCE(c.last_used_at, c.created_at) < ?
           AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id=c.id AND t.revoked_at IS NULL AND t.expires_at > ?)
           AND NOT EXISTS (SELECT 1 FROM oauth_consents k WHERE k.client_id=c.id AND k.decided_at IS NULL AND k.expires_at > ?)
           AND NOT EXISTS (SELECT 1 FROM oauth_codes d WHERE d.client_id=c.id AND d.used_at IS NULL AND d.expires_at > ?)
         ORDER BY COALESCE(c.last_used_at, c.created_at) ASC, c.created_at ASC, c.rowid ASC LIMIT 1`
      )
      .get(before, now, now, now) as Row | undefined;
    return r ? mapClient(r) : null;
  }

  deleteClient(id: string): void {
    for (const table of ['oauth_tokens', 'oauth_codes', 'oauth_consents']) {
      this.db.prepare(`DELETE FROM ${table} WHERE client_id=?`).run(id);
    }
    this.db.prepare('DELETE FROM oauth_clients WHERE id=?').run(id);
  }

  touchClient(id: string, now: number): void {
    this.db.prepare('UPDATE oauth_clients SET last_used_at=? WHERE id=?').run(now, id);
  }

  revokeClient(id: string, now: number): boolean {
    return (
      changesCount(
        this.db
          .prepare('UPDATE oauth_clients SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
          .run(now, id)
      ) > 0
    );
  }

  insertCode(c: {
    id: string;
    clientId: string;
    redirectUri: string;
    scope: string[];
    codeSha256: string;
    challenge: string;
    method: string;
    now: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(
        'INSERT INTO oauth_codes(id,client_id,redirect_uri,scope,code_sha256,challenge,method,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)'
      )
      .run(
        c.id,
        c.clientId,
        c.redirectUri,
        JSON.stringify(c.scope),
        c.codeSha256,
        c.challenge,
        c.method,
        c.now,
        c.expiresAt
      );
  }

  consumeCode(codeSha256: string, now: number): OAuthCodeRow | null {
    const r = this.db
      .prepare('SELECT * FROM oauth_codes WHERE code_sha256=?')
      .get(codeSha256) as Row | undefined;
    if (!r) {
      return null;
    }
    const row = mapCode(r);
    if (row.usedAt !== null || row.expiresAt <= now) {
      return null;
    }
    const changed = changesCount(
      this.db
        .prepare('UPDATE oauth_codes SET used_at=? WHERE id=? AND used_at IS NULL')
        .run(now, row.id)
    );
    return changed > 0 ? row : null;
  }

  insertToken(t: {
    id: string;
    clientId: string;
    family: string;
    scope: string[];
    refreshSha256: string;
    now: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(
        'INSERT INTO oauth_tokens(id,client_id,family,scope,refresh_sha256,created_at,expires_at) VALUES(?,?,?,?,?,?,?)'
      )
      .run(t.id, t.clientId, t.family, JSON.stringify(t.scope), t.refreshSha256, t.now, t.expiresAt);
  }

  tokenByRefresh(refreshSha256: string): OAuthTokenRow | null {
    const r = this.db
      .prepare('SELECT * FROM oauth_tokens WHERE refresh_sha256=?')
      .get(refreshSha256) as Row | undefined;
    return r ? mapToken(r) : null;
  }

  tokenById(id: string): OAuthTokenRow | null {
    const r = this.db.prepare('SELECT * FROM oauth_tokens WHERE id=?').get(id) as Row | undefined;
    return r ? mapToken(r) : null;
  }

  markReplaced(id: string, now: number): void {
    this.db
      .prepare('UPDATE oauth_tokens SET replaced_at=? WHERE id=? AND replaced_at IS NULL')
      .run(now, id);
  }

  touchToken(id: string, now: number): void {
    this.db.prepare('UPDATE oauth_tokens SET last_used_at=? WHERE id=?').run(now, id);
  }

  revokeToken(id: string, now: number): boolean {
    return (
      changesCount(
        this.db
          .prepare('UPDATE oauth_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
          .run(now, id)
      ) > 0
    );
  }

  revokeFamily(family: string, now: number): number {
    return changesCount(
      this.db
        .prepare('UPDATE oauth_tokens SET revoked_at=? WHERE family=? AND revoked_at IS NULL')
        .run(now, family)
    );
  }

  revokeClientTokens(clientId: string, now: number): number {
    return changesCount(
      this.db
        .prepare('UPDATE oauth_tokens SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL')
        .run(now, clientId)
    );
  }

  activeTokensForClient(clientId: string): OAuthTokenRow[] {
    return (
      this.db
        .prepare('SELECT * FROM oauth_tokens WHERE client_id=? AND revoked_at IS NULL ORDER BY created_at DESC')
        .all(clientId) as Row[]
    ).map(mapToken);
  }

  insertConsent(c: {
    id: string;
    clientId: string;
    clientName: string;
    redirectUri: string;
    scope: string[];
    challenge: string;
    method: string;
    state: string | null;
    pairing: string;
    now: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO oauth_consents(id,client_id,client_name,redirect_uri,scope,challenge,method,state,pairing,created_at,expires_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        c.id,
        c.clientId,
        c.clientName,
        c.redirectUri,
        JSON.stringify(c.scope),
        c.challenge,
        c.method,
        c.state,
        c.pairing,
        c.now,
        c.expiresAt
      );
  }

  getConsent(id: string): OAuthConsentRow | null {
    const r = this.db.prepare('SELECT * FROM oauth_consents WHERE id=?').get(id) as Row | undefined;
    return r ? mapConsent(r) : null;
  }

  pendingConsents(now: number): OAuthConsentRow[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM oauth_consents WHERE decided_at IS NULL AND expires_at > ? ORDER BY created_at DESC, rowid DESC LIMIT 5'
        )
        .all(now) as Row[]
    ).map(mapConsent);
  }

  bumpConsentTries(id: string): number {
    this.db.prepare('UPDATE oauth_consents SET tries=tries+1 WHERE id=?').run(id);
    const r = this.db.prepare('SELECT tries FROM oauth_consents WHERE id=?').get(id) as Row | undefined;
    return r ? Number(r.tries ?? 0) : OAUTH_CONSENT_TRIES_MAX;
  }

  decideConsent(id: string, decision: 'approve' | 'deny', now: number): boolean {
    return (
      changesCount(
        this.db
          .prepare('UPDATE oauth_consents SET decided_at=?, decision=? WHERE id=? AND decided_at IS NULL')
          .run(now, decision, id)
      ) > 0
    );
  }

  prune(now: number): number {
    let n = changesCount(this.db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(now));
    n += changesCount(
      this.db
        .prepare('DELETE FROM oauth_consents WHERE decided_at IS NOT NULL OR expires_at < ?')
        .run(now)
    );
    n += changesCount(this.db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(now));
    const unusedCutoff = now - OAUTH_CLIENT_IDLE_S * 1000;
    n += changesCount(
      this.db
        .prepare(
          `DELETE FROM oauth_clients AS c
            WHERE (c.revoked_at IS NOT NULL OR COALESCE(c.last_used_at, c.created_at) < ?)
              AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id=c.id AND t.revoked_at IS NULL AND t.expires_at > ?)
              AND NOT EXISTS (SELECT 1 FROM oauth_consents k WHERE k.client_id=c.id AND k.decided_at IS NULL AND k.expires_at > ?)
              AND NOT EXISTS (SELECT 1 FROM oauth_codes d WHERE d.client_id=c.id AND d.used_at IS NULL AND d.expires_at > ?)`
        )
        .run(unusedCutoff, now, now, now)
    );
    return n;
  }
}

// ------------------------------------------------------------------ service

export class OAuthError extends Error {
  retryable = false;
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly description: string,
    public readonly headers?: Record<string, string>
  ) {
    super(description);
    this.name = 'OAuthError';
  }
}

function fail(status: number, code: string, description: string): never {
  throw new OAuthError(status, code, description);
}

export function oauthProblem(err: OAuthError): { error: string; error_description: string } {
  return { error: err.code, error_description: err.description };
}

export interface TokenResult {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface ConsentView {
  id: string;
  clientName: string;
  redirectHost: string;
  scopes: OAuthScope[];
  pairing: string;
  expiresAt: number;
  triesLeft: number;
}

export interface ClientView {
  id: string;
  name: string;
  scope: OAuthScope[];
  createdAt: number;
  lastUsedAt: number | null;
  activeTokens: number;
  pending?: boolean;
}

export interface VerifiedAccessToken {
  clientId: string;
  clientName: string;
  scope: ApiScope;
  scopes: OAuthScope[];
  jti: string;
}

export interface OAuthServiceDeps {
  store: OAuthStore;
  keys?: KeyPair;
  vault?: SecretStore;
  issuer?: string;
  now?: () => number;
  log?: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;
  notify?: (view: ConsentView) => void;
  onChange?: () => void;
}

export class OAuthService {
  private readonly keys: KeyPair;

  constructor(private readonly d: OAuthServiceDeps) {
    this.keys = d.keys ?? (d.vault ? loadOrCreateKeyPair(d.vault) : createEphemeralKeyPair());
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void {
    this.d.log?.(level, msg, data);
  }

  private defaultIssuer(base?: string): string {
    return base ?? this.d.issuer ?? 'http://127.0.0.1:47821';
  }

  jwks(): { keys: PublicJwk[] } {
    const j = this.keys.jwk;
    return {
      keys: [{ kty: j.kty, crv: j.crv, x: j.x, y: j.y, alg: j.alg, use: j.use, kid: j.kid }]
    };
  }

  // ---------------------------------------------------------------- registration (RFC 7591)

  register(body: unknown): Record<string, unknown> {
    if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) {
      fail(400, 'invalid_client_metadata', 'Registration payload must be a JSON object.');
    }
    const obj = (body ?? {}) as Record<string, unknown>;
    const rawUris = Array.isArray(obj.redirect_uris)
      ? obj.redirect_uris.filter((u): u is string => typeof u === 'string')
      : [];
    if (rawUris.length === 0) {
      fail(
        400,
        'invalid_redirect_uri',
        'redirect_uris must be a non-empty array of https or loopback http URLs.'
      );
    }
    if (rawUris.length > 10) {
      fail(400, 'invalid_redirect_uri', 'A client may register at most 10 redirect URIs.');
    }
    const uris = [...new Set(rawUris)];
    for (const uri of uris) {
      if (!validRedirectUri(uri)) {
        fail(
          400,
          'invalid_redirect_uri',
          'Redirect URI rejected: only https or loopback http URLs without fragments are permitted.'
        );
      }
    }

    const grantTypes =
      Array.isArray(obj.grant_types) && obj.grant_types.length > 0
        ? obj.grant_types.filter((g): g is string => typeof g === 'string' && GRANTS_ALLOWED.has(g))
        : [...OAUTH_GRANT_TYPES];
    if (grantTypes.length === 0) {
      fail(
        400,
        'invalid_client_metadata',
        'grant_types must include authorization_code or refresh_token.'
      );
    }

    const rawScope = typeof obj.scope === 'string' ? obj.scope : null;
    if (rawScope !== null) {
      const badScopes = unknownOAuthScopes(rawScope);
      if (badScopes.length > 0) {
        fail(
          400,
          'invalid_client_metadata',
          `Unsupported scope(s): ${badScopes.join(', ')}. Allowed: read, generate, staff.`
        );
      }
    }

    const now = this.now();
    if (this.d.store.activeClientCount() >= OAUTH_CLIENT_MAX) {
      const stale = this.d.store.staleClient(now, now - OAUTH_CLIENT_IDLE_S * 1000);
      if (!stale) {
        fail(
          400,
          'invalid_client_metadata',
          `Maximum of ${OAUTH_CLIENT_MAX} connected OAuth clients reached. Revoke an unused client in Connect.`
        );
      }
      this.d.store.deleteClient(stale.id);
      this.log('info', 'Evicted stale OAuth client registration to make room.', {
        clientId: stale.id,
        name: stale.name
      });
    }

    const id = `oc_${opaqueToken(12)}`;
    const row = this.d.store.insertClient({
      id,
      name: cleanClientName(typeof obj.client_name === 'string' ? obj.client_name : null),
      redirectUris: uris,
      scope: parseOAuthScopes(rawScope),
      grantTypes,
      now
    });

    this.log('info', 'Registered OAuth client.', {
      clientId: row.id,
      name: row.name,
      uris: row.redirectUris.length
    });

    return {
      client_id: row.id,
      client_id_issued_at: Math.floor(row.createdAt / 1000),
      client_name: row.name,
      redirect_uris: row.redirectUris,
      grant_types: row.grantTypes,
      scope: scopeText(row.scope),
      token_endpoint_auth_method: 'none'
    };
  }

  // ---------------------------------------------------------------- authorization request

  authorize(params: URLSearchParams): { consent: OAuthConsentRow; client: OAuthClientRow } {
    const clientId = params.get('client_id') ?? '';
    const client = this.d.store.getClient(clientId);
    if (!client || client.revokedAt !== null) {
      fail(
        400,
        'invalid_client',
        'Unknown or revoked client_id. Register via POST /oauth/register first.'
      );
    }

    if (!client.grantTypes.includes('authorization_code')) {
      fail(
        400,
        'unauthorized_client',
        'Client is not registered for the authorization_code grant type.'
      );
    }

    const responseType = params.get('response_type');
    if (responseType !== 'code') {
      fail(
        400,
        responseType ? 'unsupported_response_type' : 'invalid_request',
        'response_type must be code.'
      );
    }

    const redirectUri = params.get('redirect_uri') ?? '';
    if (!redirectAllowed(client.redirectUris, redirectUri)) {
      fail(400, 'invalid_request', 'redirect_uri does not exactly match any registered redirect URI.');
    }

    const challenge = params.get('code_challenge') ?? '';
    const method = params.get('code_challenge_method') ?? '';
    if (!challenge || !B64URL_RE.test(challenge) || method !== 'S256') {
      fail(400, 'invalid_request', 'PKCE S256 is required: provide code_challenge and code_challenge_method=S256.');
    }

    const state = params.get('state');
    if (state !== null && state.length > 512) {
      fail(400, 'invalid_request', 'state parameter exceeds 512 characters.');
    }

    const rawScope = params.get('scope');
    const badScopes = unknownOAuthScopes(rawScope);
    if (badScopes.length > 0) {
      fail(400, 'invalid_scope', `Unsupported scope(s): ${badScopes.join(', ')}. Allowed: read, generate, staff.`);
    }
    const parsedScopes = parseOAuthScopes(rawScope);
    const registeredScopes = client.scope.filter((s): s is OAuthScope =>
      (OAUTH_SCOPES as readonly string[]).includes(s)
    );
    const scopes: OAuthScope[] =
      parsedScopes.length > 0
        ? parsedScopes
        : registeredScopes.length > 0 && !registeredScopes.includes('read')
          ? registeredScopes
          : ['read'];
    if (registeredScopes.length > 0) {
      const outside = scopes.filter((s) => !registeredScopes.includes(s));
      if (outside.length > 0) {
        fail(
          400,
          'invalid_scope',
          `Requested scope(s) exceed client registration: ${outside.join(', ')}.`
        );
      }
    }

    const now = this.now();
    const consentId = `cs_${opaqueToken(12)}`;
    this.d.store.insertConsent({
      id: consentId,
      clientId: client.id,
      clientName: client.name,
      redirectUri,
      scope: scopes,
      challenge,
      method,
      state,
      pairing: numericCode(6),
      now,
      expiresAt: now + OAUTH_CONSENT_TTL_S * 1000
    });

    const row = this.d.store.getConsent(consentId)!;
    this.d.notify?.(this.consentView(row));
    this.d.onChange?.();
    this.log('info', 'OAuth consent request opened.', {
      clientId: client.id,
      consentId: row.id,
      scopes: row.scope
    });

    return { consent: row, client };
  }

  pendingConsents(now = this.now()): ConsentView[] {
    return this.d.store.pendingConsents(now).map((c) => this.consentView(c));
  }

  getPendingConsent(id: string, now = this.now()): ConsentView | null {
    if (!id) {
      return null;
    }
    const row = this.d.store.getConsent(id);
    if (!row || row.decidedAt !== null || row.expiresAt <= now) {
      return null;
    }
    return this.consentView(row);
  }

  consentView(c: OAuthConsentRow): ConsentView {
    return {
      id: c.id,
      clientName: c.clientName,
      redirectHost: originOf(c.redirectUri) ?? c.redirectUri.slice(0, 80),
      scopes: c.scope.filter((s): s is OAuthScope => (OAUTH_SCOPES as readonly string[]).includes(s)),
      pairing: c.pairing,
      expiresAt: c.expiresAt,
      triesLeft: Math.max(0, OAUTH_CONSENT_TRIES_MAX - c.tries)
    };
  }

  decideConsent(
    id: string,
    decision: 'approve' | 'deny',
    pairing: string | null,
    grantStaff = false
  ): {
    decision: 'approve' | 'deny';
    redirect: string;
    code?: string;
    grantedScopes?: OAuthScope[];
  } {
    const now = this.now();
    const consent = this.d.store.getConsent(id);
    if (!consent) {
      fail(400, 'invalid_request', 'Authorization request not found. Restart the connection from the client.');
    }
    if (consent.decidedAt !== null) {
      fail(400, 'invalid_request', 'Authorization request has already been decided.');
    }
    if (consent.expiresAt <= now) {
      fail(400, 'invalid_request', 'Authorization request has expired. Restart the connection from the client.');
    }

    if (decision !== 'approve') {
      this.d.store.decideConsent(consent.id, 'deny', now);
      this.d.onChange?.();
      this.log('info', 'OAuth consent denied by user.', {
        clientId: consent.clientId,
        consentId: consent.id
      });
      return {
        decision: 'deny',
        redirect: this.failUrl(consent, 'access_denied', 'User denied the authorization request.')
      };
    }

    const given = (pairing ?? '').replace(/\D/g, '');
    if (!digestMatches(given, digestSha256(consent.pairing))) {
      const tries = this.d.store.bumpConsentTries(consent.id);
      if (tries >= OAUTH_CONSENT_TRIES_MAX) {
        this.d.store.decideConsent(consent.id, 'deny', now);
        this.d.onChange?.();
        this.log('warn', 'OAuth consent denied after maximum pairing code attempts.', {
          clientId: consent.clientId,
          consentId: consent.id
        });
        return {
          decision: 'deny',
          redirect: this.failUrl(consent, 'access_denied', 'Too many incorrect pairing code attempts.')
        };
      }
      this.d.onChange?.();
      const left = OAUTH_CONSENT_TRIES_MAX - tries;
      const err = new OAuthError(
        400,
        'invalid_request',
        `Incorrect pairing code. ${left} attempt(s) remaining.`
      );
      err.retryable = true;
      throw err;
    }

    if (!this.d.store.decideConsent(consent.id, 'approve', now)) {
      fail(400, 'invalid_request', 'Authorization request has already been decided.');
    }
    this.d.onChange?.();

    const code = opaqueToken(32);
    // staff scope is ONLY granted if it was both requested AND explicitly ticked by the user.
    const filtered = consent.scope.filter(
      (s): s is OAuthScope =>
        (OAUTH_SCOPES as readonly string[]).includes(s) && (s !== 'staff' || grantStaff === true)
    );
    const granted: OAuthScope[] = filtered.length > 0 ? filtered : ['read'];

    this.d.store.insertCode({
      id: `ac_${opaqueToken(10)}`,
      clientId: consent.clientId,
      redirectUri: consent.redirectUri,
      scope: granted,
      codeSha256: digestSha256(code),
      challenge: consent.challenge,
      method: consent.method,
      now,
      expiresAt: now + OAUTH_CODE_TTL_S * 1000
    });

    this.log('info', 'OAuth consent approved.', {
      clientId: consent.clientId,
      consentId: consent.id,
      scopes: granted
    });

    const redirectUrl = new URL(consent.redirectUri);
    redirectUrl.searchParams.set('code', code);
    if (consent.state) {
      redirectUrl.searchParams.set('state', consent.state);
    }

    return {
      decision: 'approve',
      redirect: redirectUrl.toString(),
      code,
      grantedScopes: granted
    };
  }

  failUrl(consent: { redirectUri: string; state: string | null }, error: string, description: string): string {
    const u = new URL(consent.redirectUri);
    u.searchParams.set('error', error);
    u.searchParams.set('error_description', description);
    if (consent.state) {
      u.searchParams.set('state', consent.state);
    }
    return u.toString();
  }

  dismissConsent(consentId: string, now = this.now()): boolean {
    const ok = this.d.store.decideConsent(consentId, 'deny', now);
    if (ok) {
      this.d.onChange?.();
      this.log('info', 'OAuth consent dismissed.', { consentId });
    }
    return ok;
  }

  // ---------------------------------------------------------------- token endpoint

  token(form: Record<string, string>, base?: string): TokenResult {
    const grant = form.grant_type ?? '';
    if (grant === 'authorization_code') {
      return this.exchangeCode(form, base);
    }
    if (grant === 'refresh_token') {
      return this.refreshToken(form, base);
    }
    fail(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
  }

  exchangeCode(params: Record<string, string>, base?: string): TokenResult {
    const now = this.now();
    const code = params.code ?? '';
    if (!code) {
      fail(400, 'invalid_request', 'code is required.');
    }
    const clientId = typeof params.client_id === 'string' ? params.client_id : '';
    if (!clientId.trim()) {
      fail(400, 'invalid_request', 'client_id is required.');
    }
    const redirectUri = typeof params.redirect_uri === 'string' ? params.redirect_uri : '';
    if (!redirectUri.trim()) {
      fail(400, 'invalid_request', 'redirect_uri is required.');
    }
    const row = this.d.store.consumeCode(digestSha256(code), now);
    if (!row) {
      fail(400, 'invalid_grant', 'Authorization code is invalid, expired, or already used.');
    }
    const client = this.d.store.getClient(row.clientId);
    if (!client || client.revokedAt !== null) {
      fail(400, 'invalid_grant', 'Client is unknown or revoked.');
    }
    if (!client.grantTypes.includes('authorization_code')) {
      fail(
        400,
        'unauthorized_client',
        'Client is not registered for the authorization_code grant type.'
      );
    }
    if (clientId !== row.clientId) {
      fail(400, 'invalid_grant', 'client_id does not match the authorization code.');
    }
    if (redirectUri !== row.redirectUri) {
      fail(400, 'invalid_grant', 'redirect_uri does not match the authorization request.');
    }
    if (!pkceMatches(params.code_verifier ?? '', row.challenge, row.method)) {
      fail(400, 'invalid_grant', 'PKCE verification failed: code_verifier does not match code_challenge.');
    }

    this.d.store.touchClient(client.id, now);
    return this.issueTokens(row.scope, client.id, undefined, this.defaultIssuer(base), now);
  }

  refreshToken(params: Record<string, string>, base?: string): TokenResult {
    const now = this.now();
    const refresh = params.refresh_token ?? '';
    if (!refresh) {
      fail(400, 'invalid_request', 'refresh_token is required.');
    }
    const row = this.d.store.tokenByRefresh(digestSha256(refresh));
    if (!row) {
      fail(400, 'invalid_grant', 'Refresh token is invalid.');
    }
    if (row.revokedAt !== null) {
      fail(400, 'invalid_grant', 'Refresh token has been revoked.');
    }
    const client = this.d.store.getClient(row.clientId);
    if (!client || client.revokedAt !== null) {
      fail(400, 'invalid_grant', 'Client is unknown or revoked.');
    }
    if (!client.grantTypes.includes('refresh_token')) {
      fail(
        400,
        'unauthorized_client',
        'Client is not registered for the refresh_token grant type.'
      );
    }
    if ('client_id' in params && params.client_id && params.client_id !== row.clientId) {
      fail(400, 'invalid_grant', 'Refresh token belongs to a different client.');
    }
    if (row.expiresAt <= now) {
      fail(400, 'invalid_grant', 'Refresh token has expired. Re-authorize the client.');
    }

    // Strict refresh token reuse detection: any use of an already-rotated token revokes the entire family.
    if (row.replacedAt !== null) {
      this.d.store.revokeFamily(row.family, now);
      this.d.onChange?.();
      this.log('warn', 'Refresh token reuse detected; revoked entire token family.', {
        clientId: row.clientId,
        family: row.family.slice(0, 8)
      });
      fail(400, 'invalid_grant', 'Refresh token reuse detected. Authorization family has been revoked.');
    }

    // Refresh may narrow scope, but must NEVER widen granted scope.
    let nextScopes = row.scope;
    const reqScopeRaw = params.scope?.trim();
    if (reqScopeRaw) {
      const bad = unknownOAuthScopes(reqScopeRaw);
      if (bad.length > 0) {
        fail(400, 'invalid_scope', `Unsupported scope(s) in refresh request: ${bad.join(', ')}.`);
      }
      const requested = parseOAuthScopes(reqScopeRaw);
      if (requested.length === 0) {
        fail(400, 'invalid_scope', 'Requested scope is empty.');
      }
      const grantedWidest = widestScope(row.scope);
      for (const s of requested) {
        if (!scopeAllows(grantedWidest, s)) {
          fail(
            400,
            'invalid_scope',
            `Refresh request cannot widen scope beyond previously granted permissions (${grantedWidest}).`
          );
        }
      }
      nextScopes = requested;
    }

    this.d.store.markReplaced(row.id, now);
    this.d.store.touchClient(client.id, now);
    return this.issueTokens(nextScopes, row.clientId, row.family, this.defaultIssuer(base), now);
  }

  private issueTokens(
    scope: string[],
    clientId: string,
    family: string | undefined,
    issuer: string,
    now: number
  ): TokenResult {
    const fam = family ?? opaqueToken(12);
    const jti = `tok_${opaqueToken(12)}`;
    const refresh = opaqueToken(32);

    this.d.store.insertToken({
      id: jti,
      clientId,
      family: fam,
      scope,
      refreshSha256: digestSha256(refresh),
      now,
      expiresAt: now + OAUTH_REFRESH_TTL_S * 1000
    });
    this.d.onChange?.();

    const iat = Math.floor(now / 1000);
    const claims: AccessClaims = {
      iss: issuer,
      aud: issuer,
      sub: clientId,
      client_id: clientId,
      scope: scopeText(scope),
      iat,
      nbf: iat,
      exp: Math.floor((now + OAUTH_ACCESS_TTL_S * 1000) / 1000),
      jti
    };

    return {
      access_token: signAccessToken(this.keys, claims),
      token_type: 'Bearer',
      expires_in: OAUTH_ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopeText(scope)
    };
  }

  // ---------------------------------------------------------------- revocation (RFC 7009)

  revoke(tokenOrForm: string | Record<string, string>): void {
    const now = this.now();
    const token = typeof tokenOrForm === 'string' ? tokenOrForm : (tokenOrForm.token ?? '');
    if (!token) {
      return;
    }
    const byRefresh = this.d.store.tokenByRefresh(digestSha256(token));
    if (byRefresh) {
      this.d.store.revokeFamily(byRefresh.family, now);
      this.d.onChange?.();
      this.log('info', 'OAuth refresh token family revoked.', {
        clientId: byRefresh.clientId,
        family: byRefresh.family.slice(0, 8)
      });
      return;
    }
    if (looksLikeJwt(token)) {
      const verified = verifyJwtSignature(token, this.keys);
      if (verified.ok) {
        const byJti = this.d.store.tokenById(verified.jti);
        if (byJti && byJti.clientId === verified.claims.client_id) {
          this.d.store.revokeToken(byJti.id, now);
          this.d.onChange?.();
        }
      }
    }
  }

  // ---------------------------------------------------------------- resource server verification

  verifyAccessToken(jwt: string, expectedIssuer?: string, now = this.now()): VerifiedAccessToken | null {
    const verified = verifyAccessTokenJwt(jwt, this.keys, {
      iss: expectedIssuer,
      aud: expectedIssuer,
      now
    });
    if (!verified.ok) {
      return null;
    }
    const row = this.d.store.tokenById(verified.claims.jti);
    if (!row || row.revokedAt !== null) {
      return null;
    }
    const client = this.d.store.getClient(verified.claims.client_id);
    if (!client || client.revokedAt !== null) {
      return null;
    }
    const scopes = row.scope.filter((s): s is OAuthScope =>
      (OAUTH_SCOPES as readonly string[]).includes(s)
    );
    return {
      clientId: client.id,
      clientName: client.name,
      scope: apiScopeOf(scopes),
      scopes,
      jti: verified.claims.jti
    };
  }

  context(token: string, base: string, now = this.now()): KeyCtx | null {
    const verified = this.verifyAccessToken(token, base, now);
    if (!verified) {
      return null;
    }
    return {
      id: verified.clientId,
      name: verified.clientName,
      scope: verified.scope,
      via: 'oauth',
      base
    };
  }

  subject(clientId: string, now = this.now()): { scope: ApiScope } | null {
    const client = this.d.store.getClient(clientId);
    if (!client || client.revokedAt !== null) {
      return null;
    }
    const live = this.d.store.activeTokensForClient(clientId).filter((t) => t.expiresAt > now);
    if (live.length === 0) {
      return null;
    }
    return { scope: apiScopeOf(live.flatMap((t) => t.scope)) };
  }

  // ---------------------------------------------------------------- management views

  listClients(now = this.now()): ClientView[] {
    const out: ClientView[] = [];
    for (const c of this.d.store.listClients()) {
      if (c.revokedAt !== null) {
        continue;
      }
      const live = this.d.store.activeTokensForClient(c.id).filter((t) => t.expiresAt > now);
      const pending = live.length === 0;
      const scope = pending
        ? OAUTH_SCOPES.filter((s) => c.scope.includes(s))
        : OAUTH_SCOPES.filter((s) => live.some((t) => t.scope.includes(s)));
      out.push({
        id: c.id,
        name: c.name,
        scope,
        createdAt: c.createdAt,
        lastUsedAt: c.lastUsedAt,
        activeTokens: live.length,
        pending
      });
    }
    return out;
  }

  revokeClient(id: string, now = this.now()): boolean {
    const ok = this.d.store.revokeClient(id, now);
    if (!ok) {
      return false;
    }
    this.d.store.revokeClientTokens(id, now);
    this.d.onChange?.();
    this.log('info', 'OAuth client revoked.', { clientId: id });
    return true;
  }

  prune(now = this.now()): number {
    return this.d.store.prune(now);
  }
}

// ------------------------------------------------------------------ HTTP endpoints & consent HTML

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'"
};

const CONSENT_PAGE_HEADERS: Record<string, string> = {
  ...BASE_HEADERS,
  'Referrer-Policy': 'same-origin'
};

const escHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function renderHtmlPage(title: string, body: string, extraHead = ''): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">${extraHead}
<title>${escHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 16px; font: 14px/1.55 ui-sans-serif, system-ui, "Segoe UI", sans-serif;
         background: #0a0a0c; color: #f2f4f8; display: flex; justify-content: center; }
  .card { width: 100%; max-width: 440px; background: #131418; border: 1px solid #262934; border-radius: 14px;
          padding: 24px 22px; box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  h1 { font-size: 18px; margin: 0 0 6px; letter-spacing: -0.02em; color: #f8fafc; }
  p { margin: 8px 0; color: #a1a8b8; }
  .tag { display: inline-block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .08em;
         color: #14b8a6; margin-bottom: 10px; }
  .row { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; border-top: 1px solid #20232d; font-size: 13.5px; }
  .row span { color: #8b93a6; }
  .row b { font-weight: 600; text-align: right; word-break: break-all; color: #eef2f6; }
  ul { margin: 8px 0 0; padding: 0; list-style: none; }
  li { padding: 6px 0 6px 20px; position: relative; color: #d7dce6; font-size: 13.5px; }
  li:before { content: ""; position: absolute; left: 2px; top: 12px; width: 7px; height: 7px; border-radius: 50%; background: #14b8a6; }
  .code { margin: 18px 0 4px; }
  .code label { display: block; font-size: 12.5px; color: #b4bccd; margin-bottom: 6px; }
  input { width: 100%; padding: 11px 13px; font-size: 20px; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
          letter-spacing: .28em; text-align: center; border: 1px solid #2c3140; border-radius: 10px;
          background: #0d0e12; color: #f8fafc; }
  input:focus { outline: 2px solid #14b8a6; outline-offset: 1px; border-color: #14b8a6; }
  .grant { display: flex; gap: 10px; align-items: flex-start; margin: 14px 0 0; padding: 11px 12px;
           border: 1px solid #7c2d12; background: #1e1410; border-radius: 10px; font-size: 13px; color: #fdba74; cursor: pointer; }
  .grant input { width: 17px; height: 17px; flex: none; margin: 2px 0 0; padding: 0; letter-spacing: 0; accent-color: #14b8a6; }
  .grant small { display: block; margin-top: 3px; font-size: 12px; color: #d6a47c; }
  .hint { font-size: 12px; color: #7f8799; margin: 6px 0 0; }
  .btns { display: flex; gap: 10px; margin-top: 18px; }
  button, .btns a { flex: 1; padding: 10px 14px; font: inherit; font-weight: 600; border-radius: 10px; cursor: pointer; }
  .btns a { text-align: center; text-decoration: none; }
  .btns a:focus-visible, button:focus-visible { outline: 2px solid #14b8a6; outline-offset: 2px; }
  .ok { background: #079183; color: #ffffff; border: 1px solid #14b8a6; }
  .ok:hover { background: #0d9488; }
  .no { background: #191b22; color: #c4cbd9; border: 1px solid #2b2f3d; }
  .no:hover { background: #222530; }
  .warn { background: #241515; border: 1px solid #7f1d1d; color: #fca5a5; border-radius: 10px; padding: 10px 12px; font-size: 13px; margin: 14px 0 0; }
  .foot { margin-top: 18px; padding-top: 12px; border-top: 1px solid #20232d; font-size: 12px; color: #6c7385; text-align: center; }
  .mark { font-weight: 700; color: #14b8a6; }
</style></head><body><main class="card">${body}<div class="foot"><span class="mark">RJ Musmul</span> &middot; Local OAuth 2.1 Authorization</div></main></body></html>`;
}

function consentHtml(view: ConsentView, error: string | null, staffTicked = false): string {
  const title = `Connect ${view.clientName} to RJ Musmul`;
  const standardScopes = view.scopes
    .filter((sc) => sc !== 'staff')
    .map((sc) => `<li>${escHtml(OAUTH_SCOPE_LABEL[sc])}</li>`)
    .join('');

  // staff scope is isolated behind an explicit unchecked checkbox so hasty approval never grants it.
  const staffBox = view.scopes.includes('staff')
    ? `<label class="grant"><input type="checkbox" id="grant_staff" name="grant_staff" value="1"${staffTicked ? ' checked' : ''}>
    <span><b>${escHtml(OAUTH_SCOPE_LABEL.staff)}</b><small>Only check this if you fully trust this client with employee memory, profiles, and account swaps. Leaving it unchecked still allows connection with the other permissions above.</small></span></label>`
    : '';

  const body = `<div class="tag">RJ Musmul &middot; MCP OAuth</div>
<h1>${escHtml(title)}</h1>
<p>${escHtml(view.clientName)} is requesting access to your local RJ Musmul instance.</p>
<div class="row"><span>Client application</span><b>${escHtml(view.clientName)}</b></div>
<div class="row"><span>Redirect destination</span><b>${escHtml(view.redirectHost)}</b></div>
<div style="padding-top:10px"><b style="font-size:13px;color:#e2e8f0">Requested permissions</b><ul>${standardScopes || `<li>${escHtml(OAUTH_SCOPE_LABEL.read)}</li>`}</ul></div>
${error ? `<div class="warn">${escHtml(error)}</div>` : ''}
<form method="post" action="/oauth/authorize">
  <input type="hidden" name="authorization_id" value="${escHtml(view.id)}">
  ${staffBox}
  <div class="code">
    <label for="pairing">6-digit pairing code</label>
    <input id="pairing" name="pairing" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required autofocus>
    <p class="hint">Enter the 6-digit pairing code shown inside the RJ Musmul desktop window.</p>
  </div>
  <div class="btns">
    <button class="ok" name="decision" value="approve">Approve</button>
    <button class="no" name="decision" value="deny" formnovalidate>Deny</button>
  </div>
</form>
<p class="hint" style="margin-top:14px">You can revoke this client at any time from RJ Musmul Connect.</p>`;

  return renderHtmlPage(title, body);
}

function returnHtml(clientName: string, target: string): string {
  const title = `Connected ${clientName}`;
  const body = `<div class="tag">RJ Musmul &middot; MCP OAuth</div>
<h1>${escHtml(title)}</h1>
<p>Returning to ${escHtml(clientName)}...</p>
<p class="hint">If the browser does not redirect automatically, click Continue below.</p>
<div class="btns"><a class="ok" id="continue" href="${escHtml(target)}">Continue</a></div>`;
  return renderHtmlPage(title, body, `\n<meta http-equiv="refresh" content="0;url=${escHtml(target)}">`);
}

function messageHtml(title: string, text: string): string {
  return renderHtmlPage(title, `<div class="tag">RJ Musmul &middot; MCP OAuth</div><h1>${escHtml(title)}</h1><p>${escHtml(text)}</p>`);
}

const OAUTH_PATHS = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/oauth/jwks',
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/revoke'
]);

export function isOAuthPath(pathname: string): boolean {
  return OAUTH_PATHS.has(pathname);
}

export interface OAuthHttpDeps {
  svc: OAuthService;
  log?: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;
}

export class OAuthHttp {
  constructor(private readonly d: OAuthHttpDeps) {}

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    base: string,
    readBody: (req: IncomingMessage, res: ServerResponse, maxBytes: number) => Promise<Buffer>
  ): Promise<boolean> {
    const pathname = url.pathname;
    const method = req.method ?? 'GET';
    try {
      if (method === 'GET' && pathname === '/.well-known/oauth-protected-resource') {
        return this.sendJson(res, 200, protectedResourceMetadata(base));
      }
      if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
        return this.sendJson(res, 200, authorizationServerMetadata(base));
      }
      if (method === 'GET' && pathname === '/oauth/jwks') {
        return this.sendJson(res, 200, this.d.svc.jwks());
      }
      if (method === 'POST' && pathname === '/oauth/register') {
        const buf = await readBody(req, res, OAUTH_BODY_MAX);
        let body: unknown = {};
        if (buf.length > 0) {
          try {
            body = JSON.parse(buf.toString('utf8'));
          } catch {
            throw new OAuthError(400, 'invalid_client_metadata', 'Request body must be valid JSON.');
          }
        }
        return this.sendJson(res, 201, this.d.svc.register(body));
      }
      if (method === 'GET' && pathname === '/oauth/authorize') {
        const { consent } = this.d.svc.authorize(url.searchParams);
        return this.sendHtml(res, 200, consentHtml(this.d.svc.consentView(consent), null, false));
      }
      if (method === 'POST' && pathname === '/oauth/authorize') {
        const buf = await readBody(req, res, OAUTH_BODY_MAX);
        const form = parseForm(buf.toString('utf8'));
        const id = form.authorization_id ?? '';
        const decision = form.decision === 'approve' ? 'approve' : 'deny';
        const pendingBefore = this.d.svc.getPendingConsent(id);
        try {
          const out = this.d.svc.decideConsent(id, decision, form.pairing ?? null, form.grant_staff === '1');
          if (out.decision === 'deny') {
            return this.sendHtml(
              res,
              200,
              messageHtml(
                'Authorization cancelled',
                'No permissions were granted. You may close this tab or try again from your client.'
              ),
              BASE_HEADERS
            );
          }
          return this.sendHtml(
            res,
            200,
            returnHtml(pendingBefore?.clientName ?? 'Client application', out.redirect),
            BASE_HEADERS
          );
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        this.d.log?.('warn', 'OAuth request rejected.', {
          path: pathname,
          status: err.status,
          code: err.code
        });
        if (pathname === '/oauth/authorize') {
          return this.sendHtml(
            res,
            err.status,
            messageHtml(err.status === 413 ? 'Request too large' : 'Authorization error', err.detail),
            BASE_HEADERS
          );
        }
        return this.sendJson(res, err.status, {
          error: 'invalid_request',
          error_description: err.detail
        });
      }
      if (err instanceof OAuthError) {
            if (err.retryable) {
              const waiting = this.d.svc.getPendingConsent(id);
              if (waiting) {
                return this.sendHtml(
                  res,
                  400,
                  consentHtml(waiting, err.description, form.grant_staff === '1'),
                  CONSENT_PAGE_HEADERS
                );
              }
            }
            return this.sendHtml(
              res,
              400,
              messageHtml(
                'Authorization unavailable',
                'This authorization request has expired or was already answered. Start again from your client.'
              ),
              BASE_HEADERS
            );
          }
          throw err;
        }
      }
      if (method === 'POST' && (pathname === '/oauth/token' || pathname === '/oauth/revoke')) {
        const ct = String(req.headers['content-type'] ?? '').toLowerCase();
        if (ct && !ct.includes('application/x-www-form-urlencoded')) {
          throw new OAuthError(
            415,
            'invalid_request',
            'Content-Type must be application/x-www-form-urlencoded.'
          );
        }
        const buf = await readBody(req, res, OAUTH_BODY_MAX);
        const form = parseForm(buf.toString('utf8'));
        if (pathname === '/oauth/token') {
          return this.sendJson(res, 200, this.d.svc.token(form, base));
        }
        this.d.svc.revoke(form);
        return this.sendJson(res, 200, {});
      }
      return false;
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        this.d.log?.('warn', 'OAuth request rejected.', {
          path: pathname,
          status: err.status,
          code: err.code
        });
        if (pathname === '/oauth/authorize') {
          return this.sendHtml(
            res,
            err.status,
            messageHtml(err.status === 413 ? 'Request too large' : 'Authorization error', err.detail),
            BASE_HEADERS
          );
        }
        return this.sendJson(res, err.status, {
          error: 'invalid_request',
          error_description: err.detail
        });
      }
      if (err instanceof OAuthError) {
        this.d.log?.('warn', 'OAuth request refused.', { path: pathname, error: err.code });
        if (pathname === '/oauth/authorize') {
          return this.sendHtml(
            res,
            err.status,
            messageHtml('Authorization error', err.description),
            BASE_HEADERS
          );
        }
        return this.sendJson(res, err.status, oauthProblem(err));
      }
      this.d.log?.('error', 'OAuth handler failed.', { path: pathname, error: String(err) });
      return this.sendJson(res, 500, {
        error: 'server_error',
        error_description: 'RJ Musmul could not complete the OAuth request.'
      });
    }
  }

  challenge(base: string, error: 'missing_token' | 'invalid_token'): string {
    return bearerChallenge(base, error);
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): boolean {
    res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
    return true;
  }

  private sendHtml(
    res: ServerResponse,
    status: number,
    body: string,
    headers: Record<string, string> = CONSENT_PAGE_HEADERS
  ): boolean {
    res.writeHead(status, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
    return true;
  }
}
