import { describe, expect, it } from 'vitest';
import * as helpers from '../hooks/threadSessionHelpers';
import { parseThreadsPage } from '../hooks/threadSessionHelpers';

type PathArgs = {
  mode: 'crt' | 'all_threads';
  crtTab?: 'all' | 'unreads' | 'favorites';
  teamId?: string;
  cursor?: string | null;
  offset?: number;
  limit?: number;
};
type PathBuilder = (args: PathArgs) => string;

/** Контракт REQ-08 (AD-002): UI всегда просит tab=threads; all_threads → source=local. */
function buildPath(args: PathArgs): URLSearchParams {
  const fn = (helpers as unknown as { buildThreadsInboxPath?: PathBuilder }).buildThreadsInboxPath;
  expect(typeof fn, 'buildThreadsInboxPath должен быть экспортирован из threadSessionHelpers').toBe('function');
  const path = (fn as PathBuilder)(args);
  expect(path.startsWith('/inbox?')).toBe(true);
  return new URLSearchParams(path.slice('/inbox?'.length));
}

describe('buildThreadsInboxPath (REQ-08, W0-11)', () => {
  it('never emits tab=all_threads in any mode', () => {
    for (const mode of ['crt', 'all_threads'] as const) {
      for (const crtTab of ['all', 'unreads', 'favorites'] as const) {
        const q = buildPath({ mode, crtTab, teamId: 't1', offset: 10, limit: 500 });
        expect(q.get('tab')).toBe('threads');
        expect(q.getAll('tab')).not.toContain('all_threads');
      }
    }
  });

  it('adds source=local only in all_threads mode', () => {
    expect(buildPath({ mode: 'all_threads', crtTab: 'all' }).get('source')).toBe('local');
    expect(buildPath({ mode: 'crt', crtTab: 'all' }).get('source')).toBeNull();
  });

  it('keeps team_id, crt_tab and pagination params', () => {
    const q = buildPath({ mode: 'crt', crtTab: 'unreads', teamId: 'team 1', cursor: 'cur/1', limit: 200 });
    expect(q.get('team_id')).toBe('team 1');
    expect(q.get('crt_tab')).toBe('unreads');
    expect(q.get('cursor')).toBe('cur/1');
    expect(q.get('limit')).toBe('200');
    const local = buildPath({ mode: 'all_threads', crtTab: 'all', offset: 40, limit: 500 });
    expect(local.get('crt_tab')).toBeNull();
    expect(local.get('offset')).toBe('40');
    expect(local.get('limit')).toBe('500');
  });

  it('UX-v19 REQ-06: crt_tab не теряется в all_threads — /inbox?tab=threads&source=local&crt_tab=…', () => {
    for (const crtTab of ['unreads', 'favorites'] as const) {
      const q = buildPath({ mode: 'all_threads', crtTab, teamId: 't1' });
      expect(q.get('tab')).toBe('threads');
      expect(q.get('source')).toBe('local');
      expect(q.get('crt_tab')).toBe(crtTab);
      expect(q.get('cursor')).toBeNull();
    }
    expect(buildPath({ mode: 'all_threads', crtTab: 'all' }).get('crt_tab')).toBeNull();
  });
});

describe('parseThreadsPage unread_total / tab_counts (REQ-07, W0-11)', () => {
  const metaOf = (raw: unknown) => parseThreadsPage(raw, 'crt').meta as unknown as Record<string, unknown>;

  it('reads unread_total into meta.unreadTotal', () => {
    expect(metaOf({ threads: [], unread_total: 57 }).unreadTotal).toBe(57);
  });

  it('falls back to tab_counts.unreads when unread_total is absent', () => {
    expect(metaOf({ threads: [], tab_counts: { all: 90, unreads: 23, favorites: 2 } }).unreadTotal).toBe(23);
  });

  it('prefers unread_total over tab_counts and leaves null when neither is present', () => {
    expect(metaOf({ threads: [], unread_total: 57, tab_counts: { unreads: 23 } }).unreadTotal).toBe(57);
    expect(metaOf({ threads: [] }).unreadTotal ?? null).toBeNull();
  });
});

describe('threadSessionHelpers (REQ-01/REQ-11)', () => {
  it('propagates notify_enabled, sound_enabled, is_alert, reply_count and last_reply_at', () => {
    const parsed = parseThreadsPage({
      threads: [
        {
          id: 'th-1',
          channel_id: 'ch-1', peer_user_id: 'peer', peer_name: 'Анна Петрова', author_id: 'author', author_name: 'Автор', channel_type: 'D', team_id: 'team', subject: 'Тема', first_preview: 'Корневое', preview: 'Последнее',
          title: 'Тред с ответами',
          reply_count: 3,
          notify_enabled: 0,
          sound_enabled: 1,
          is_alert: 1,
          last_post_at: 1000,
          last_reply_at: 2500,
        },
      ],
    }, 'all_threads');
    expect(parsed.threads).toHaveLength(1);
    expect(parsed.threads[0]).toMatchObject({
      id: 'th-1',
      channel_id: 'ch-1', peer_user_id: 'peer', peer_name: 'Анна Петрова', author_id: 'author', author_name: 'Автор', channel_type: 'D', team_id: 'team', subject: 'Тема', first_preview: 'Корневое', preview: 'Последнее',
      reply_count: 3,
      notify_enabled: 0,
      sound_enabled: 1,
      is_alert: 1,
      last_reply_at: 2500,
    });
  });
});
