import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { ComposerShell } from '../components/ComposerShell';
import { formatMarkdownBlockquote, insertQuoteIntoDraft } from '../lib/quoteMarkdown';
import { parseNavigateEvent } from '../lib/navTarget';

const fetchSpy = vi.fn();

beforeEach(() => { vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => { cleanup(); fetchSpy.mockClear(); vi.unstubAllGlobals(); });

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <ComposerShell threadId="th-1" value={value} onChange={setValue} />;
}

function quoteEvent(text: string, nonce: string) {
  const ev = new CustomEvent('mostiq:quote', { detail: { text, nonce }, cancelable: true });
  act(() => { window.dispatchEvent(ev); });
  return ev;
}

const input = () => screen.getByTestId('draft-composer-input') as HTMLTextAreaElement;

describe('UX v5 REQ-04 — quoteMarkdown', () => {
  it('построчный blockquote с завершающей пустой строкой', () => {
    expect(formatMarkdownBlockquote('первая\nвторая')).toBe('> первая\n> вторая\n\n');
    expect(formatMarkdownBlockquote('  первая \r\n\r\nвторая  ')).toBe('> первая\n>\n> вторая\n\n');
    expect(formatMarkdownBlockquote('   ')).toBe('');
  });

  it('insertQuoteIntoDraft сохраняет уже набранный черновик', () => {
    const res = insertQuoteIntoDraft('мой черновик', 'цитата');
    expect(res.value).toBe('мой черновик\n> цитата\n\n');
    expect(res.caret).toBe(res.value.length);
    expect(insertQuoteIntoDraft('', 'цитата').value).toBe('> цитата\n\n');
    expect(insertQuoteIntoDraft('черновик', '  ').value).toBe('черновик');
  });
});

describe('UX v5 REQ-04 — ComposerShell принимает mostiq:quote', () => {
  it('вставляет цитату в черновик, дедуплицирует nonce и не делает POST', async () => {
    render(<Harness />);
    const ev = quoteEvent('текст из сообщения', 'n-1');
    await waitFor(() => expect(input().value).toContain('> текст из сообщения'));
    expect(ev.defaultPrevented).toBe(true);
    quoteEvent('текст из сообщения', 'n-1');
    expect(input().value.match(/> текст из сообщения/g)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('дописывает цитату к существующему черновику с переводом строки', async () => {
    render(<Harness initial="уже набрано" />);
    quoteEvent('вторая строка', 'n-2');
    await waitFor(() => expect(input().value.startsWith('уже набрано\n> вторая строка')).toBe(true));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('UX v5 REQ-05 — parseNavigateEvent', () => {
  it('валидирует thread_id и опциональный post_id', () => {
    expect(parseNavigateEvent({ type: 'ui.navigate_thread', thread_id: 'th-1', post_id: 'p-9' }))
      .toEqual({ threadId: 'th-1', postId: 'p-9' });
    expect(parseNavigateEvent({ thread_id: 'th-1' })).toEqual({ threadId: 'th-1', postId: null });
    expect(parseNavigateEvent({ thread_id: 'th-1', click: { post_id: 'p-2' } }))
      .toEqual({ threadId: 'th-1', postId: 'p-2' });
    expect(parseNavigateEvent({ thread_id: 'th-1', post_id: 'bad id!' }))
      .toEqual({ threadId: 'th-1', postId: null });
    expect(parseNavigateEvent({ thread_id: '../etc/passwd' })).toBeNull();
    expect(parseNavigateEvent({ thread_id: 'x'.repeat(129) })).toBeNull();
    expect(parseNavigateEvent({ post_id: 'p-1' })).toBeNull();
    expect(parseNavigateEvent(null)).toBeNull();
  });
});
