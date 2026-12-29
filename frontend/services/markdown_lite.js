/**
 * Safe escape-first Markdown renderer built exclusively with DOM APIs.
 * Never passes user or model text through innerHTML; renders mermaid blocks
 * via pure-SVG mermaid_lite.js after asserting zero unsafe tags/attributes.
 */
import { renderMermaidToSvg } from './mermaid_lite.js';

const SAFE_URL_RE = /^https?:\/\/[^\s<>"'`]+$/i;
const UNSAFE_SVG_RE =
  /<(?:script|foreignObject|iframe|object|embed)\b|<[^>]*\bon[a-z]+\s*=|<[^>]*\b(?:href|xlink:href)\s*=\s*["']?\s*javascript:/i;

function appendText(parent, text) {
  if (!text) {
    return;
  }
  if (typeof document.createTextNode === 'function') {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  // Fallback for minimal DOM shims without createTextNode
  parent.childNodes.push({ nodeType: 3, textContent: String(text), parentNode: parent });
}

function isSafeHttpUrl(url) {
  const trimmed = String(url || '').trim();
  if (!SAFE_URL_RE.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Parse inline markdown (code, links, bold, italic) safely into DOM nodes.
 */
function renderInlineInto(parent, text, opts = {}) {
  const src = String(text || '');
  const tokenRe =
    /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*|__([^_\n]+)__)|(\*([^*\n]+)\*|_([^_\n]+)_)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRe.exec(src)) !== null) {
    if (match.index > lastIndex) {
      appendText(parent, src.slice(lastIndex, match.index));
    }

    if (match[1]) {
      const codeEl = document.createElement('code');
      codeEl.className = 'gc-md-code';
      codeEl.textContent = match[1].slice(1, -1);
      parent.appendChild(codeEl);
    } else if (match[2]) {
      const label = match[3];
      const href = match[4];
      if (isSafeHttpUrl(href)) {
        const a = document.createElement('a');
        a.className = 'gc-md-link';
        a.setAttribute('href', href);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.textContent = label;
        if (typeof opts.onOpenLink === 'function') {
          a.addEventListener('click', (evt) => {
            evt?.preventDefault?.();
            opts.onOpenLink(href);
          });
        }
        parent.appendChild(a);
      } else {
        // Unsafe protocol (javascript:, data:, file:, etc.) degrades to plain text.
        appendText(parent, `${label} (${href})`);
      }
    } else if (match[5]) {
      const strong = document.createElement('strong');
      strong.textContent = match[6] ?? match[7] ?? '';
      parent.appendChild(strong);
    } else if (match[8]) {
      const em = document.createElement('em');
      em.textContent = match[9] ?? match[10] ?? '';
      parent.appendChild(em);
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < src.length) {
    appendText(parent, src.slice(lastIndex));
  }
}

function buildCodeBlock(code, lang, opts = {}) {
  const normLang = String(lang || '').trim().toLowerCase();
  if (normLang === 'mermaid') {
    const res = renderMermaidToSvg(code, opts.dark !== false);
    const wrap = document.createElement('div');
    wrap.className = 'gc-md-mermaid';
    if (res.ok && res.svg && !UNSAFE_SVG_RE.test(res.svg)) {
      const svgHost = document.createElement('div');
      svgHost.className = 'gc-md-mermaid-svg';
      svgHost.setAttribute('data-mermaid-kind', res.kind || 'diagram');
      svgHost.innerHTML = res.svg;
      wrap.appendChild(svgHost);
      return wrap;
    }
    const note = document.createElement('div');
    note.className = 'gc-md-mermaid-fallback';
    note.textContent = res.error || 'Unsupported Mermaid diagram type; showing source.';
    wrap.appendChild(note);
    const pre = document.createElement('pre');
    pre.className = 'gc-md-pre';
    const codeEl = document.createElement('code');
    codeEl.textContent = code;
    pre.appendChild(codeEl);
    wrap.appendChild(pre);
    return wrap;
  }

  const wrap = document.createElement('div');
  wrap.className = 'gc-md-codeblock';
  if (normLang) {
    const langTag = document.createElement('div');
    langTag.className = 'gc-md-code-lang';
    langTag.textContent = normLang;
    wrap.appendChild(langTag);
  }
  const pre = document.createElement('pre');
  pre.className = 'gc-md-pre';
  const codeEl = document.createElement('code');
  codeEl.textContent = code;
  pre.appendChild(codeEl);
  wrap.appendChild(pre);
  return wrap;
}

/**
 * Render Markdown safely into a container element using DOM APIs.
 * @param {HTMLElement} container
 * @param {string} markdown
 * @param {{ dark?: boolean, onOpenLink?: (href: string) => void }} [opts]
 */
export function renderMarkdownInto(container, markdown, opts = {}) {
  if (!container) {
    return container;
  }
  container.innerHTML = '';
  const root = renderMarkdownElement(markdown, opts);
  container.appendChild(root);
  return root;
}

/**
 * Render Markdown safely into a detached `.gc-md` wrapper element.
 * @param {string} markdown
 * @param {{ dark?: boolean, onOpenLink?: (href: string) => void }} [opts]
 */
export function renderMarkdownElement(markdown, opts = {}) {
  const root = document.createElement('div');
  root.className = 'gc-md';

  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (```lang ... ```)
    const fenceOpen = line.match(/^\s*```([A-Za-z0-9_-]*)\s*$/);
    if (fenceOpen) {
      const lang = fenceOpen[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        i += 1; // consume closing fence
      }
      root.appendChild(buildCodeBlock(codeLines.join('\n'), lang, opts));
      continue;
    }

    // Heading (#..######)
    const headMatch = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (headMatch) {
      const level = Math.min(6, Math.max(1, headMatch[1].length));
      const tag = level <= 2 ? 'h3' : level === 3 ? 'h4' : 'h5';
      const heading = document.createElement(tag);
      heading.className = `gc-md-h gc-md-h${level}`;
      renderInlineInto(heading, headMatch[2].trim(), opts);
      root.appendChild(heading);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      const hr = document.createElement('hr');
      hr.className = 'gc-md-hr';
      root.appendChild(hr);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const bq = document.createElement('blockquote');
      bq.className = 'gc-md-quote';
      quoteLines.forEach((ql, idx) => {
        if (idx > 0) {
          bq.appendChild(document.createElement('br'));
        }
        renderInlineInto(bq, ql, opts);
      });
      root.appendChild(bq);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = document.createElement('ul');
      ul.className = 'gc-md-list';
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInlineInto(li, lines[i].replace(/^\s*[-*+]\s+/, ''), opts);
        ul.appendChild(li);
        i += 1;
      }
      root.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol = document.createElement('ol');
      ol.className = 'gc-md-list gc-md-list--ordered';
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInlineInto(li, lines[i].replace(/^\s*\d+[.)]\s+/, ''), opts);
        ol.appendChild(li);
        i += 1;
      }
      root.appendChild(ol);
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const p = document.createElement('p');
    p.className = 'gc-md-p';
    paraLines.forEach((pl, idx) => {
      if (idx > 0) {
        p.appendChild(document.createElement('br'));
      }
      renderInlineInto(p, pl, opts);
    });
    root.appendChild(p);
  }

  return root;
}

/**
 * Redact emails, API keys, Bearer tokens, JWTs, PEM blocks, and WireGuard keys
 * before exporting Group Chat PNG share cards or logs.
 * @param {string} raw
 * @returns {string}
 */
export function redactSensitiveText(raw) {
  let out = String(raw || '');
  // PEM private key blocks
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY]'
  );
  // WireGuard PrivateKey / PresharedKey values (>= 8 chars)
  out = out.replace(
    /\b((?:PrivateKey|PresharedKey)\s*=\s*)[A-Za-z0-9+/=_-]{8,}/gi,
    '$1[REDACTED]'
  );
  // Email addresses: alice.smith@gmail.com -> a***@gmail.com
  out = out.replace(
    /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    '$1***@$2'
  );
  // Common provider / platform API keys and RJ Musmul keys (incl. ghu_)
  out = out.replace(
    /\b(sk-(?:proj-|or-v1-|ant-)?|AIza|ghp_|gho_|ghu_|github_pat_|xox[baprs]-|rjmm_)[A-Za-z0-9_-]{10,}\b/g,
    '$1********'
  );
  // AWS access keys
  out = out.replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '$1****************');
  // HTTP Basic Authorization credentials
  out = out.replace(
    /\b(Authorization\s*:\s*Basic\s+)[A-Za-z0-9._~+/=-]{6,}/gi,
    '$1********'
  );
  // Explicit Bearer tokens
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1********');
  // JWT tokens
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    'eyJ********'
  );
  // Mobile Relay pairing URL fragments (#t=, #k=, #relay=, #room=, #s=)
  out = out.replace(
    /#(?=(?:[^#\s"'`)]*&)?(?:t|k|relay|room|s)=)[^\s"'`)]+/gi,
    '#[REDACTED]'
  );
  // Mobile Relay query/standalone params (>= 4 chars)
  out = out.replace(
    /([?&](?:t|k|s|relay|room)=)[A-Za-z0-9._~+%/-]{4,}=*/gi,
    '$1[REDACTED]'
  );
  // Mobile Relay Worker WebSocket subprotocol tokens (auth.<hostToken> / secret.<relaySecret>)
  out = out.replace(/\b(auth|secret)\.[A-Za-z0-9_+/-]{8,}=*/gi, '$1.[REDACTED]');
  return out;
}
