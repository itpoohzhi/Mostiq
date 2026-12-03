// Единый офлайн-резолвер :shortcode: → Unicode глиф или безопасный корпоративный/custom бейдж (REQ-02).
import { resolveEmojiChar } from '../components/emoji/emojiIndex';
import { OFFLINE_EMOJI_INDEX } from '../components/emoji/EmojiPicker';
import { BUILTIN_EMOJI_UNICODE } from '../components/emoji/shortcodeMap';
import { EXTRA_BUILTIN_GLYPHS, normalizeShortcodeKey } from './shortcodeAliases';

export type ResolvedEmoji =
  | { kind: 'glyph'; char: string; name: string; label: string }
  | { kind: 'badge'; text: string; name: string; label: string; tone: 'info' | 'task' | 'comment' | 'neutral' };

const EMOJI_CACHE = new Map<string, ResolvedEmoji>();

function badgeLabel(canonical: string): string {
  const clean = canonical.replace(/[-_]+/g, ' ').trim() || 'emoji';
  const chars = Array.from(clean);
  return chars.length <= 12 ? clean : chars.slice(0, 12).join('');
}

export function resolveEmoji(rawName: string): ResolvedEmoji {
  const stripped = String(rawName || '').trim().replace(/^:|:$/g, '');
  const label = `:${stripped || 'emoji'}:`;
  const key = normalizeShortcodeKey(stripped);
  const cached = EMOJI_CACHE.get(key || stripped);
  if (cached && cached.label === label) return cached;

  let resolved: ResolvedEmoji;
  if (key === 'status-info') {
    resolved = { kind: 'badge', text: 'INFO', name: key, label, tone: 'info' };
  } else if (key === 'jira_task') {
    resolved = { kind: 'badge', text: 'JIRA', name: key, label, tone: 'task' };
  } else if (key === '146') {
    resolved = { kind: 'badge', text: BUILTIN_EMOJI_UNICODE['146'] ?? '146%', name: key, label, tone: 'neutral' };
  } else if (key && Object.hasOwn(EXTRA_BUILTIN_GLYPHS, key)) {
    resolved = { kind: 'glyph', char: EXTRA_BUILTIN_GLYPHS[key], name: key, label };
  } else {
    const idxChar = key ? resolveEmojiChar(OFFLINE_EMOJI_INDEX, key) : null;
    if (idxChar) {
      resolved = { kind: 'glyph', char: idxChar, name: key, label };
    } else if (key === 'comment') {
      resolved = { kind: 'badge', text: 'COMMENT', name: key, label, tone: 'comment' };
    } else {
      resolved = { kind: 'badge', text: badgeLabel(key || stripped), name: key || stripped, label, tone: 'neutral' };
    }
  }

  if (EMOJI_CACHE.size < 1000) EMOJI_CACHE.set(key || stripped, resolved);
  return resolved;
}
