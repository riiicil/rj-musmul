// Privacy isolation for account pages: timezone, language, geolocation, WebRTC,
// per-account media permissions, external-link signals, and navigation policy.
//
// Ported and adapted from bahan/muse-deck/src-tauri/src/{isolation.rs,media.rs,extlink.rs}.
// English-only, zero native emoji.

export type IsolationMode = 'auto' | 'custom' | 'system';
export type GeolocationMode = 'block' | 'fake' | 'system';
export type MediaPermissionKind = 'microphone' | 'camera';
export type MediaDecision = 'allow' | 'block';
export type MediaScriptState = 'granted' | 'denied' | 'prompt';

export interface IsolationSettings {
  timezoneMode: IsolationMode;
  customTimezone: string;
  languageMode: IsolationMode;
  customLanguage: string;
  geolocation: GeolocationMode;
  blockWebrtc: boolean;
}

export interface Place {
  timezone: string;
  language: string;
  latitude: number;
  longitude: number;
  tokens: readonly string[];
}

export interface ProfileLocationHint {
  name?: string;
  endpointHost?: string;
  countryHint?: string | null;
}

export interface EffectiveIsolation {
  timezone: string | null;
  language: string | null;
  geolocation: GeolocationMode;
  latitude: number | null;
  longitude: number | null;
  blockWebrtc: boolean;
  microphone: MediaScriptState;
  camera: MediaScriptState;
  source: string;
}

export interface IsolationRuntimeConfig {
  gen: number;
  timezone: string | null;
  language: string | null;
  geolocation: GeolocationMode;
  latitude: number | null;
  longitude: number | null;
  blockWebrtc: boolean;
  microphone: MediaScriptState;
  camera: MediaScriptState;
}

export interface MediaPermission {
  accountId: string;
  host: string;
  kind: MediaPermissionKind;
  decision: MediaDecision;
}

export type NavigationOutcome = 'allow_in_app' | 'deny';

export const EXTERNAL_SIGNAL_PREFIX = '/__rj-musmul-external/';
export const SWITCH_SIGNAL_PREFIX = '/__rj-musmul-switch/';

export const IN_APP_HOSTS: readonly string[] = [
  'muse.ai',
  'metaaivm.com',
  'meta.ai',
  'metaaiusercontent.com',
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'facebook.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'account.live.com',
  'meta.com',
  'instagram.com',
  'challenges.cloudflare.com'
];

export const AUTH_POPUP_HOSTS: readonly string[] = [
  'meta.ai',
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'facebook.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'account.live.com',
  'meta.com',
  'instagram.com',
  'challenges.cloudflare.com'
];

