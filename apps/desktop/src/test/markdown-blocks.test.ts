import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from '../lib/markdownBlocks';
import type { InlineNode } from '../lib/markdownInline';

// seq 10863: URL ссылки содержит пробел и квадратные скобки (`[no value]`).
const MUTE_LABEL = '🔕 Замьютить алерт на 2 часа';
const MUTE_URL = 'https://grafana.eye.salute.ru/alerting/silence/new?matcher=reason%3D[no value]&matcher=wa_tenant%3Dx';
const MUTE_MD = `Проверить распределение. [${MUTE_LABEL}](${MUTE_URL})`;

function collectLinks(nodes: readonly InlineNode[]): Extract<InlineNode, { kind: 'link' }>[] {
  const out: Extract<InlineNode, { kind: 'link' }>[] = [];
  for (const n of nodes) {
    if (n.kind === 'link') out.push(n);
    else if ('children' in n) out.push(...collectLinks(n.children));
  }
  return out;
}

function flatText(nodes: readonly InlineNode[]): string {
  return nodes
    .map((n) => (n.kind === 'strong' || n.kind === 'em' || n.kind === 'strike' ? flatText(n.children) : 'text' in n ? n.text : ''))
    .join('');
}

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

describe('markdownBlocks: ссылка с [no value] в URL (REQ-04 §5.3, T-GUI-04.3)', () => {
  it('даёт ровно один link-узел с label и без сырого URL в тексте', () => {
    const blocks = parseMarkdownBlocks(MUTE_MD);
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    expect(block.kind).toBe('paragraph');
    if (block.kind !== 'paragraph') return;
    const links = collectLinks(block.nodes);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe(MUTE_LABEL);
    expect(flatText(block.nodes)).not.toContain('https://grafana');
  });

  it('кодирует пробел и скобки в href: %20, %5B, %5D', () => {
    const block = parseMarkdownBlocks(MUTE_MD)[0];
    if (block.kind !== 'paragraph') throw new Error('expected paragraph');
    const [link] = collectLinks(block.nodes);
    expect(link).toBeDefined();
    expect(link.href).toMatch(/^https:\/\/grafana\.eye\.salute\.ru\//);
    expect(link.href).toContain('%5Bno%20value%5D');
    expect(link.href).not.toMatch(/[ [\]]/);
  });

  it('считает вложенные скобки до парной ")" и не обрывает ссылку раньше', () => {
    const md = '[Открыть](https://example.com/a_(b)?x=[y z]) конец';
    const block = parseMarkdownBlocks(md)[0];
    if (block.kind !== 'paragraph') throw new Error('expected paragraph');
    const links = collectLinks(block.nodes);
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('Открыть');
    expect(flatText(block.nodes)).toContain('конец');
    expect(flatText(block.nodes)).not.toContain('https://example.com');
  });

  it('небезопасная схема: выводится только label, без сырого URL и без link-узла', () => {
    const block = parseMarkdownBlocks('[Клик](javascript:alert(1)) тут')[0];
    if (block.kind !== 'paragraph') throw new Error('expected paragraph');
    expect(collectLinks(block.nodes)).toHaveLength(0);
    const text = flatText(block.nodes);
    expect(text).toContain('Клик');
    expect(text).not.toContain('javascript:');
  });
});
