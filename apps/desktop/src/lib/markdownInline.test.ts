import { describe, expect, it } from 'vitest';
import { parseInlineMarkdown } from './markdownInline';

describe('markdownInline EMOJI_RE (UX-v9 C-06)', () => {
  it('не распознаёт ISO-таймстемпы и время HH:MM:SS как эмодзи', () => {
    const nodes1 = parseInlineMarkdown('2026-11-18T12:00:00');
    expect(nodes1.some((n) => n.kind === 'emoji')).toBe(false);
    const nodes2 = parseInlineMarkdown('Время 12:00:00 и 23:59:59');
    expect(nodes2.some((n) => n.kind === 'emoji')).toBe(false);
  });

  it('распознаёт :100:, :+1:, :smile: как эмодзи', () => {
    const nodes = parseInlineMarkdown(':100: :+1: :smile:');
    const emojis = nodes.filter((n) => n.kind === 'emoji').map((n) => n.name);
    expect(emojis).toEqual(['100', '+1', 'smile']);
  });

  it('распознаёт подряд идущие :emoji: без пробелов и не ломает время HH:MM:SS', () => {
    const consecutive = parseInlineMarkdown(':rocket::rocket::rocket:');
    expect(consecutive.filter((n) => n.kind === 'emoji').map((n) => n.name)).toEqual(['rocket', 'rocket', 'rocket']);

    const mixed = parseInlineMarkdown('Релиз :rocket::rocket::rocket: в 12:00:00');
    expect(mixed.filter((n) => n.kind === 'emoji').map((n) => n.name)).toEqual(['rocket', 'rocket', 'rocket']);
  });
});