export const PLACES: readonly Place[] = [
  { timezone: 'Asia/Singapore', language: 'en-SG', latitude: 1.3521, longitude: 103.8198, tokens: ['singapore', 'sg', 'sin'] },
  { timezone: 'Australia/Sydney', language: 'en-AU', latitude: -33.8688, longitude: 151.2093, tokens: ['sydney', 'syd', 'australia', 'au'] },
  { timezone: 'Australia/Melbourne', language: 'en-AU', latitude: -37.8136, longitude: 144.9631, tokens: ['melbourne', 'mel'] },
  { timezone: 'Australia/Perth', language: 'en-AU', latitude: -31.9505, longitude: 115.8605, tokens: ['perth', 'per'] },
  { timezone: 'Australia/Brisbane', language: 'en-AU', latitude: -27.4698, longitude: 153.0251, tokens: ['brisbane', 'bne'] },
  { timezone: 'Pacific/Auckland', language: 'en-NZ', latitude: -36.8485, longitude: 174.7633, tokens: ['auckland', 'new zealand', 'nz'] },
  { timezone: 'Asia/Tokyo', language: 'ja-JP', latitude: 35.6762, longitude: 139.6503, tokens: ['tokyo', 'japan', 'jp', 'nrt', 'hnd'] },
  { timezone: 'Asia/Seoul', language: 'ko-KR', latitude: 37.5665, longitude: 126.978, tokens: ['seoul', 'korea', 'kr', 'icn'] },
  { timezone: 'Asia/Hong_Kong', language: 'en-HK', latitude: 22.3193, longitude: 114.1694, tokens: ['hong kong', 'hk', 'hkg'] },
  { timezone: 'Asia/Taipei', language: 'zh-TW', latitude: 25.033, longitude: 121.5654, tokens: ['taipei', 'taiwan', 'tw', 'tpe'] },
  { timezone: 'Asia/Kuala_Lumpur', language: 'en-MY', latitude: 3.139, longitude: 101.6869, tokens: ['kuala lumpur', 'malaysia', 'my', 'kul'] },
  { timezone: 'Asia/Jakarta', language: 'id-ID', latitude: -6.2088, longitude: 106.8456, tokens: ['jakarta', 'indonesia', 'id', 'cgk'] },
  { timezone: 'Asia/Bangkok', language: 'th-TH', latitude: 13.7563, longitude: 100.5018, tokens: ['bangkok', 'thailand', 'th', 'bkk'] },
  { timezone: 'Asia/Manila', language: 'en-PH', latitude: 14.5995, longitude: 120.9842, tokens: ['manila', 'philippines', 'ph', 'mnl'] },
  { timezone: 'Asia/Ho_Chi_Minh', language: 'vi-VN', latitude: 10.8231, longitude: 106.6297, tokens: ['ho chi minh', 'saigon', 'vietnam', 'vn', 'sgn'] },
  { timezone: 'Asia/Kolkata', language: 'en-IN', latitude: 19.076, longitude: 72.8777, tokens: ['mumbai', 'india', 'in', 'bom', 'delhi', 'del'] },
  { timezone: 'Asia/Dubai', language: 'en-AE', latitude: 25.2048, longitude: 55.2708, tokens: ['dubai', 'uae', 'ae', 'dxb'] },
  { timezone: 'Europe/London', language: 'en-GB', latitude: 51.5074, longitude: -0.1278, tokens: ['london', 'united kingdom', 'uk', 'gb', 'lhr'] },
  { timezone: 'Europe/Dublin', language: 'en-IE', latitude: 53.3498, longitude: -6.2603, tokens: ['dublin', 'ireland', 'ie', 'dub'] },
  { timezone: 'Europe/Paris', language: 'fr-FR', latitude: 48.8566, longitude: 2.3522, tokens: ['paris', 'france', 'fr', 'cdg'] },
  { timezone: 'Europe/Berlin', language: 'de-DE', latitude: 52.52, longitude: 13.405, tokens: ['berlin', 'frankfurt', 'germany', 'de', 'fra', 'ber'] },
  { timezone: 'Europe/Amsterdam', language: 'nl-NL', latitude: 52.3676, longitude: 4.9041, tokens: ['amsterdam', 'netherlands', 'nl', 'ams'] },
  // Proton VPN Free countries: NL, JP, RO, PL, NO, CH, SG, MX, CA, US.
  { timezone: 'Europe/Bucharest', language: 'ro-RO', latitude: 44.4268, longitude: 26.1025, tokens: ['bucharest', 'romania', 'ro', 'otp'] },
  { timezone: 'Europe/Warsaw', language: 'pl-PL', latitude: 52.2297, longitude: 21.0122, tokens: ['warsaw', 'poland', 'pl', 'waw'] },
  { timezone: 'Europe/Oslo', language: 'nb-NO', latitude: 59.9139, longitude: 10.7522, tokens: ['oslo', 'norway', 'no', 'osl'] },
  { timezone: 'America/Mexico_City', language: 'es-MX', latitude: 19.4326, longitude: -99.1332, tokens: ['mexico city', 'mexico', 'mx', 'mex'] },
  { timezone: 'Europe/Zurich', language: 'de-CH', latitude: 47.3769, longitude: 8.5417, tokens: ['zurich', 'switzerland', 'ch', 'zrh'] },
  { timezone: 'Europe/Stockholm', language: 'sv-SE', latitude: 59.3293, longitude: 18.0686, tokens: ['stockholm', 'sweden', 'se', 'arn'] },
  { timezone: 'Europe/Madrid', language: 'es-ES', latitude: 40.4168, longitude: -3.7038, tokens: ['madrid', 'spain', 'es', 'mad'] },
  { timezone: 'Europe/Rome', language: 'it-IT', latitude: 41.9028, longitude: 12.4964, tokens: ['rome', 'milan', 'italy', 'it', 'mxp'] },
  { timezone: 'America/New_York', language: 'en-US', latitude: 40.7128, longitude: -74.006, tokens: ['new york', 'nyc', 'jfk', 'ewr', 'ashburn', 'iad', 'united states', 'usa', 'us'] },
  { timezone: 'America/Chicago', language: 'en-US', latitude: 41.8781, longitude: -87.6298, tokens: ['chicago', 'ord', 'dallas', 'dal', 'dfw'] },
  { timezone: 'America/Denver', language: 'en-US', latitude: 39.7392, longitude: -104.9903, tokens: ['denver', 'den', 'phoenix', 'phx'] },
  { timezone: 'America/Los_Angeles', language: 'en-US', latitude: 34.0522, longitude: -118.2437, tokens: ['los angeles', 'lax', 'san jose', 'sjc', 'seattle', 'sea', 'san francisco', 'sfo'] },
  { timezone: 'America/Toronto', language: 'en-CA', latitude: 43.6532, longitude: -79.3832, tokens: ['toronto', 'canada', 'ca', 'yyz', 'vancouver', 'yvr'] },
  { timezone: 'America/Sao_Paulo', language: 'pt-BR', latitude: -23.5505, longitude: -46.6333, tokens: ['sao paulo', 'brazil', 'br', 'gru'] },
  { timezone: 'Africa/Johannesburg', language: 'en-ZA', latitude: -26.2041, longitude: 28.0473, tokens: ['johannesburg', 'south africa', 'za', 'jnb'] },
  { timezone: 'UTC', language: 'en-US', latitude: 0, longitude: 0, tokens: ['utc'] }
];

