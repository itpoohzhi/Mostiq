// Единый офлайн-резолвер :shortcode: → Unicode глиф или безопасный корпоративный/custom бейдж (REQ-02).
import { resolveEmojiChar } from '../components/emoji/emojiIndex';
import { OFFLINE_EMOJI_INDEX } from '../components/emoji/EmojiPicker';
import { BUILTIN_EMOJI_UNICODE } from '../components/emoji/shortcodeMap';
import { EXTRA_BUILTIN_GLYPHS, normalizeShortcodeKey } from './shortcodeAliases';

export type ResolvedEmoji =
  | { kind: 'glyph'; char: string; name: string; label: string }
  | { kind: 'badge'; text: string; name: string; label: string; tone: 'info' | 'task' | 'comment' | 'neutral' };

const EMOJI_CACHE = new Map<string, ResolvedEmoji | null>();

export function resolveEmoji(rawName: string): ResolvedEmoji | null {
  const stripped = String(rawName || '').trim().replace(/^:|:$/g, '');
  const label = `:${stripped || 'emoji'}:`;
  const key = normalizeShortcodeKey(stripped);
  const cacheKey = key || stripped;
  const cached = EMOJI_CACHE.get(cacheKey);
  if (cached !== undefined && (cached === null || cached.label === label)) return cached;

  let resolved: ResolvedEmoji | null = null;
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
    }
  }

  if (EMOJI_CACHE.size < 1000 && cacheKey) EMOJI_CACHE.set(cacheKey, resolved);
  return resolved;
}
