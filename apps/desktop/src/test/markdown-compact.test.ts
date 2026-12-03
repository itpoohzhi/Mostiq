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
});
