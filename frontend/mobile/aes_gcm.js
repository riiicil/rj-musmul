/**
 * AES-256-GCM E2EE envelope helper for RJ Musmul Mobile Companion.
 *
 * Uses WebCrypto (`crypto.subtle`) when running in a secure context (HTTPS / localhost),
 * and automatically falls back to a NIST SP 800-38D compliant pure-JS AES-256-GCM
 * implementation when `crypto.subtle` is unavailable (plain `http://` LAN origins).
 *
 * Envelope format:
 *   { v: 1, iv: <base64url 12 bytes>, ct: <base64url ciphertext || 16-byte tag> }
 * AAD:
 *   UTF-8 bytes of "rjmm-relay-v1"
 */

export const RELAY_PROTOCOL_VERSION = 1;
export const RELAY_AAD_TEXT = 'rjmm-relay-v1';
export const MAX_ENVELOPE_BYTES = 64 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const RELAY_AAD_BYTES = textEncoder.encode(RELAY_AAD_TEXT);

// Standard FIPS 197 AES S-box
const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
]);

const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]);

export function bytesToBase64Url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(input) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('Invalid base64url input.');
  }
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(input)) {
    throw new Error('Invalid base64url characters.');
  }
  const stripped = input.replace(/=+$/, '');
  if (stripped.length % 4 === 1) {
    throw new Error('Invalid base64url length.');
  }
  const pad = stripped.length % 4 === 0 ? '' : '='.repeat(4 - (stripped.length % 4));
  const b64 = (stripped + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function randomBytes(length) {
  const out = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('Secure random generator unavailable.');
}

function xtime(a) {
  return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
}

/**
 * Expand a 32-byte AES-256 key into 60 32-bit words (240 bytes, 15 round keys).
 */
function expandAes256Key(key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error('AES-256 key must be 32 bytes.');
  }
  const w = new Uint8Array(240);
  w.set(key, 0);
  const temp = new Uint8Array(4);
  let rconIdx = 0;
  for (let i = 8; i < 60; i += 1) {
    const prev = (i - 1) * 4;
    temp[0] = w[prev];
    temp[1] = w[prev + 1];
    temp[2] = w[prev + 2];
    temp[3] = w[prev + 3];
    if (i % 8 === 0) {
      const t0 = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[rconIdx++];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t0];
    } else if (i % 8 === 4) {
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
    }
    const base = (i - 8) * 4;
    const dst = i * 4;
    w[dst] = w[base] ^ temp[0];
    w[dst + 1] = w[base + 1] ^ temp[1];
    w[dst + 2] = w[base + 2] ^ temp[2];
    w[dst + 3] = w[base + 3] ^ temp[3];
  }
  return w;
}

/**
 * Encrypt one 16-byte block using AES-256 with expanded round keys.
 */
