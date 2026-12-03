import { describe, expect, it } from 'vitest';
import { applyMarkdownAction, insertMarkdownLink, insertTextAtCursor } from '../components/composer/markdownActions';

describe('markdownActions (REQ-06)', () => {
  it('wraps and toggles inline formatting without losing selection', () => {
    const s1 = applyMarkdownAction({ value: 'привет мир', selectionStart: 0, selectionEnd: 6 }, 'bold');
    expect(s1).toEqual({ value: '**привет** мир', selectionStart: 2, selectionEnd: 8 });
    const s2 = applyMarkdownAction(s1, 'bold');
    expect(s2).toEqual({ value: 'привет мир', selectionStart: 0, selectionEnd: 6 });

    expect(applyMarkdownAction({ value: 'hi', selectionStart: 2, selectionEnd: 2 }, 'italic')).toEqual({
      value: 'hi**', selectionStart: 3, selectionEnd: 3,
    });
    expect(applyMarkdownAction({ value: 'old', selectionStart: 0, selectionEnd: 3 }, 'strike').value).toBe('~~old~~');
    expect(applyMarkdownAction({ value: 'a\nb', selectionStart: 0, selectionEnd: 3 }, 'code').value).toBe('```\na\nb\n```');
  });

  it('toggles list/quote lines and validates safe link URLs', () => {
    const list = applyMarkdownAction({ value: 'one\ntwo', selectionStart: 0, selectionEnd: 7 }, 'list');
    expect(list.value).toBe('- one\n- two');
    expect(applyMarkdownAction(list, 'list').value).toBe('one\ntwo');
    expect(applyMarkdownAction({ value: 'one\ntwo', selectionStart: 0, selectionEnd: 7 }, 'ordered_list').value).toBe('1. one\n1. two');
    expect(applyMarkdownAction({ value: 'quote', selectionStart: 0, selectionEnd: 5 }, 'quote').value).toBe('> quote');

    expect(insertMarkdownLink({ value: 'см ', selectionStart: 3, selectionEnd: 3 }, 'дока', 'javascript:alert(1)')).toBeNull();
    expect(insertMarkdownLink({ value: 'см ', selectionStart: 3, selectionEnd: 3 }, 'дока', 'https://example.org/doc')?.value)
      .toBe('см [дока](https://example.org/doc)');
    expect(insertTextAtCursor({ value: 'ok ', selectionStart: 3, selectionEnd: 3 }, '👍 ').value).toBe('ok 👍 ');
  });
});
