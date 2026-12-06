// Mattermost :shortcode: → Unicode для системного тоста. Применяется ДО усечения и разметки, чтобы не резать `:large_o...`.

export const TOAST_EMOJI_MAP = {
  large_orange_circle: '🟠', orange_circle: '🟠', large_green_circle: '🟢', green_circle: '🟢',
  large_blue_circle: '🔵', blue_circle: '🔵', large_yellow_circle: '🟡', yellow_circle: '🟡',
  large_purple_circle: '🟣', purple_circle: '🟣', large_red_circle: '🔴', red_circle: '🔴',
  large_brown_circle: '🟤', brown_circle: '🟤', white_circle: '⚪', black_circle: '⚫',
  large_orange_square: '🟧', orange_square: '🟧', large_green_square: '🟩', green_square: '🟩',
  large_blue_square: '🟦', blue_square: '🟦', large_yellow_square: '🟨', yellow_square: '🟨',
  large_red_square: '🟥', red_square: '🟥', large_purple_square: '🟪', purple_square: '🟪',
  white_large_square: '⬜', black_large_square: '⬛',
  large_orange_diamond: '🔶', large_blue_diamond: '🔷', small_orange_diamond: '🔸', small_blue_diamond: '🔹',
  rotating_light: '🚨', warning: '⚠️', white_check_mark: '✅', check: '✅', checkmark: '✅',
  heavy_check_mark: '✔️', done: '✔️', x: '❌', no: '❌', no_entry: '⛔', no_entry_sign: '🚫',
  fire: '🔥', flame: '🔥', rocket: '🚀', ship: '🚀', sparkles: '✨', tada: '🎉', party: '🎉',
  eyes: '👀', look: '👀', thumbsup: '👍', thumbup: '👍', like: '👍', '+1': '👍',
  thumbsdown: '👎', '-1': '👎', '100': '💯', hundred: '💯',
  wrench: '🔧', hammer_and_wrench: '🛠️', hammer: '🔨', bug: '🐛', bell: '🔔', mega: '📣', loudspeaker: '📢',
  zap: '⚡', bulb: '💡', link: '🔗', lock: '🔒', unlock: '🔓', key: '🔑', memo: '📝',
  hourglass: '⏳', hourglass_flowing_sand: '⏳', stopwatch: '⏱️', alarm_clock: '⏰', clock: '🕐',
  chart_with_upwards_trend: '📈', chart_with_downwards_trend: '📉', bar_chart: '📊',
  sos: '🆘', exclamation: '❗', heavy_exclamation_mark: '❗', question: '❓', grey_question: '❔',
  bangbang: '‼️', ok: '🆗', new: '🆕', up: '🆙', ok_hand: '👌', pray: '🙏', thanks: '🙏',
  clap: '👏', applause: '👏', wave: '👋', raised_hands: '🙌', muscle: '💪', point_right: '👉', point_left: '👈',
  point_up: '☝️', point_down: '👇', handshake: '🤝', v: '✌️', facepalm: '🤦', shrug: '🤷',
  slightly_smiling_face: '🙂', smile: '😄', smiley: '😃', grin: '😁', joy: '😂', lol: '😂', laughing: '😆',
  wink: '😉', blush: '😊', heart_eyes: '😍', thinking_face: '🤔', thinking: '🤔', neutral_face: '😐',
  confused: '😕', worried: '😟', disappointed: '😞', sob: '😭', cry: '😢', angry: '😠', rage: '😡',
  scream: '😱', sweat_smile: '😅', sunglasses: '😎', upside_down_face: '🙃', rolling_on_the_floor_laughing: '🤣',
  sleeping: '😴', skull: '💀', ghost: '👻', poop: '💩', see_no_evil: '🙈',
  robot: '🤖', robot_face: '🤖', gear: '⚙️', package: '📦', construction: '🚧', shield: '🛡️', crown: '👑',
  star: '⭐', star2: '🌟', heart: '❤️', love: '❤️', green_heart: '💚', blue_heart: '💙',
  yellow_heart: '💛', purple_heart: '💜', broken_heart: '💔', salute: '🫡', saluting_face: '🫡',
  pencil: '✏️', pencil2: '✏️', speech_balloon: '💬', comment: '💬', radio_button: '🔘',
  email: '📧', envelope: '✉️', calendar: '📅', date: '📅', pushpin: '📌', paperclip: '📎', book: '📖',
  clipboard: '📋', file_folder: '📁', mag: '🔍', mag_right: '🔎', trophy: '🏆', medal: '🏅',
  gift: '🎁', coffee: '☕', pizza: '🍕', beer: '🍺', beers: '🍻', cake: '🎂', sunny: '☀️', cloud: '☁️',
  umbrella: '☔', snowflake: '❄️', boom: '💥', collision: '💥', dizzy: '💫', zzz: '💤', recycle: '♻️',
  arrow_right: '➡️', arrow_left: '⬅️', arrow_up: '⬆️', arrow_down: '⬇️', arrows_counterclockwise: '🔄',
  rewind: '⏪', fast_forward: '⏩', stop_button: '⏹️', pause_button: '⏸️', play: '▶️',
  computer: '💻', desktop_computer: '🖥️', iphone: '📱', phone: '☎️', telephone: '☎️', battery: '🔋', electric_plug: '🔌',
  floppy_disk: '💾', cd: '💿', satellite: '📡', globe_with_meridians: '🌐', earth_africa: '🌍',
  money_with_wings: '💸', moneybag: '💰', dollar: '💵', credit_card: '💳', receipt: '🧾',
  shopping_cart: '🛒', house: '🏠', office: '🏢', hospital: '🏥', car: '🚗', airplane: '✈️',
  traffic_light: '🚦', checkered_flag: '🏁', triangular_flag_on_post: '🚩', crossed_flags: '🎌',
  dart: '🎯', game_die: '🎲', jigsaw: '🧩', test_tube: '🧪', microscope: '🔬', telescope: '🔭',
  scroll: '📜', page_facing_up: '📄', newspaper: '📰', label: '🏷️', bookmark: '🔖', hash: '#️⃣',
  male_technologist: '👨‍💻', female_technologist: '👩‍💻', 'male-technologist': '👨‍💻', 'female-technologist': '👩‍💻',
  man_technologist: '👨‍💻', woman_technologist: '👩‍💻', 'man-technologist': '👨‍💻', 'woman-technologist': '👩‍💻',
  '146': '146%',
};