const AMBIGUOUS_TOKENS = new Set(['in', 'it', 'my', 'no', 'per', 'sea', 'mad', 'ber', 'del']);

const ISOLATION_MODES = new Set<string>(['auto', 'custom', 'system']);
const GEO_MODES = new Set<string>(['block', 'fake', 'system']);

let generationCounter = 0;

export function defaultIsolationSettings(): IsolationSettings {
  return {
    timezoneMode: 'auto',
    customTimezone: 'Asia/Singapore',
    languageMode: 'auto',
    customLanguage: 'en-SG',
    geolocation: 'block',
    blockWebrtc: true
  };
}

export function validLanguage(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const parts = value.split('-');
  if (parts.length > 2) {
    return false;
  }
  const lang = parts[0] ?? '';
  const region = parts[1];
  if (lang.length < 2 || lang.length > 3 || !/^[a-z]+$/.test(lang)) {
    return false;
  }
  if (region !== undefined && (region.length !== 2 || !/^[A-Z]+$/.test(region))) {
    return false;
  }
  return true;
}

export function timezoneInfo(timezone: string): Place | null {
  return PLACES.find((p) => p.timezone === timezone) ?? null;
}

export function sanitizeIsolationSettings(raw?: Partial<IsolationSettings> | null): IsolationSettings {
  const base = defaultIsolationSettings();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const timezoneMode: IsolationMode =
    typeof raw.timezoneMode === 'string' && ISOLATION_MODES.has(raw.timezoneMode)
      ? (raw.timezoneMode as IsolationMode)
      : 'auto';
  const languageMode: IsolationMode =
    typeof raw.languageMode === 'string' && ISOLATION_MODES.has(raw.languageMode)
      ? (raw.languageMode as IsolationMode)
      : 'auto';
  const geolocation: GeolocationMode =
    typeof raw.geolocation === 'string' && GEO_MODES.has(raw.geolocation)
      ? (raw.geolocation as GeolocationMode)
      : 'block';
  const customTimezone =
    typeof raw.customTimezone === 'string' && timezoneInfo(raw.customTimezone)
      ? raw.customTimezone
      : 'Asia/Singapore';
  const customLanguage =
    typeof raw.customLanguage === 'string' && validLanguage(raw.customLanguage)
      ? raw.customLanguage
      : 'en-SG';
  const blockWebrtc = typeof raw.blockWebrtc === 'boolean' ? raw.blockWebrtc : true;
  return {
    timezoneMode,
    customTimezone,
    languageMode,
    customLanguage,
    geolocation,
    blockWebrtc
  };
}

interface ParsedWord {
  lower: string;
  pos: number;
  uppercase: boolean;
}

function detectIn(text: string, structured: boolean): Place | null {
  if (!text) {
    return null;
  }
  const words: ParsedWord[] = [];
  let start: number | null = null;
  for (let i = 0; i <= text.length; i += 1) {
    const ch = i < text.length ? text[i] : ' ';
    const isAlnum = /[A-Za-z0-9]/.test(ch);
    if (isAlnum) {
      if (start === null) {
        start = i;
      }
    } else if (start !== null) {
      const rawWord = text.slice(start, i);
      const hasAlpha = /[A-Za-z]/.test(rawWord);
      const hasLower = /[a-z]/.test(rawWord);
      words.push({
        lower: rawWord.toLowerCase(),
        pos: start,
        uppercase: hasAlpha && !hasLower
      });
      start = null;
    }
  }

  const lowered = text.toLowerCase();
  let bestPlace: Place | null = null;
  let bestPos = Infinity;
  let bestLen = -1;

  const consider = (pos: number, len: number, place: Place): void => {
    if (bestPlace === null || pos < bestPos || (pos === bestPos && len > bestLen)) {
      bestPlace = place;
      bestPos = pos;
      bestLen = len;
    }
  };

  for (const place of PLACES) {
    for (const token of place.tokens) {
      if (token.includes(' ')) {
        const pos = lowered.indexOf(token);
        if (pos !== -1) {
          consider(pos, token.length, place);
        }
      } else {
        for (const w of words) {
          if (w.lower === token && (structured || w.uppercase || !AMBIGUOUS_TOKENS.has(token))) {
            consider(w.pos, token.length, place);
          }
        }
      }
    }
  }

  return bestPlace;
}

export function detectPlace(hint?: ProfileLocationHint | null): Place | null {
  if (!hint) {
    return null;
  }
  return (
    detectIn(hint.endpointHost ?? '', true) ??
    detectIn(hint.countryHint ?? '', true) ??
    detectIn(hint.name ?? '', false)
  );
}