function aes256EncryptBlock(input, rk, out = new Uint8Array(16)) {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    s[i] = input[i] ^ rk[i];
  }

  for (let round = 1; round <= 14; round += 1) {
    // SubBytes
    for (let i = 0; i < 16; i += 1) {
      s[i] = SBOX[s[i]];
    }
    // ShiftRows (column-major: index = row + 4 * col)
    let tmp = s[1];
    s[1] = s[5];
    s[5] = s[9];
    s[9] = s[13];
    s[13] = tmp;

    tmp = s[2];
    s[2] = s[10];
    s[10] = tmp;
    tmp = s[6];
    s[6] = s[14];
    s[14] = tmp;

    tmp = s[15];
    s[15] = s[11];
    s[11] = s[7];
    s[7] = s[3];
    s[3] = tmp;

    // MixColumns (rounds 1..13)
    if (round < 14) {
      for (let c = 0; c < 4; c += 1) {
        const idx = c * 4;
        const a0 = s[idx];
        const a1 = s[idx + 1];
        const a2 = s[idx + 2];
        const a3 = s[idx + 3];
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[idx] = a0 ^ t ^ xtime(a0 ^ a1);
        s[idx + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[idx + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[idx + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }

    // AddRoundKey
    const rkOff = round * 16;
    for (let i = 0; i < 16; i += 1) {
      s[i] ^= rk[rkOff + i];
    }
  }

  out.set(s);
  return out;
}

/**
 * Multiplication in GF(2^128) per NIST SP 800-38D Algorithm 1.
 * Polynomial: x^128 + x^7 + x^2 + x + 1 (R = 0xe1 || 0^120).
 */
function gf128Mul(x, y) {
  let z0 = 0;
  let z1 = 0;
  let z2 = 0;
  let z3 = 0;
  let v0 = ((y[0] << 24) | (y[1] << 16) | (y[2] << 8) | y[3]) >>> 0;
  let v1 = ((y[4] << 24) | (y[5] << 16) | (y[6] << 8) | y[7]) >>> 0;
  let v2 = ((y[8] << 24) | (y[9] << 16) | (y[10] << 8) | y[11]) >>> 0;
  let v3 = ((y[12] << 24) | (y[13] << 16) | (y[14] << 8) | y[15]) >>> 0;

  for (let i = 0; i < 16; i += 1) {
    const xb = x[i];
    for (let bit = 7; bit >= 0; bit -= 1) {
      if ((xb >>> bit) & 1) {
        z0 = (z0 ^ v0) >>> 0;
        z1 = (z1 ^ v1) >>> 0;
        z2 = (z2 ^ v2) >>> 0;
        z3 = (z3 ^ v3) >>> 0;
      }
      const lsb = v3 & 1;
      v3 = ((v3 >>> 1) | ((v2 & 1) << 31)) >>> 0;
      v2 = ((v2 >>> 1) | ((v1 & 1) << 31)) >>> 0;
      v1 = ((v1 >>> 1) | ((v0 & 1) << 31)) >>> 0;
      v0 = (v0 >>> 1) >>> 0;
      if (lsb) {
        v0 = (v0 ^ 0xe1000000) >>> 0;
      }
    }
  }

  const out = new Uint8Array(16);
  out[0] = (z0 >>> 24) & 0xff;
  out[1] = (z0 >>> 16) & 0xff;
  out[2] = (z0 >>> 8) & 0xff;
  out[3] = z0 & 0xff;
  out[4] = (z1 >>> 24) & 0xff;
  out[5] = (z1 >>> 16) & 0xff;
  out[6] = (z1 >>> 8) & 0xff;
  out[7] = z1 & 0xff;
  out[8] = (z2 >>> 24) & 0xff;
  out[9] = (z2 >>> 16) & 0xff;
  out[10] = (z2 >>> 8) & 0xff;
  out[11] = z2 & 0xff;
  out[12] = (z3 >>> 24) & 0xff;
  out[13] = (z3 >>> 16) & 0xff;
  out[14] = (z3 >>> 8) & 0xff;
  out[15] = z3 & 0xff;
  return out;
}

function ghashUpdate(state, h, data) {
  let y = state;
  const block = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    block.fill(0);
    const len = Math.min(16, data.length - off);
    for (let i = 0; i < len; i += 1) {
      block[i] = data[off + i];
    }
    for (let i = 0; i < 16; i += 1) {
      block[i] ^= y[i];
    }
    y = gf128Mul(block, h);
  }
  return y;
}

function writeUint64BE(buf, offset, bitLen) {
  const hi = Math.floor(bitLen / 0x100000000) >>> 0;
  const lo = bitLen >>> 0;
  buf[offset] = (hi >>> 24) & 0xff;
  buf[offset + 1] = (hi >>> 16) & 0xff;
  buf[offset + 2] = (hi >>> 8) & 0xff;
  buf[offset + 3] = hi & 0xff;
  buf[offset + 4] = (lo >>> 24) & 0xff;
  buf[offset + 5] = (lo >>> 16) & 0xff;
  buf[offset + 6] = (lo >>> 8) & 0xff;
  buf[offset + 7] = lo & 0xff;
}

function ghash(h, aad, ciphertext) {
  let y = new Uint8Array(16);
  if (aad.length > 0) {
    y = ghashUpdate(y, h, aad);
  }
  if (ciphertext.length > 0) {
    y = ghashUpdate(y, h, ciphertext);
  }
  const lenBlock = new Uint8Array(16);
  writeUint64BE(lenBlock, 0, aad.length * 8);
  writeUint64BE(lenBlock, 8, ciphertext.length * 8);
  for (let i = 0; i < 16; i += 1) {
    lenBlock[i] ^= y[i];
  }
  return gf128Mul(lenBlock, h);
}

function inc32(counterBlock) {
  const next = new Uint8Array(counterBlock);
  const c =
    (((next[12] << 24) | (next[13] << 16) | (next[14] << 8) | next[15]) + 1) >>> 0;
  next[12] = (c >>> 24) & 0xff;
  next[13] = (c >>> 16) & 0xff;
  next[14] = (c >>> 8) & 0xff;
  next[15] = c & 0xff;
  return next;
}

function gctr(rk, icb, input) {
  const out = new Uint8Array(input.length);
  if (input.length === 0) {
    return out;
  }
  let cb = new Uint8Array(icb);
  const ks = new Uint8Array(16);
  for (let off = 0; off < input.length; off += 16) {
    aes256EncryptBlock(cb, rk, ks);
    const len = Math.min(16, input.length - off);
    for (let i = 0; i < len; i += 1) {
      out[off + i] = input[off + i] ^ ks[i];
    }
    cb = inc32(cb);
  }
  return out;
}

function constantTimeEqualBytes(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Pure-JS AES-256-GCM encryption (returns ciphertext || 16-byte auth tag).
 */
export function encryptAesGcmPure(keyBytes, ivBytes, plaintextBytes, aadBytes = RELAY_AAD_BYTES) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key.');
  }
  if (!(ivBytes instanceof Uint8Array) || ivBytes.length !== 12) {
    throw new Error('AES-256-GCM requires a 12-byte IV.');
  }
  const rk = expandAes256Key(keyBytes);
  const h = aes256EncryptBlock(new Uint8Array(16), rk);
  const j0 = new Uint8Array(16);
  j0.set(ivBytes, 0);
  j0[15] = 1;

  const ct = gctr(rk, inc32(j0), plaintextBytes);
  const s = ghash(h, aadBytes, ct);
  const eJ0 = aes256EncryptBlock(j0, rk);
  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    tag[i] = s[i] ^ eJ0[i];
  }

  const combined = new Uint8Array(ct.length + 16);
  combined.set(ct, 0);
  combined.set(tag, ct.length);
  return combined;
}

