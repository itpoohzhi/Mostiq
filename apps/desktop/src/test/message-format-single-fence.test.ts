import { describe, expect, it } from 'vitest';
import { parseMessageSegments } from '../lib/messageFormat';

describe('messageFormat single-backtick multiline blocks (REQ-01)', () => {
  it('parses techsupp_bot single-backtick block while preserving inline backticks and triple fences', () => {
    const msg = ':status-info: **Рахманкулов** изменил статус запроса на:\n`\nУточнение\n`';
    const segs = parseMessageSegments(msg);
    expect(segs).toEqual([
      { kind: 'text', text: ':status-info: **Рахманкулов** изменил статус запроса на:' },
      { kind: 'code', text: 'Уточнение' },
    ]);

    const inlineOnly = 'Статус `В работе (1ЛТП) ` сегодня';
    expect(parseMessageSegments(inlineOnly)).toEqual([{ kind: 'text', text: inlineOnly }]);

    const triple = 'До:\n```ts\nconst x = 1;\n```\nПосле';
    expect(parseMessageSegments(triple)).toEqual([
      { kind: 'text', text: 'До:' },
      { kind: 'code', lang: 'ts', text: 'const x = 1;' },
      { kind: 'text', text: 'После' },
    ]);
  });
});
