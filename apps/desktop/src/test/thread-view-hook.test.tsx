// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useThreadSession } from '../hooks/useThreadSession';
import { resetActiveTeamStoreForTests } from '../lib/activeTeam';
import { THREADS_FIXTURE } from './helpers/ux-v6-fixtures';

function Harness() {
  const s = useThreadSession();
  return (
    <div>
      {s.threads.map((t) => (
        <button key={t.id} type="button" data-testid={`pick-${t.id}`} onClick={() => s.selectThread(t.id)}>
          {`${t.id}:${t.unread}`}
        </button>
      ))}
    </div>
  );
}

describe('useThreadSession REQ-04 markThreadViewed on selectThread', () => {
  it('clears unread badge optimistically and calls POST /threads/:id/view without MM calls', async () => {
    resetActiveTeamStoreForTests('');
    const req = vi.fn(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/inbox')) return { threads: THREADS_FIXTURE, generated_at: 1, counters: {} };
      if (path === '/threads/th-1/view' && init?.method === 'POST') {
        return { ok: true, thread_id: 'th-1', channel_id: 'ch-g', team_id: 't-genai', unread_count: 0, was_unread: 3 };
      }
      if (path.startsWith('/threads/th-1')) return { id: 'th-1', messages: [], passport: { thread_id: 'th-1', title: 'Инцидент PgBouncer', status: 'needs_reply', gist: '', pains: [] } };
      if (path === '/health') return { state: 'ready', port: 8787, dataDir: '/tmp/m', restarts: 0 };
      if (path === '/notifications') return { notifications: [] };
      return {};
    });
    window.mmApi = {
      status: vi.fn(async () => ({ state: 'ready', port: 8787, dataDir: '/tmp/m', restarts: 0 })),
      request: req,
      onEvent: () => () => {},
    } as never;

    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('pick-th-1').textContent).toBe('th-1:3'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('pick-th-1'));
    });
    expect(screen.getByTestId('pick-th-1').textContent).toBe('th-1:0');
    expect(req).toHaveBeenCalledWith('/threads/th-1/view', expect.objectContaining({ method: 'POST' }));
  });
});
