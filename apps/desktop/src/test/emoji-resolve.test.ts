import { describe, expect, it } from 'vitest';
import { resolveEmoji } from '../lib/emojiResolve';

describe('emojiResolve (REQ-02)', () => {
  it('resolves radiobutton≡radio_button and built-in Mattermost shortcodes cleanly offline', () => {
    const r1 = resolveEmoji('radiobutton');
    const r2 = resolveEmoji('radio_button');
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r1?.kind).toBe('glyph');
    expect(r2?.kind).toBe('glyph');
    expect(r1?.name).toBe(r2?.name);
    expect(r1?.label).toBe(':radiobutton:');
    if (r1?.kind === 'glyph' && r2?.kind === 'glyph') {
      expect(r1.char).toBe('🔘');
      expect(r1.char).toBe(r2.char);
    }

    expect(resolveEmoji(':pencil2:')).toMatchObject({ kind: 'glyph', char: '✏️' });
    expect(resolveEmoji('male-technologist')).toMatchObject({ kind: 'glyph', char: '👨‍💻' });
    expect(resolveEmoji('large_orange_diamond')).toMatchObject({ kind: 'glyph', char: '🔶' });
    expect(resolveEmoji('comment')).toMatchObject({ kind: 'glyph', char: '💬' });
  });

  it('resolves corporate badges and unknown shortcodes without network calls', () => {
    expect(resolveEmoji('status-info')).toEqual({
      kind: 'badge', text: 'INFO', name: 'status-info', label: ':status-info:', tone: 'info',
    });
    expect(resolveEmoji('jiratask')).toEqual({
      kind: 'badge', text: 'JIRA', name: 'jira_task', label: ':jiratask:', tone: 'task',
    });
    expect(resolveEmoji('jira_task')).toMatchObject({ kind: 'badge', text: 'JIRA', tone: 'task' });
    expect(resolveEmoji('custom_corp_badge_extra')).toBeNull();
    expect(resolveEmoji(':unknown_corp_emoji:')).toBeNull();
  });
});
