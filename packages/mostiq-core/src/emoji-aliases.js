// Канонические шорткоды реакций Mattermost (зеркалируются с apps/desktop/src/components/emoji/shortcodeMap.ts).
export const EMOJI_SHORTCODE_ALIASES = Object.freeze({
  '+1': '+1',
  thumbsup: '+1',
  thumbup: '+1',
  like: '+1',
  '-1': '-1',
  thumbsdown: '-1',
  heart: 'heart',
  love: 'heart',
  fire: 'fire',
  flame: 'fire',
  eyes: 'eyes',
  look: 'eyes',
  rocket: 'rocket',
  ship: 'rocket',
  white_check_mark: 'white_check_mark',
  check: 'white_check_mark',
  checkmark: 'white_check_mark',
  heavy_check_mark: 'heavy_check_mark',
  done: 'heavy_check_mark',
  tada: 'tada',
  party: 'tada',
  clap: 'clap',
  applause: 'clap',
  pray: 'pray',
  thanks: 'pray',
  thinking_face: 'thinking_face',
  thinking: 'thinking_face',
  joy: 'joy',
  lol: 'joy',
  '100': '100',
  hundred: '100',
  salute: 'salute',
  saluting_face: 'salute',
  '146': '146',
  x: 'x',
  no: 'x',
});

export const SAFE_EMOJI_NAME_RE = /^[a-z0-9_+-]{1,64}$/;

export function normalizeEmojiName(raw) {
  const cleaned = String(raw || '').trim().replace(/^:|:$/g, '').toLowerCase();
  if (!cleaned) return '';
  return Object.hasOwn(EMOJI_SHORTCODE_ALIASES, cleaned) ? EMOJI_SHORTCODE_ALIASES[cleaned] : cleaned;
}

export function assertValidEmojiName(raw) {
  const normalized = normalizeEmojiName(raw);
  if (!SAFE_EMOJI_NAME_RE.test(normalized)) {
    const err = new Error('Недопустимое имя эмодзи');
    err.code = 'INVALID_EMOJI_NAME';
    err.status = 400;
    throw err;
  }
  return normalized;
}
