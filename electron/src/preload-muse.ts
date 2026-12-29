// Untrusted sandboxed preload for isolated Muse account partitions (persist:acc-<id>).
//
// SECURITY CONTRACT:
// - Imports ONLY webFrame from 'electron'. Zero relative require(), zero fs/Buffer.
// - Exposes ZERO shell IPC, ZERO renderer message bridges, ZERO global bindings.
// - Injects privacy isolation (timezone/lang/geo/WebRTC/WebTransport/dns-prefetch)
//   and trusted external-link click interception into the page main world.

import { webFrame } from 'electron';

interface PreloadIsolationConfig {
  gen: number;
  timezone: string | null;
  language: string | null;
  geolocation: 'block' | 'fake' | 'system';
  latitude: number | null;
  longitude: number | null;
  blockWebrtc: boolean;
  microphone: 'granted' | 'denied' | 'prompt';
  camera: 'granted' | 'denied' | 'prompt';
}

const DEFAULT_CONFIG: PreloadIsolationConfig = {
  gen: 0,
  timezone: 'UTC',
  language: 'en-US',
  geolocation: 'block',
  latitude: null,
  longitude: null,
  blockWebrtc: true,
  microphone: 'prompt',
  camera: 'prompt'
};

const EXTERNAL_SIGNAL_PREFIX = '/__rj-musmul-external/';
const SWITCH_SIGNAL_PREFIX = '/__rj-musmul-switch/';
const IN_APP_HOSTS = [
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

function parseIsolationFromArgv(): PreloadIsolationConfig {
  const prefix = '--rj-isolation=';
  try {
    const argv = typeof process !== 'undefined' && Array.isArray(process.argv) ? process.argv : [];
    const arg = argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
    if (!arg) {
      return DEFAULT_CONFIG;
    }
    let b64 = arg.slice(prefix.length).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PreloadIsolationConfig>;
    if (!parsed || typeof parsed !== 'object') {
      return DEFAULT_CONFIG;
    }
    const geo =
      parsed.geolocation === 'fake' || parsed.geolocation === 'system' || parsed.geolocation === 'block'
        ? parsed.geolocation
        : 'block';
    const media = (v: unknown): 'granted' | 'denied' | 'prompt' =>
      v === 'granted' || v === 'denied' || v === 'prompt' ? v : 'prompt';
    return {
      gen: typeof parsed.gen === 'number' && Number.isFinite(parsed.gen) ? parsed.gen : 0,
      timezone: parsed.timezone === null ? null : typeof parsed.timezone === 'string' ? parsed.timezone : 'UTC',
      language: parsed.language === null ? null : typeof parsed.language === 'string' ? parsed.language : 'en-US',
      geolocation: geo,
      latitude: typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude) ? parsed.latitude : null,
      longitude: typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude) ? parsed.longitude : null,
      blockWebrtc: typeof parsed.blockWebrtc === 'boolean' ? parsed.blockWebrtc : true,
      microphone: media(parsed.microphone),
      camera: media(parsed.camera)
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function buildMainWorldBootstrap(config: PreloadIsolationConfig): string {
  const serialized = JSON.stringify(config);
  const hosts = JSON.stringify(IN_APP_HOSTS);
  return `(function(){
  if (window.__rjMusmulIsolated) return;
  window.__rjMusmulIsolated = true;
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
    var attachObserver = function () {
      if (!document.documentElement) return;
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
    };
    if (document.documentElement) attachObserver();
    else document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
  } catch (e) {}

  try {
    if (window.top === window.self && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost') && !window.__rjMusmulExternalLinks) {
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
    }
  } catch (e) {}
})();`;
}

const config = parseIsolationFromArgv();
void webFrame.executeJavaScript(buildMainWorldBootstrap(config), false).catch(() => undefined);