export function computeEffectiveIsolation(
  settingsInput?: Partial<IsolationSettings> | null,
  profileHint?: ProfileLocationHint | null,
  media?: { microphone?: MediaScriptState; camera?: MediaScriptState }
): EffectiveIsolation {
  const settings = sanitizeIsolationSettings(settingsInput);
  const utc = timezoneInfo('UTC')!;

  let autoPlace: Place = utc;
  let autoSource = 'Auto - no route profile yet, neutral UTC';
  if (profileHint && (profileHint.endpointHost || profileHint.countryHint || profileHint.name)) {
    const detected = detectPlace(profileHint);
    if (detected) {
      autoPlace = detected;
      const label = (profileHint.name || profileHint.countryHint || profileHint.endpointHost || '').trim();
      autoSource = label ? `Auto - ${label}` : `Auto - ${detected.timezone}`;
    } else {
      autoPlace = utc;
      autoSource = 'Auto - profile location unknown, neutral UTC';
    }
  }

  const timezone =
    settings.timezoneMode === 'system'
      ? null
      : settings.timezoneMode === 'custom'
        ? settings.customTimezone
        : autoPlace.timezone;
  const language =
    settings.languageMode === 'system'
      ? null
      : settings.languageMode === 'custom'
        ? settings.customLanguage
        : autoPlace.language;

  let source: string;
  if (settings.timezoneMode === 'custom' || settings.languageMode === 'custom') {
    source = 'Custom';
  } else if (settings.timezoneMode === 'system' && settings.languageMode === 'system') {
    source = 'System values';
  } else {
    source = autoSource;
  }

  let geolocation: GeolocationMode = 'block';
  let latitude: number | null = null;
  let longitude: number | null = null;
  if (settings.geolocation === 'system') {
    geolocation = 'system';
  } else if (settings.geolocation === 'fake') {
    const place = timezone ? timezoneInfo(timezone) : null;
    if (place && place.timezone !== 'UTC') {
      geolocation = 'fake';
      latitude = place.latitude;
      longitude = place.longitude;
    } else {
      geolocation = 'block';
    }
  }

  return {
    timezone,
    language,
    geolocation,
    latitude,
    longitude,
    blockWebrtc: settings.blockWebrtc,
    microphone: media?.microphone ?? 'prompt',
    camera: media?.camera ?? 'prompt',
    source
  };
}

export function nextIsolationGeneration(): number {
  const now = Date.now();
  generationCounter = generationCounter < now ? now : generationCounter + 1;
  return generationCounter;
}

export function buildIsolationConfig(eff: EffectiveIsolation): IsolationRuntimeConfig {
  return {
    gen: nextIsolationGeneration(),
    timezone: eff.timezone,
    language: eff.language,
    geolocation: eff.geolocation,
    latitude: eff.latitude,
    longitude: eff.longitude,
    blockWebrtc: eff.blockWebrtc,
    microphone: eff.microphone,
    camera: eff.camera
  };
}

export function encodeIsolationArg(eff: EffectiveIsolation): string {
  const config = buildIsolationConfig(eff);
  const bytes = new TextEncoder().encode(JSON.stringify(config));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeIsolationArg(raw: string): IsolationRuntimeConfig | null {
  try {
    if (!raw || typeof raw !== 'string') {
      return null;
    }
    let b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<IsolationRuntimeConfig>;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const timezone =
      parsed.timezone === null
        ? null
        : typeof parsed.timezone === 'string' && timezoneInfo(parsed.timezone)
          ? parsed.timezone
          : 'UTC';
    const language =
      parsed.language === null
        ? null
        : typeof parsed.language === 'string' && validLanguage(parsed.language)
          ? parsed.language
          : 'en-US';
    const geolocation: GeolocationMode =
      typeof parsed.geolocation === 'string' && GEO_MODES.has(parsed.geolocation)
        ? (parsed.geolocation as GeolocationMode)
        : 'block';
    const mediaState = (v: unknown): MediaScriptState =>
      v === 'granted' || v === 'denied' || v === 'prompt' ? v : 'prompt';
    return {
      gen: typeof parsed.gen === 'number' && Number.isFinite(parsed.gen) ? parsed.gen : 0,
      timezone,
      language,
      geolocation,
      latitude: typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude) ? parsed.latitude : null,
      longitude: typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude) ? parsed.longitude : null,
      blockWebrtc: typeof parsed.blockWebrtc === 'boolean' ? parsed.blockWebrtc : true,
      microphone: mediaState(parsed.microphone),
      camera: mediaState(parsed.camera)
    };
  } catch {
    return null;
  }
}