/**
 * Pure-JS AES-256-GCM decryption (takes ciphertext || 16-byte auth tag).
 */
export function decryptAesGcmPure(keyBytes, ivBytes, ctAndTagBytes, aadBytes = RELAY_AAD_BYTES) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key.');
  }
  if (!(ivBytes instanceof Uint8Array) || ivBytes.length !== 12) {
    throw new Error('AES-256-GCM requires a 12-byte IV.');
  }
  if (!(ctAndTagBytes instanceof Uint8Array) || ctAndTagBytes.length < 16) {
    throw new Error('Ciphertext shorter than 16-byte GCM tag.');
  }
  const rk = expandAes256Key(keyBytes);
  const h = aes256EncryptBlock(new Uint8Array(16), rk);
  const j0 = new Uint8Array(16);
  j0.set(ivBytes, 0);
  j0[15] = 1;

  const ctLen = ctAndTagBytes.length - 16;
  const ct = ctAndTagBytes.subarray(0, ctLen);
  const tag = ctAndTagBytes.subarray(ctLen);

  const s = ghash(h, aadBytes, ct);
  const eJ0 = aes256EncryptBlock(j0, rk);
  const expectedTag = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    expectedTag[i] = s[i] ^ eJ0[i];
  }

  if (!constantTimeEqualBytes(tag, expectedTag)) {
    throw new Error('AES-GCM authentication failed.');
  }

  return gctr(rk, inc32(j0), ct);
}

