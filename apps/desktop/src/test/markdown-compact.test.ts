import { describe, expect, it } from 'vitest';
import { parseCompactMarkdown } from '../lib/markdownCompact';

describe('markdownCompact (REQ-01)', () => {
  it('strips block prefixes and renders compact inline Markdown + emojis cleanly', () => {
    const raw = '> :jiratask: **Создан запрос** [TPDZO-83344](https://tasks.example.ru/TPDZO-83344)\n`\nУточнение\n`';
    const nodes = parseCompactMarkdown(raw);
    expect(nodes.some((n) => n.kind === 'emoji' && n.name === 'jiratask')).toBe(true);
    expect(nodes.some((n) => n.kind === 'strong')).toBe(true);
    expect(nodes.some((n) => n.kind === 'link' && n.text === 'TPDZO-83344')).toBe(true);
    expect(nodes.some((n) => n.kind === 'text' && n.text.includes('Уточнение'))).toBe(true);
  });

  it('caps and strips huge unclosed triple-backtick input in linear time without ReDoS', () => {
    const start = Date.now();
    const evil = '```' + 'a'.repeat(200_000);
    const nodes = parseCompactMarkdown(evil);
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(250);
    const singleLineMultiFence = '```a```'.repeat(9362);
    const multiStart = Date.now();
    const multiNodes = parseCompactMarkdown(singleLineMultiFence);
    expect(Date.now() - multiStart).toBeLessThan(250);
    expect(multiNodes.length).toBeGreaterThan(0);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].kind).toBe('text');
  });
});