export function buildIsolationInitScriptFromConfig(config: IsolationRuntimeConfig): string {
  const serialized = JSON.stringify(config);
  return `(function(){
  var cfg = Object.freeze(${serialized});
  try {
    Object.defineProperty(window, '__rjMusmulIsolation', {
      get: function () { return cfg; },
      enumerable: false,
      configurable: false
    });
  } catch (e) {}
  function conf() { return cfg; }

  try {
    if (window.top === window.self)
    window.addEventListener('keydown', function (event) {
      if (!event.isTrusted) return;
      var mod = event.ctrlKey || event.metaKey;
      if ((mod && (event.key === 'r' || event.key === 'R')) || event.key === 'F5') {
        event.preventDefault();
        location.reload();
      } else if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        history.back();
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        history.forward();
      } else if (mod && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        location.assign('${SWITCH_SIGNAL_PREFIX}' + event.key);
      } else if (event.ctrlKey && event.key === 'Tab') {
        event.preventDefault();
        location.assign('${SWITCH_SIGNAL_PREFIX}' + (event.shiftKey ? 'prev' : 'next'));
      }
    }, true);
  } catch (e) {}

  try {
    var OrigDTF = Intl.DateTimeFormat;
    var explicit = new WeakMap();
    function DTF(locales, options) {
      var c = conf();
      var opts = options ? Object.assign({}, options) : {};
      var hadTz = !!opts.timeZone;
      if (c.timezone && !hadTz) opts.timeZone = c.timezone;
      var loc = locales;
      if (c.language && (loc === undefined || loc === null)) loc = c.language;
      var instance = new OrigDTF(loc, opts);
      explicit.set(instance, hadTz);
      return instance;
    }
    DTF.prototype = Object.create(OrigDTF.prototype, { constructor: { value: DTF } });
    DTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
    var origResolved = OrigDTF.prototype.resolvedOptions;
    OrigDTF.prototype.resolvedOptions = function () {
      var result = origResolved.call(this);
      var c = conf();
      if (c.timezone && !explicit.get(this)) result.timeZone = c.timezone;
      if (c.language) result.locale = c.language;
      return result;
    };
    Intl.DateTimeFormat = DTF;

    var partsFmt = {};
    function zonedParts(date, tz) {
      var fmt = partsFmt[tz];
      if (!fmt) {
        fmt = new OrigDTF('en-US', {
          timeZone: tz, hourCycle: 'h23', weekday: 'short',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        partsFmt[tz] = fmt;
      }
      var out = {};
      var parts = fmt.formatToParts(date);
      for (var i = 0; i < parts.length; i++) out[parts[i].type] = parts[i].value;
      return out;
    }
    function offsetMinutes(date, tz) {
      var p = zonedParts(date, tz);
      var asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
      return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
    }
    var D = Date.prototype;
    var origGetTimezoneOffset = D.getTimezoneOffset;
    D.getTimezoneOffset = function () {
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origGetTimezoneOffset.call(this);
      return -offsetMinutes(this, c.timezone);
    };
    var getters = {
      getFullYear: function (p) { return +p.year; },
      getMonth: function (p) { return +p.month - 1; },
      getDate: function (p) { return +p.day; },
      getDay: function (p) { return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday); },
      getHours: function (p) { return +p.hour % 24; },
      getMinutes: function (p) { return +p.minute; },
      getSeconds: function (p) { return +p.second; }
    };
    Object.keys(getters).forEach(function (name) {
      var orig = D[name];
      D[name] = function () {
        var c = conf();
        if (!c.timezone || isNaN(this.getTime())) return orig.call(this);
        return getters[name](zonedParts(this, c.timezone));
      };
    });
    ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].forEach(function (name) {
      var orig = D[name];
      D[name] = function (locales, options) {
        var c = conf();
        var opts = options ? Object.assign({}, options) : {};
        if (c.timezone && !opts.timeZone) opts.timeZone = c.timezone;
        var loc = (locales === undefined || locales === null) && c.language ? c.language : locales;
        return orig.call(this, loc, opts);
      };
    });
    var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    var origToDateString = D.toDateString;
    D.toDateString = function () {
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToDateString.call(this);
      var p = zonedParts(this, c.timezone);
      return p.weekday + ' ' + months[+p.month - 1] + ' ' + p.day + ' ' + p.year;
    };
    var origToTimeString = D.toTimeString;
    D.toTimeString = function () {
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToTimeString.call(this);
      var p = zonedParts(this, c.timezone);
      var off = offsetMinutes(this, c.timezone);
      var sign = off >= 0 ? '+' : '-';
      var abs = Math.abs(off);
      var gmt = 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + String(abs % 60).padStart(2, '0');
      return String(+p.hour % 24).padStart(2, '0') + ':' + p.minute + ':' + p.second +
        ' ' + gmt + ' (' + c.timezone.replace(/_/g, ' ') + ')';
    };
    var origGetYear = D.getYear;
    if (origGetYear) {
      D.getYear = function () {
        var c = conf();
        if (!c.timezone || isNaN(this.getTime())) return origGetYear.call(this);
        return +zonedParts(this, c.timezone).year - 1900;
      };
    }
    var origToString = D.toString;
    D.toString = function () {
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToString.call(this);
      var p = zonedParts(this, c.timezone);
      var off = offsetMinutes(this, c.timezone);
      var sign = off >= 0 ? '+' : '-';
      var abs = Math.abs(off);
      var gmt = 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + String(abs % 60).padStart(2, '0');
      return p.weekday + ' ' + months[+p.month - 1] + ' ' + p.day + ' ' + p.year + ' ' +
        String(+p.hour % 24).padStart(2, '0') + ':' + p.minute + ':' + p.second + ' ' + gmt +
        ' (' + c.timezone.replace(/_/g, ' ') + ')';
    };
  } catch (e) {}

  try {
    var origLanguage = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language');
    Object.defineProperty(Navigator.prototype, 'language', {
      configurable: true,
      get: function () {
        var c = conf();
        return c.language || (origLanguage && origLanguage.get ? origLanguage.get.call(this) : 'en-US');
      }
    });
    Object.defineProperty(Navigator.prototype, 'languages', {
      configurable: true,
      get: function () {
        var c = conf();
        if (!c.language) return [navigator.language];
        var base = c.language.split('-')[0];
        return base === c.language ? [c.language] : [c.language, base];
      }
    });
  } catch (e) {}

  try {
    function geoError() {
      return { code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
    }
    function fakePosition(c) {
      return {
        coords: {
          latitude: c.latitude, longitude: c.longitude, accuracy: 1000,
          altitude: null, altitudeAccuracy: null, heading: null, speed: null
        },
        timestamp: Date.now()
      };
    }
    var origGeo = navigator.geolocation;
    var geo = {
      getCurrentPosition: function (success, error) {
        var c = conf();
        if (c.geolocation === 'system' && origGeo) return origGeo.getCurrentPosition(success, error);
        if (c.geolocation === 'fake' && typeof c.latitude === 'number') {
          setTimeout(function () { success(fakePosition(c)); }, 0);
          return;
        }
        if (error) setTimeout(function () { error(geoError()); }, 0);
      },
      watchPosition: function (success, error) {
        var c = conf();
        if (c.geolocation === 'system' && origGeo) return origGeo.watchPosition(success, error);
        if (c.geolocation === 'fake' && typeof c.latitude === 'number') {
          setTimeout(function () { success(fakePosition(c)); }, 0);
          return 0;
        }
        if (error) setTimeout(function () { error(geoError()); }, 0);
        return 0;
      },
      clearWatch: function (id) { if (origGeo) origGeo.clearWatch(id); }
    };
    Object.defineProperty(Navigator.prototype, 'geolocation', {
      configurable: true, get: function () { return geo; }
    });
  } catch (e) {}

  try {
    function permissionStatus(state) {
      return Promise.resolve({
        state: state, onchange: null,
        addEventListener: function () {}, removeEventListener: function () {},
        dispatchEvent: function () { return false; }
      });
    }
    if (navigator.permissions && navigator.permissions.query) {
      var origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = function (descriptor) {
        var name = descriptor && descriptor.name;
        var c = conf();
        if (name === 'geolocation' && c.geolocation !== 'system') {
          return permissionStatus(c.geolocation === 'fake' ? 'granted' : 'denied');
        }
        if (name === 'microphone' || name === 'camera') {
          return permissionStatus(c[name] || 'prompt');
        }
        if (name === 'notifications') return permissionStatus('denied');
        return origQuery(descriptor);
      };
    }
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      var origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = function (constraints) {
        var c = conf();
        var wantsAudio = !!(constraints && constraints.audio);
        var wantsVideo = !!(constraints && constraints.video);
        if ((wantsAudio && c.microphone === 'denied') || (wantsVideo && c.camera === 'denied')) {
          return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
        }
        return origGUM(constraints);
      };
    }
  } catch (e) {}

  try {
    var OrigRTC = window.RTCPeerConnection;
    function BlockedRTC() {
      if (conf().blockWebrtc) {
        throw new DOMException('WebRTC is blocked by RJ Musmul privacy isolation', 'NotAllowedError');
      }
      return new (Function.prototype.bind.apply(OrigRTC, [null].concat([].slice.call(arguments))))();
    }
    if (OrigRTC) {
      BlockedRTC.prototype = Object.create(OrigRTC.prototype, { constructor: { value: BlockedRTC } });
      window.RTCPeerConnection = BlockedRTC;
      window.webkitRTCPeerConnection = BlockedRTC;
    }
  } catch (e) {}

  try {
    function BlockedWebTransport() {
      throw new DOMException('WebTransport is blocked by RJ Musmul privacy isolation', 'NotAllowedError');
    }
    if (window.WebTransport) window.WebTransport = BlockedWebTransport;
  } catch (e) {}

  try {
    var stripDnsPrefetch = function (root) {
      if (!root || !root.querySelectorAll) return;
      var links = root.querySelectorAll('link[rel~="dns-prefetch"]');
      for (var i = 0; i < links.length; i++) links[i].remove();
    };
    stripDnsPrefetch(document);
    if (document.documentElement) {
      new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var node = added[j];
            if (node.tagName === 'LINK' && node.relList && node.relList.contains('dns-prefetch')) {
              node.remove();
            } else {
              stripDnsPrefetch(node);
            }
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch (e) {}
})();`;
}