export function hasWebCryptoSubtle() {
  return Boolean(
    typeof globalThis.crypto?.subtle?.importKey === 'function' &&
      typeof globalThis.crypto?.subtle?.encrypt === 'function' &&
      typeof globalThis.crypto?.subtle?.decrypt === 'function'
  );
}

/**
 * Create an AES-256-GCM cipher session for a base64url 32-byte key.
 * Automatically uses `crypto.subtle` in secure contexts and pure-JS AES-256-GCM on HTTP LAN.
 */
export async function createRelayCipher(keyBase64Url, { forcePureJs = false } = {}) {
  const rawKey = base64UrlToBytes(keyBase64Url);
  if (rawKey.length !== 32) {
    throw new Error('Relay E2EE key must decode to 32 bytes.');
  }

  let subtleKey = null;
  const useSubtle = !forcePureJs && hasWebCryptoSubtle();
  if (useSubtle) {
    try {
      const keyBuf = rawKey.buffer.slice(rawKey.byteOffset, rawKey.byteOffset + rawKey.byteLength);
      subtleKey = await globalThis.crypto.subtle.importKey('raw', keyBuf, 'AES-GCM', false, [
        'encrypt',
        'decrypt'
      ]);
    } catch {
      subtleKey = null;
    }
  }

  const backend = subtleKey ? 'webcrypto' : 'pure-js';

  return {
    backend,
    async encryptJson(payload, aadBytes = RELAY_AAD_BYTES) {
      const plainBytes = textEncoder.encode(JSON.stringify(payload));
      const iv = randomBytes(12);
      let ctAndTag;
      if (subtleKey) {
        const buf = await globalThis.crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: aadBytes, tagLength: 128 },
          subtleKey,
          plainBytes
        );
        ctAndTag = new Uint8Array(buf);
      } else {
        ctAndTag = encryptAesGcmPure(rawKey, iv, plainBytes, aadBytes);
      }
      const envelope = {
        v: RELAY_PROTOCOL_VERSION,
        iv: bytesToBase64Url(iv),
        ct: bytesToBase64Url(ctAndTag)
      };
      const encodedLen = textEncoder.encode(JSON.stringify(envelope)).byteLength;
      if (encodedLen > MAX_ENVELOPE_BYTES) {
        throw new Error('Encrypted payload exceeds 64 KiB limit.');
      }
      return envelope;
    },

    async decryptJson(envelope, aadBytes = RELAY_AAD_BYTES) {
      if (!envelope || typeof envelope !== 'object') {
        throw new Error('Invalid envelope object.');
      }
      if (envelope.v !== RELAY_PROTOCOL_VERSION) {
        throw new Error('Unsupported relay envelope version.');
      }
      if (typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
        throw new Error('Envelope missing iv or ct.');
      }
      const iv = base64UrlToBytes(envelope.iv);
      if (iv.length !== 12) {
        throw new Error('Envelope IV must be 12 bytes.');
      }
      const ctAndTag = base64UrlToBytes(envelope.ct);
      if (ctAndTag.length < 16) {
        throw new Error('Envelope ciphertext too short.');
      }
      let plainBytes;
      if (subtleKey) {
        const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength);
        const ctBuf = ctAndTag.buffer.slice(
          ctAndTag.byteOffset,
          ctAndTag.byteOffset + ctAndTag.byteLength
        );
        const plainBuf = await globalThis.crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: ivBuf, additionalData: aadBytes, tagLength: 128 },
          subtleKey,
          ctBuf
        );
        plainBytes = new Uint8Array(plainBuf);
      } else {
        plainBytes = decryptAesGcmPure(rawKey, iv, ctAndTag, aadBytes);
      }
      return JSON.parse(textDecoder.decode(plainBytes));
    }
  };
}