const has = Object.prototype.hasOwnProperty;

// Один проход: код/URL/неймспейсы пропускаем как есть, остальное — `:shortcode:` по карте.
// `12:00:00` не трогаем (перед `:` стоит \w), смежные `:a::b:` работают.
const SCAN_RE = new RegExp([
  '(```[\\s\\S]*?(?:```|$))',
  '(`[^`\\n]+`)',
  '((?:https?:\\/\\/|mailto:|www\\.)(?:[^\\s<>()]+|\\([^\\s<>()]*\\))+)',
  '(\\w{1,64}(?:::[a-z0-9_+-]+)+)',
  '(::[a-z0-9_+-]+::)',
  '(?<!\\w):([a-z0-9_+-]+):(?!\\w)',
].join('|'), 'gi');

export function replaceToastEmojis(text, onNonPictographic) {
  const s = typeof text === 'string' ? text : text == null ? '' : String(text);
  return s.replace(SCAN_RE, (m, fence, code, url, ns, dbl, name) => {
    if (name === undefined) return m;
    const key = name.toLowerCase();
    if (!has.call(TOAST_EMOJI_MAP, key)) return m;
    const glyph = TOAST_EMOJI_MAP[key];
    if (onNonPictographic && !/\p{Extended_Pictographic}/u.test(glyph)) return onNonPictographic(glyph);
    return glyph;
  });
}

const EMOJI_GLYPH_SET = new Set(Object.values(TOAST_EMOJI_MAP).filter((g) => g && /\p{Extended_Pictographic}/u.test(g)));
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function wrapToastEmojiGlyphs(html) {
  let out = '';
  for (const { segment: seg } of GRAPHEME_SEGMENTER.segment(html)) {
    const base = seg.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
    out += EMOJI_GLYPH_SET.has(seg) || (base !== seg && EMOJI_GLYPH_SET.has(base))
      ? `<span class="toast-emoji">${seg}</span>`
      : seg;
  }
  return out;
}