export function buildIsolationInitScript(eff: EffectiveIsolation): string {
  return buildIsolationInitScriptFromConfig(buildIsolationConfig(eff));
}

export function buildIsolationUpdateScript(eff: EffectiveIsolation): string {
  const config = JSON.stringify(buildIsolationConfig(eff));
  return `try{var next=Object.freeze(${config});if(!Object.prototype.hasOwnProperty.call(window,'__rjMusmulIsolation')){Object.defineProperty(window,'__rjMusmulIsolation',{get:function(){return next;},enumerable:false,configurable:false});}}catch(e){}`;
}

export function buildIsolationUpdateAndReloadScript(eff: EffectiveIsolation): string {
  return `${buildIsolationUpdateScript(eff)}try{location.reload();}catch(e){}`;
}

export function buildIsolationReassertScript(eff: EffectiveIsolation): string {
  const config = JSON.stringify(buildIsolationConfig(eff));
  return `try{
  var want = Object.freeze(${config});
  var have = window.__rjMusmulIsolation || {};
  if (have.timezone !== want.timezone || have.language !== want.language ||
      have.geolocation !== want.geolocation || have.blockWebrtc !== want.blockWebrtc) {
    var guard = '__rjMusmulIsolationReloaded';
    if (sessionStorage.getItem(guard) !== String(want.gen)) {
      sessionStorage.setItem(guard, String(want.gen));
      location.reload();
    }
  }
}catch(e){}`;
}

