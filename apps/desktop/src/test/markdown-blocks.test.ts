import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from '../lib/markdownBlocks';

describe('markdownBlocks (REQ-01)', () => {
  it('parses headings, quotes, bullet and ordered lists and paragraphs', () => {
    const md = [
      '## Итоги релиза',
      '> Важная цитата',
      '> Вторая строка',
      '- Первый пункт',
      '- Второй **жирный**',
      '1. Шаг раз',
      '2. Шаг два',
      'Финальный абзац.',
    ].join('\n');
    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'quote', 'list', 'list', 'paragraph']);
    if (blocks[0].kind === 'heading') expect(blocks[0].level).toBe(2);
    if (blocks[1].kind === 'quote') expect(blocks[1].lines).toHaveLength(2);
    if (blocks[2].kind === 'list') expect(blocks[2].ordered).toBe(false);
    if (blocks[3].kind === 'list') expect(blocks[3].ordered).toBe(true);
  });
});
