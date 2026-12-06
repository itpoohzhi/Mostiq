// Безопасный inline-Markdown для системного тоста: экранирование ДО разметки, 0 сети, allowlist схем (REQ-01, AD-006).

export function str(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(value) {
  return str(value).replace(/[&<>"']/g, (c) => ESC[c]);
}

export function sliceCodePoints(value, max) {
  const chars = Array.from(str(value));
  return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(0, max)).join('');
}

export function decodeEntities(value) {
  return str(value).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k];
    const cp = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

const encodeBrackets = (v) => v.replace(/\[/g, '%5B').replace(/\]/g, '%5D');

// Скобки IPv6-хоста в authority (`//[::1]:8787`) — синтаксис URL, их не трогаем; кодируем только path/query/hash.
function encodeHrefBrackets(s) {
  const m = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*)([\s\S]*)$/);
  return m ? m[1] + encodeBrackets(m[2]) : encodeBrackets(s);
}

// decode → кодирование пробела и [] (кроме authority) → URL → allowlist; возвращает НЕэкранированный href (экранировать один раз при выводе).
export function safeToastHref(dest) {
  const s = encodeHrefBrackets(decodeEntities(dest).trim().replace(/\s/g, '%20'));
  if (!s) return null;
  try {
    const u = new URL(s);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

export function shortenDisplayUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'mailto:') return u.pathname;
    const full = `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
    return full.length > 42 ? `${u.hostname}/…` : full;
  } catch {
    return sliceCodePoints(rawUrl, 42);
  }
}

const EMOJI = {
  '+1': '👍', thumbsup: '👍', thumbup: '👍', like: '👍',
  '-1': '👎', thumbsdown: '👎',
  heart: '❤️', love: '❤️',
  fire: '🔥', flame: '🔥',
  eyes: '👀', look: '👀',
  rocket: '🚀', ship: '🚀',
  white_check_mark: '✅', check: '✅', checkmark: '✅',
  heavy_check_mark: '✔️', done: '✔️',
  tada: '🎉', party: '🎉',
  clap: '👏', applause: '👏',
  pray: '🙏', thanks: '🙏',
  thinking_face: '🤔', thinking: '🤔',
  joy: '😂', lol: '😂',
  '100': '💯', hundred: '💯',
  salute: '🫡', saluting_face: '🫡',
  '146': '146%',
  x: '❌', no: '❌',
  warning: '⚠️',
};
const FENCE = /```(?:[\w+-]*\r?\n)?([\s\S]*?)(?:```|$)/g;
const AUTOLINK = /(^|[\s(])((?:https?:\/\/|mailto:)(?:(?!&lt;|&gt;)[^\s<)])*[^\s<).,!?])/gi;

function matchEnd(s, from, open, close) {
  let depth = 0;
  for (let k = from; k < s.length; k += 1) {
    if (s[k] === open) depth += 1;
    else if (s[k] === close && (depth -= 1) === 0) return k;
  }
  return -1;
}

// Сбалансированный сканер [label](dest) и ![alt](dest): dest до ПАРНОЙ ')', пробелы и [] внутри допустимы.
function scanLinks(s, fn) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const img = s[i] === '!' && s[i + 1] === '[';
    const open = img ? i + 1 : i;
    const close = s[open] === '[' ? matchEnd(s, open, '[', ']') : -1;
    const end = close > 0 && s[close + 1] === '(' ? matchEnd(s, close + 1, '(', ')') : -1;
    if (end < 0) { out += s[i]; i += 1; continue; }
    out += fn(s.slice(open + 1, close), s.slice(close + 2, end), img);
    i = end + 1;
  }
  return out;
}

function emphasis(t) {
  return t
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w_])__([^_]+)__(?=[^\w_]|$)/g, '$1<strong>$2</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^\w*])\*([^*]+)\*(?=[^\w*]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])@([a-z0-9._-]{1,64})/gi, '$1<span class="toast-mention">@$2</span>')
    .replace(/(?<![\w:]):([a-z0-9_+-]+):(?![\w:])/gi, (_m, name) => `<span class="toast-emoji">${EMOJI[name.toLowerCase()] ?? `:${name}:`}</span>`);
}

// Вход — уже экранированный текст одной строки. Код и ссылки прячутся в слоты, чтобы разметка не лезла внутрь тегов.
function inline(escaped) {
  const slots = [];
  const stash = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  const link = (href, label) => stash(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  let s = escaped.replace(/`([^`\n]+)`/g, (_m, c) => stash(`<code>${c}</code>`));
  s = scanLinks(s, (label, dest, img) => {
    if (img) return `🖼 ${label}`;
    const href = safeToastHref(dest);
    return href ? link(href, emphasis(label)) : label;
  });
  s = s.replace(AUTOLINK, (m, lead, raw) => {
    const href = safeToastHref(raw);
    return href ? lead + link(href, escapeHtml(shortenDisplayUrl(href))) : m;
  });
  s = emphasis(s.replace(/\u0000 [-+] (?=\S)/g, '\u0000 • '));
  // Восстановление слотов до фиксированной точки; верхняя граница — число слотов + 1 (вложенность не глубже).
  const maxPasses = slots.length + 1;
  for (let n = 0; n < maxPasses && s.includes('\u0000'); n += 1) {
    const next = s.replace(/\u0000(\d+)\u0000/g, (_m, k) => slots[k] ?? '');
    if (next === s) break;
    s = next;
  }
  // Гарантия: остаточные маркеры слотов не попадают в вывод.
  s = s.replace(/\u0000\d+\u0000/g, '');
  return s;
}

function renderLine(line) {
  const t = line.replace(/\s+$/, '');
  const fmt = (v) => inline(escapeHtml(v));
  let m;
  if ((m = t.match(/^#{1,6}\s+(.+)$/))) return `<strong>${fmt(m[1])}</strong>`;
  if ((m = t.match(/^\s*>\s?(.*)$/))) return `<span class="toast-quote">${fmt(m[1])}</span>`;
  if ((m = t.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/))) return `${m[1] === ' ' ? '☐' : '☑'} ${fmt(m[2])}`;
  if ((m = t.match(/^\s*[-*+]\s+(.+)$/))) return `• ${fmt(m[1])}`;
  if ((m = t.match(/^\s*(\d+)[.)]\s+(.+)$/))) return `${m[1]}. ${fmt(m[2])}`;
  if ((m = t.match(/^\s*\|(.*)\|$/))) {
    if (/^[\s|:-]+$/.test(t)) return null;
    return m[1].split('|').map((c) => c.trim()).filter(Boolean).map(fmt).join(' · ');
  }
  return fmt(line);
}

export function renderToastInlineMarkdown(value) {
  const text = str(value).replace(/\u0000/g, '');
  if (!text) return '';
  const unfenced = text.replace(FENCE, (_m, body) => {
    const first = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return first ? `\`${first.replaceAll('`', "'")}\` …` : '';
  });
  return unfenced.split(/\r?\n/).map(renderLine).filter((l) => l !== null).join('<br>');
}

export function stripToastMarkdown(value) {
  return scanLinks(str(value), (label, _dest, img) => (img ? `🖼 ${label}` : label))
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^\w_])__([^_]+)__(?=[^\w_]|$)/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*]+)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g, '$1$2')
    .trim();
}