// --- Per-account media permissions (ported from media.rs) ---

export function validMediaKind(kind: string): kind is MediaPermissionKind {
  return kind === 'microphone' || kind === 'camera';
}

export function hostMayPromptMedia(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/\.$/, '');
  return normalized === 'muse.ai' || normalized.endsWith('.muse.ai');
}

export function sanitizeMediaHost(host: string): string | null {
  const normalized = host.trim().toLowerCase().replace(/\.$/, '');
  if (
    !normalized ||
    normalized.length > 253 ||
    !/^[a-z0-9.-]+$/.test(normalized) ||
    normalized.startsWith('-') ||
    normalized.startsWith('.') ||
    normalized.endsWith('-') ||
    normalized.endsWith('.') ||
    normalized.includes('..')
  ) {
    return null;
  }
  return normalized;
}

export function lookupMediaPermission(
  permissions: readonly MediaPermission[],
  accountId: string,
  host: string,
  kind: MediaPermissionKind
): MediaDecision | null {
  const cleanHost = sanitizeMediaHost(host);
  if (!cleanHost) {
    return null;
  }
  const exact = permissions.find(
    (p) => p.accountId === accountId && p.host === cleanHost && p.kind === kind
  );
  if (exact) {
    return exact.decision;
  }
  if (cleanHost !== 'muse.ai' && cleanHost.endsWith('.muse.ai')) {
    const parent = permissions.find(
      (p) => p.accountId === accountId && p.host === 'muse.ai' && p.kind === kind
    );
    return parent ? parent.decision : null;
  }
  return null;
}

export function upsertMediaPermission(
  permissions: MediaPermission[],
  accountId: string,
  host: string,
  kind: string,
  decision: string
): boolean {
  const cleanHost = sanitizeMediaHost(host);
  if (!cleanHost || !accountId || !validMediaKind(kind) || (decision !== 'allow' && decision !== 'block')) {
    return false;
  }
  const idx = permissions.findIndex(
    (p) => p.accountId === accountId && p.host === cleanHost && p.kind === kind
  );
  const entry: MediaPermission = {
    accountId,
    host: cleanHost,
    kind,
    decision
  };
  if (idx >= 0) {
    permissions[idx] = entry;
  } else {
    permissions.push(entry);
  }
  return true;
}

export function removeMediaPermission(
  permissions: MediaPermission[],
  accountId: string,
  host: string,
  kind: MediaPermissionKind
): boolean {
  const cleanHost = sanitizeMediaHost(host);
  if (!cleanHost) {
    return false;
  }
  const idx = permissions.findIndex(
    (p) => p.accountId === accountId && p.host === cleanHost && p.kind === kind
  );
  if (idx === -1) {
    return false;
  }
  permissions.splice(idx, 1);
  return true;
}

export function mediaScriptState(
  permissions: readonly MediaPermission[],
  accountId: string,
  kind: MediaPermissionKind,
  allowLoopback = false
): MediaScriptState {
  let decision = lookupMediaPermission(permissions, accountId, 'muse.ai', kind);
  if (!decision && allowLoopback) {
    decision =
      lookupMediaPermission(permissions, accountId, '127.0.0.1', kind) ??
      lookupMediaPermission(permissions, accountId, 'localhost', kind);
  }
  if (decision === 'allow') {
    return 'granted';
  }
  if (decision === 'block') {
    return 'denied';
  }
  return 'prompt';
}

// --- External links & navigation policy (ported from extlink.rs) ---

function matchesDomainList(host: string, domains: readonly string[]): boolean {
  const clean = host.toLowerCase().replace(/\.$/, '');
  return domains.some((domain) => clean === domain || clean.endsWith(`.${domain}`));
}

export function isMuseHost(host: string): boolean {
  const clean = host.toLowerCase().replace(/\.$/, '');
  return clean === 'muse.ai' || clean.endsWith('.muse.ai');
}

export function isInAppHost(host: string): boolean {
  return matchesDomainList(host, IN_APP_HOSTS);
}

