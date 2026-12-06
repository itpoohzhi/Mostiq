// @vitest-environment jsdom
// UX-v19 REQ-06: CRT выключен по умолчанию в «Треды»; Все/Непрочитанные/Избранные работают в обоих режимах (source=local&crt_tab=…).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MmBridge, RequestOptions } from '../api';
import { CrtToolbar } from '../components/nav/CrtToolbar';
import { useThreadSession } from '../hooks/useThreadSession';
import { buildThreadsInboxPath } from '../hooks/threadSessionHelpers';
import { resetActiveTeamStoreForTests } from '../lib/activeTeam';
import { THREADS_FIXTURE } from './helpers/ux-v6-fixtures';

const READY = { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 } as const;

function installBridge() {
  const req = vi.fn(async (path: string, _init?: RequestOptions) => {
    if (path.startsWith('/inbox')) return { threads: THREADS_FIXTURE, generated_at: 1 };
    if (path.startsWith('/threads/')) return { id: 'th-1', messages: [], passport: { thread_id: 'th-1', title: 'T', status: 'open', gist: '', pains: [] } };
    return {};
  });
  window.mmApi = { request: req as unknown as MmBridge['request'], status: async () => READY, onEvent: () => () => {} } as unknown as MmBridge;
  return req;
}
const inboxPaths = (req: ReturnType<typeof installBridge>) => req.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith('/inbox'));

function Harness() {
  const s = useThreadSession();
  return (
    <div>
      <span data-testid="tab">{s.tab}</span>
      <span data-testid="mode">{s.threadsMode}</span>
      <button type="button" data-testid="open-threads" onClick={() => s.setTab('threads')} />
      <CrtToolbar
        statusText={s.crtStatusText} refreshing={s.crtRefreshing} threadsMode={s.threadsMode} onRefresh={s.refreshCrt} onToggleMode={s.toggleThreadsMode}
        threadFilters={{ value: s.crtTab, unreadCount: s.unreadThreadsCount, onChange: s.setCrtTab }}
      />
    </div>
  );
}

beforeEach(() => resetActiveTeamStoreForTests(''));
afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('UX-v19 REQ-06: CRT по умолчанию выключен', () => {
  it('стартовая вкладка «@Упоминания» (mentions), режим all_threads, aria-pressed=false у тумблера CRT', async () => {
    const req = installBridge();
    render(<Harness />);
    expect(screen.getByTestId('tab').textContent).toBe('mentions');
    expect(screen.getByTestId('mode').textContent).toBe('all_threads');
    const toggle = screen.getByTestId('threads-mode-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('data-mode')).toBe('all_threads');
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=mentions'));
    expect(inboxPaths(req).some((p) => p.includes('needs_reply') || p.includes('tab=muted'))).toBe(false);
  });

  it('вкладка «Треды» по умолчанию запрашивает source=local без CRT-курсора', async () => {
    const req = installBridge();
    render(<Harness />);
    fireEvent.click(screen.getByTestId('open-threads'));
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=threads&source=local'));
    expect(inboxPaths(req).some((p) => p.includes('cursor='))).toBe(false);
  });

  it('тумблер включает CRT (aria-pressed=true, без source=local) и выключает обратно', async () => {
    const req = installBridge();
    render(<Harness />);
    fireEvent.click(screen.getByTestId('open-threads'));
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=threads&source=local'));
    fireEvent.click(screen.getByTestId('threads-mode-toggle'));
    expect(screen.getByTestId('threads-mode-toggle').getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=threads'));
    fireEvent.click(screen.getByTestId('threads-mode-toggle'));
    expect(screen.getByTestId('threads-mode-toggle').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('UX-v19 REQ-06: crt_tab в обоих режимах', () => {
  it('фильтры Все/Непрочитанные/Избранные в all_threads шлют source=local&crt_tab=…', async () => {
    const req = installBridge();
    render(<Harness />);
    fireEvent.click(screen.getByTestId('open-threads'));
    fireEvent.click(screen.getByRole('tab', { name: /Непрочитанные/ }));
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=threads&source=local&crt_tab=unreads'));
    fireEvent.click(screen.getByRole('tab', { name: /Избранные/ }));
    await waitFor(() => expect(inboxPaths(req)).toContain('/inbox?tab=threads&source=local&crt_tab=favorites'));
    fireEvent.click(screen.getByRole('tab', { name: 'Все' }));
    await waitFor(() => expect(inboxPaths(req).filter((p) => p === '/inbox?tab=threads&source=local').length).toBeGreaterThan(1));
  });

  it('buildThreadsInboxPath: crt_tab сохраняется и в crt, и в all_threads; курсор только в crt', () => {
    expect(buildThreadsInboxPath({ mode: 'all_threads', crtTab: 'unreads', teamId: 't1' })).toBe('/inbox?tab=threads&source=local&team_id=t1&crt_tab=unreads');
    expect(buildThreadsInboxPath({ mode: 'crt', crtTab: 'favorites', cursor: 'c1' })).toBe('/inbox?tab=threads&crt_tab=favorites&cursor=c1');
    expect(buildThreadsInboxPath({ mode: 'all_threads', crtTab: 'all', cursor: 'c1', offset: 5 })).toBe('/inbox?tab=threads&source=local&offset=5');
  });
});
