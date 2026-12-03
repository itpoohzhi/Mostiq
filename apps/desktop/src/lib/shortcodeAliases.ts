// Канонизация emoji-шорткодов и встроенные глифы для Markdown/реакций (0 сетевых запросов).
import { BUILTIN_EMOJI_UNICODE, canonicalEmojiName } from '../components/emoji/shortcodeMap';

export const EXTENDED_SHORTCODE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  radiobutton: 'radio_button',
  radio_button: 'radio_button',
  jiratask: 'jira_task',
  jira_task: 'jira_task',
  statusinfo: 'status-info',
  'status-info': 'status-info',
  maletechnologist: 'male-technologist',
  male_technologist: 'male-technologist',
  'male-technologist': 'male-technologist',
  femaletechnologist: 'female-technologist',
  female_technologist: 'female-technologist',
  'female-technologist': 'female-technologist',
  largeorangediamond: 'large_orange_diamond',
  large_orange_diamond: 'large_orange_diamond',
  largebluediamond: 'large_blue_diamond',
  large_blue_diamond: 'large_blue_diamond',
  pencil: 'pencil2',
  pencil2: 'pencil2',
  whitecheckmark: 'white_check_mark',
  heavycheckmark: 'heavy_check_mark',
  speechballoon: 'speech_balloon',
  comment: 'comment',
});

export const EXTRA_BUILTIN_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  pencil2: '✏️',
  'male-technologist': '👨‍💻',
  'female-technologist': '👩‍💻',
  large_orange_diamond: '🔶',
  large_blue_diamond: '🔷',
  radio_button: '🔘',
  warning: '⚠️',
  bulb: '💡',
  bug: '🐛',
  memo: '📝',
  link: '🔗',
  speech_balloon: '💬',
  comment: '💬',
  question: '❓',
  exclamation: '❗',
  white_check_mark: BUILTIN_EMOJI_UNICODE.white_check_mark ?? '✅',
  heavy_check_mark: BUILTIN_EMOJI_UNICODE.heavy_check_mark ?? '✔️',
  ...BUILTIN_EMOJI_UNICODE,
});

export function normalizeShortcodeKey(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/^:|:$/g, '').toLowerCase();
  if (!cleaned) return '';
  if (Object.hasOwn(EXTENDED_SHORTCODE_ALIASES, cleaned)) {
    return EXTENDED_SHORTCODE_ALIASES[cleaned];
  }
  const compact = cleaned.replace(/[-_]/g, '');
  if (Object.hasOwn(EXTENDED_SHORTCODE_ALIASES, compact)) {
    return EXTENDED_SHORTCODE_ALIASES[compact];
  }
  return canonicalEmojiName(cleaned);
}
