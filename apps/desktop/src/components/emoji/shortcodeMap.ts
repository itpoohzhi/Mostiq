// Канонические шорткоды реакций Mattermost (зеркало packages/mostiq-core/src/emoji-aliases.js).
export const EMOJI_SHORTCODE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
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

export const QUICK_REACTION_NAMES: readonly string[] = Object.freeze([
  '+1',
  'heart',
  'fire',
  'tada',
  'clap',
  'salute',
  '100',
  '146',
]);

export function canonicalEmojiName(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/^:|:$/g, '').toLowerCase();
  if (!cleaned) return '';
  return EMOJI_SHORTCODE_ALIASES[cleaned] ?? cleaned;
}

export const BUILTIN_EMOJI_UNICODE: Readonly<Record<string, string>> = Object.freeze({
  '+1': '👍',
  '-1': '👎',
  heart: '❤️',
  fire: '🔥',
  eyes: '👀',
  rocket: '🚀',
  white_check_mark: '✅',
  heavy_check_mark: '✔️',
  tada: '🎉',
  clap: '👏',
  pray: '🙏',
  thinking_face: '🤔',
  joy: '😂',
  '100': '💯',
  salute: '🫡',
  // Корпоративный бейдж: emojiResolve отдаёт его как badge, а не как Unicode-глиф.
  '146': '146%',
  x: '❌',
});