// После среза удаляет незакрытые маркеры (```, `, ***, **, __, ~~, [label](…), [label), чтобы в UI не висели «звёздочки».
export function dropUnclosedMarkers(value) {
  const mask = (src) => src.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  const cut = (src, i, n) => (i < 0 ? src : src.slice(0, i) + src.slice(i + n));
  const odd = (src, tok) => (src.split(tok).length - 1) % 2 === 1;
  let s = str(value);
  if (odd(s, '```')) s = cut(s, s.lastIndexOf('```'), 3);
  if (odd(mask(s), '`')) s = cut(s, mask(s).lastIndexOf('`'), 1);
  const pending = new Map();
  for (const match of s.matchAll(/```[\s\S]*?```|`[^`\n]*`|\*\*\*|\*\*|__|~~|\*|(?<!\w)_|_(?!\w)/g)) {
    const tok = match[0];
    if (tok.startsWith('`')) continue;
    if (pending.has(tok)) pending.delete(tok);
    else pending.set(tok, match.index);
  }
  for (const [tok, idx] of [...pending].sort((a, b) => b[1] - a[1])) s = cut(s, idx, tok.length);
  return s
    .replace(/(^|[^*~])[*~]$/, '$1')
    .replace(/(!?)\[([^\]\n]*)\]\([^)\n]*$/, (_m, bang, label) => (bang ? `🖼 ${label}` : label))
    .replace(/!?\[[^\]\n]*$/, (m) => m.replace(/^!?\[/, ''));
}

export function sliceToastText(value, max) {
  const full = str(value);
  const cut = sliceCodePoints(full, max);
  return cut === full ? cut : dropUnclosedMarkers(cut);
}
