import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OFFLINE_EMOJI_INDEX } from '../components/emoji/EmojiPicker';
import { resolveEmojiChar } from '../components/emoji/emojiIndex';
import { EMOJI_SHORTCODE_ALIASES } from '../components/emoji/shortcodeMap';
import { EMOJI_SHORTCODE_ALIASES as CORE_EMOJI_SHORTCODE_ALIASES } from '../../../../packages/mostiq-core/src/emoji-aliases.js';

describe('offline emojiIndex & shortcodeMap parity (REQ-06/REQ-07)', () => {
  it('resolves aliases and matches Core EMOJI_SHORTCODE_ALIASES', () => {
    expect(OFFLINE_EMOJI_INDEX.all.length).toBeGreaterThanOrEqual(70);
    expect(resolveEmojiChar(OFFLINE_EMOJI_INDEX, 'thumbsup')).toBe('👍');
    expect(resolveEmojiChar(OFFLINE_EMOJI_INDEX, ':heart:')).toBe('❤️');
    expect(resolveEmojiChar(OFFLINE_EMOJI_INDEX, 'custom_nonexistent')).toBeNull();
    expect(EMOJI_SHORTCODE_ALIASES).toEqual(CORE_EMOJI_SHORTCODE_ALIASES);

    const root = resolve(import.meta.dirname, '..');
    for (const f of ['emoji-smileys-people.json', 'emoji-nature-food.json', 'emoji-activity-travel-objects.json', 'emoji-symbols-flags.json']) {
      const lines = readFileSync(resolve(root, 'components/emoji/data', f), 'utf8').split('\n').length;
      expect(lines).toBeLessThanOrEqual(280);
    }
  });
});