export function isAuthPopupHost(host: string): boolean {
  return matchesDomainList(host, AUTH_POPUP_HOSTS);
}

function parseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

export function signalHostAllowed(rawUrl: string, testHomeActive = false): boolean {
  const url = parseUrl(rawUrl);
  if (!url) {
    return false;
  }
  if (
    testHomeActive &&
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  ) {
    return true;
  }
  return url.protocol === 'https:' && isInAppHost(url.hostname);
}

export function navigationOutcome(rawUrl: string, testHomeActive = false): NavigationOutcome {
  const url = parseUrl(rawUrl);
  if (!url) {
    return 'deny';
  }
  if (url.protocol === 'about:' || url.protocol === 'data:' || url.protocol === 'blob:') {
    return 'allow_in_app';
  }
  if (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
    (testHomeActive || url.pathname === '/leak')
  ) {
    return 'allow_in_app';
  }
  if (url.protocol === 'https:' && isInAppHost(url.hostname)) {
    return 'allow_in_app';
  }
  return 'deny';
}

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 255 && b === 255 && c === 255 && d === 255) {
    return true;
  }
  return false;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  let host = rawHost.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  const ipv4 = parseIpv4(host);
  if (ipv4) {
    return isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }
  if (host.includes(':')) {
    // Handle IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10),
    // and IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:xxxx:yyyy).
    if (host === '::' || host === '::1') {
      return true;
    }
    const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
    if (mappedDotted) {
      const v4 = parseIpv4(mappedDotted[1]);
      return v4 ? isPrivateIpv4Octets(v4[0], v4[1], v4[2], v4[3]) : false;
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
    }
    const first = parseInt(host.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) {
      return true;
    }
    // Check fully expanded loopback/unspecified (e.g., 0:0:0:0:0:0:0:1).
    const groups = host.split(':');
    if (groups.every((g) => /^[0]+$/.test(g) || g === '')) {
      return true;
    }
    if (groups.slice(0, -1).every((g) => /^[0]+$/.test(g)) && /^[0]*1$/.test(groups[groups.length - 1])) {
      return true;
    }
  }
  return false;
}

export function externalTarget(rawUrl: string): string | null {
  const url = parseUrl(rawUrl);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    return null;
  }
  if (!url.hostname || isInAppHost(url.hostname) || isPrivateOrLoopbackHost(url.hostname)) {
    return null;
  }
  return url.toString();
}

export function isExternalSignal(rawUrl: string): boolean {
  const url = parseUrl(rawUrl);
  return Boolean(url && url.pathname.startsWith(EXTERNAL_SIGNAL_PREFIX));
}

export function parseExternalSignal(rawUrl: string): string | null {
  const url = parseUrl(rawUrl);
  if (!url || !url.pathname.startsWith(EXTERNAL_SIGNAL_PREFIX)) {
    return null;
  }
  const encoded = url.pathname.slice(EXTERNAL_SIGNAL_PREFIX.length);
  if (!encoded) {
    return null;
  }
  try {
    const decoded = decodeURIComponent(encoded);
    return externalTarget(decoded);
  } catch {
    return null;
  }
}

export function parseSwitchSignal(rawUrl: string): string | null {
  const url = parseUrl(rawUrl);
  if (!url || !url.pathname.startsWith(SWITCH_SIGNAL_PREFIX)) {
    return null;
  }
  const key = url.pathname.slice(SWITCH_SIGNAL_PREFIX.length);
  if (key === 'next' || key === 'prev' || /^[1-9]$/.test(key)) {
    return key;
  }
  return null;
}

export function buildExternalLinkInitScript(): string {
  const hosts = JSON.stringify(IN_APP_HOSTS);
  return `(function () {
  // Top frame + https only so subframe Muse Spaces are never navigated away.
  if (window.top !== window.self) return;
  if (location.protocol !== 'https:' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
  if (window.__rjMusmulExternalLinks) return;
  window.__rjMusmulExternalLinks = true;
  var IN_APP = ${hosts};
  function isExternal(raw) {
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      var host = u.hostname.toLowerCase().replace(/\\.$/, '');
      for (var i = 0; i < IN_APP.length; i++) {
        if (host === IN_APP[i] || host.endsWith('.' + IN_APP[i])) return null;
      }
      return u.href;
    } catch (e) { return null; }
  }
  function signal(href) {
    location.assign('${EXTERNAL_SIGNAL_PREFIX}' + encodeURIComponent(href));
  }
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0) return;
    var node = event.target;
    while (node && node.tagName !== 'A') node = node.parentElement;
    if (!node || !node.href) return;
    if (node.hasAttribute('download')) return;
    var href = isExternal(node.href);
    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted) return;
    signal(href);
  }, true);
  var nativeOpen = window.open;
  window.open = function (url) {
    if (url) {
      var href = isExternal(String(url));
      if (href) {
        if (navigator.userActivation && navigator.userActivation.isActive) {
          signal(href);
        }
        return null;
      }
    }
    return nativeOpen.apply(window, arguments);
  };
})();`;
}
