import { describe, expect, it } from 'vitest';
import { parseInlineMarkdown } from '../lib/markdownInline';

describe('markdownInline (REQ-01)', () => {
  it('parses strong, em, strike, code, emoji and links safely while preserving snake_case', () => {
    const nodes = parseInlineMarkdown(
      ':status-info: **Жирный** *курсив* ~~старый~~ `devops_support` techsupp_bot [Шаблоны](https://tasks.example.ru/1)',
    );
    expect(nodes.some((n) => n.kind === 'emoji' && n.name === 'status-info')).toBe(true);
    expect(nodes.some((n) => n.kind === 'strong')).toBe(true);
    expect(nodes.some((n) => n.kind === 'em')).toBe(true);
    expect(nodes.some((n) => n.kind === 'strike')).toBe(true);
    expect(nodes.some((n) => n.kind === 'code' && n.text === 'devops_support')).toBe(true);
    expect(nodes.some((n) => n.kind === 'link' && n.text === 'Шаблоны')).toBe(true);
    expect(nodes.some((n) => n.kind === 'text' && n.text.includes('techsupp_bot'))).toBe(true);
  });

  it('blocks unsafe javascript: links and never formats inside inline code', () => {
    const unsafe = parseInlineMarkdown('[Клик](javascript:alert(1)) `**not_bold** :fire:`');
    expect(unsafe.some((n) => n.kind === 'blocked')).toBe(true);
    expect(unsafe.some((n) => n.kind === 'link')).toBe(false);
    expect(unsafe.some((n) => n.kind === 'code' && n.text === '**not_bold** :fire:')).toBe(true);
  });
});
