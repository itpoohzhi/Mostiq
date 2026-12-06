import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_UI_TAB, normalizeUiTab, TABS } from '../api/types';
import { fetchInbox } from '../api/threads';
import NavTabs from '../components/nav/NavTabs';
import { TopBar } from '../components/TopBar';

vi.mock('../api/client', () => ({ apiFetch: vi.fn(async () => ({ threads: [], generated_at: 1 })) }));
import { apiFetch } from '../api/client';
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('UX-v19: словарь и семь вкладок', () => {
  it('порядок точный, topbar без button, клавиатура переходит из Каналов в Треды', async () => {
    const onChange = vi.fn();
    const { container } = render(<><TopBar status={null} meName="Анна" /><NavTabs value="mentions" onChange={onChange} onOpenFeed={vi.fn()} onToggleChannels={vi.fn()} onOpenSearch={vi.fn()} /></>);
    await act(async () => {});
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(t => t.textContent)).toEqual(['Лента', 'Каналы', 'Треды', '@Упоминания', 'Активные', 'ToDo', 'Поиск']);
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/Нужен ответ|Замьюченные/);
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('threads');
    expect(document.activeElement).toBe(tabs[2]);
  });

  it('чистый профиль и устаревшие/неизвестные вкладки нормализуются в mentions', () => {
    expect(DEFAULT_UI_TAB).toBe('mentions');
    for (const raw of [undefined, null, '', 'needs_reply', 'muted', 'invalid']) expect(normalizeUiTab(raw)).toBe('mentions');
    expect(normalizeUiTab('pinned')).toBe('todo');
    for (const tab of TABS) expect(normalizeUiTab(tab.key)).toBe(tab.key);
  });

  it('fetchInbox по умолчанию запрашивает mentions, source/crt_tab сохраняются в обоих режимах', async () => {
    await fetchInbox();
    expect(apiFetch).toHaveBeenLastCalledWith('/inbox?tab=mentions', { signal: undefined });
    for (const source of ['local', 'crt'] as const) {
      await fetchInbox('threads', { source, crtTab: 'unreads' });
      expect(apiFetch).toHaveBeenLastCalledWith(`/inbox?tab=threads&source=${source}&crt_tab=unreads`, { signal: undefined });
    }
  });
});
