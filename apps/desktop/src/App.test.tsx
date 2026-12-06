import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import App from './App';
import { api } from './api';
import { installMockBridge } from './test/mm-bridge-mock';

function renderApp() {
  const mock = installMockBridge();
  render(<App />);
  return mock;
}

afterEach(() => {
  delete window.mostiq;
  delete window.desktopApi;
});

describe('Триаж, Workspace и Side Panel вкладки', () => {

  it('показывает Каналы №1, 4 вкладки inbox (Треды первой) и Поиск в NavTabs; TopBar без ThemeQuickToggle; Паспорт и чат справа без вкладок', async () => {
    const mock = renderApp();
    const navTabs = within(document.querySelector('.tabs') as HTMLElement).getAllByRole('tab');
    expect(navTabs.map((t) => t.textContent)).toEqual([
      'Лента', 'Каналы', 'Треды', '@Упоминания', 'Активные', 'ToDo', 'Поиск',
    ]);
    expect(navTabs[0].getAttribute('data-testid')).toBe('nav-tab-feed');
    expect(navTabs[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('nav-tab-mentions').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('theme-quick-toggle')).toBeNull();
    const sidePanel = screen.getByTestId('side-panel');
    expect(within(sidePanel).queryAllByRole('tab')).toHaveLength(0);
    expect(within(sidePanel).getByTestId('thread-chat-panel')).toBeTruthy();
    expect(screen.queryByTestId('sticky-passport')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'ToDo' }));
    expect(await screen.findByTestId('todo-list')).toBeTruthy();
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'GET' && c.path === '/todo?status=open')).toBe(true));
    expect(screen.getByRole('tab', { name: 'ToDo' }).getAttribute('aria-selected')).toBe('true');
  });

  it('вкладка «Треды» шлёт GET /inbox?tab=threads&source=local (CRT выключен) и не фильтрует треды локально', async () => {
    const mock = renderApp();
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByTestId('nav-tab-threads'));
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'GET' && c.path === '/inbox?tab=threads&source=local')).toBe(true));
    expect(screen.getByTestId('nav-tab-threads').getAttribute('aria-selected')).toBe('true');
    expect(mock.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/inbox'))).toHaveLength(0);
  });

  it('двигание разделителя шлёт 0 PATCH во время move и 1 PATCH на release', async () => {
    const mock = renderApp();
    await screen.findByTestId('slim-thread-header');
    const splitter = screen.getByTestId('pane-splitter-left');
    fireEvent(splitter, Object.assign(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 260 }), { pointerId: 1 }));
    fireEvent(window, Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 300 }), { pointerId: 1 }));
    fireEvent(window, Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 320 }), { pointerId: 1 }));
    expect(mock.calls.filter((c) => c.method === 'PATCH' && c.path === '/settings/ui/workspace')).toHaveLength(0);
    fireEvent(window, Object.assign(new MouseEvent('pointerup', { bubbles: true, clientX: 320 }), { pointerId: 1 }));
    await waitFor(() => {
      const patches = mock.calls.filter((c) => c.method === 'PATCH' && c.path === '/settings/ui/workspace');
      expect(patches).toHaveLength(1);
    });
  });
});

describe('Slim Header & Панель Паспорта с кликабельными ссылками', () => {

  it('редактирует паспорт (incl. overview/окно), защищает title_locked и открывает https-ссылку через IPC', async () => {
    const openSpy = vi.fn().mockResolvedValue({ ok: true });
    window.desktopApi = { openExternal: openSpy };
    const mock = renderApp();
    const header = await screen.findByTestId('slim-thread-header');
    expect(screen.queryByTestId('sticky-passport')).toBeNull();
    expect(document.querySelector('.workspace-grid')).not.toBeNull();
    await waitFor(() => expect(within(header).getByTestId('thread-header-title').textContent).toBe('Релиз SDK 2.0'));
    expect(within(screen.getByTestId('passport-panel')).getByTestId('passport-gist').textContent).toContain('Обсуждают сроки релиза SDK 2.0');
    expect(within(header).queryByTestId('header-summarize-btn')).toBeNull();
    fireEvent.click(within(header).getByTestId('chat-header-dot-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-ai-summary'));
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'POST' && c.path === '/threads/t1/passport/enrich')).toBe(true));
    const panel = await screen.findByTestId('passport-panel');
    expect(within(panel).getByTestId('passport-summary-view')).toBeTruthy();
    expect(within(panel).getByTestId('passport-overview').textContent).toContain('Общий контекст выпуска SDK 2.0');
    expect(within(panel).getByTestId('passport-gist').textContent).toContain('LLM: релиз сдвинут на пятницу');
    expect(within(panel).queryByTestId('passport-place')).toBeNull();
    fireEvent.click(within(panel).getByTestId('passport-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-passport-edit'));
    fireEvent.change(within(panel).getByLabelText('Заголовок треда'), { target: { value: 'Мой релиз SDK' } });
    fireEvent.change(within(panel).getByLabelText('Общее описание'), { target: { value: 'Обновлённый контекст SDK' } });
    fireEvent.change(within(panel).getByLabelText('Ответственный'), { target: { value: '@ivan' } });
    fireEvent.change(within(panel).getByLabelText('Следующий шаг'), { target: { value: 'Проверить https://docs.example.test/sdk' } });
    fireEvent.change(within(panel).getByLabelText('Теги'), { target: { value: 'sdk, release' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => {
      const patch = mock.calls.find((c) => c.method === 'PATCH' && c.path === '/threads/t1/passport');
      expect(patch?.body).toMatchObject({ title: 'Мой релиз SDK', overview: 'Обновлённый контекст SDK', title_locked: 1, title_source: 'manual' });
    });
    await waitFor(() => expect(within(header).getByRole('button', { name: 'Замок заголовка' }).getAttribute('aria-pressed')).toBe('true'));
    const extLink = await within(panel).findByTestId('passport-external-link');
    expect(extLink.getAttribute('href')).toBe('https://docs.example.test/sdk');
    fireEvent.click(extLink);
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://docs.example.test/sdk'));
    fireEvent.click(within(panel).getByTestId('passport-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-passport-enrich'));
    await within(panel).findByText('LLM: релиз сдвинут на пятницу');
    const panelLoc = readFileSync(`${process.cwd()}/src/components/PassportPanel.tsx`, 'utf8').split('\n').length;
    expect(panelLoc).toBeLessThanOrEqual(130);
  });

  it('показывает дерево каналов без вложенных <button>, draft-иконку и топики канала', async () => {
    const store = new Map<string, string>();
    const prevStorage = window.localStorage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        get length() { return store.size; },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => store.clear(),
      },
    });
    window.localStorage.setItem('mostiq_draft_ch-1', 'Черновик в канал');
    try {
      renderApp();
      await screen.findByTestId('slim-thread-header');
      fireEvent.click(screen.getByTestId('toggle-channels-btn'));
      const browser = await screen.findByTestId('channel-browser');
      const tree = await within(browser).findByTestId('channel-tree');
      expect(tree.querySelectorAll('button button')).toHaveLength(0);
      expect(within(tree).getByTestId('channel-draft-icon-ch-1')).toBeTruthy();
      expect(within(tree).getByTestId('channel-unread-ch-1').textContent).toBe('1');
      const catBtn = within(tree).getByTestId('category-toggle-cat-1');
      expect(catBtn.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(catBtn);
      expect(catBtn.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(catBtn);
      fireEvent.click(await within(browser).findByTestId('channel-item-ch-1'));
      await within(browser).findByTestId('active-channel-title');
      fireEvent.click(await within(browser).findByTestId('channel-topic-t1'));
      expect(within(browser).getByTestId('channels-back-btn')).toBeTruthy();
    } finally {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('для DM показывает resolved_display_name и при фокусе запрашивает focus_post_id', async () => {
    const mock = renderApp();
    mock.state.threads[1].focus_post_id = 'm3';
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByRole('button', { name: /Анна Петрова/ }));
    await waitFor(() => expect(screen.getByTestId('thread-header-place').textContent).toBeTruthy());
    await waitFor(() => expect(mock.calls.some((c) => c.path.includes('focus_post_id=m3'))).toBe(true));
  });
});

describe('Группировка ленты, отправка в MM и Поиск по центру', () => {

  it('показывает 5 сгруппированных сообщений и отправляет ответ через window.mostiq.mmConfirmSend', async () => {
    const mock = renderApp();
    await screen.findByText('Сборка упала');
    expect(screen.queryByTestId('burst-toggle')).toBeNull();
    const rows = document.querySelectorAll('.feed-row');
    expect(Array.from(rows).map((el) => el.getAttribute('data-group-position'))).toEqual(['first', 'middle', 'middle', 'last', 'single']);
    expect(rows[0]?.getAttribute('data-self')).toBe('false');
    expect(rows[4]?.getAttribute('data-self')).toBe('true');
    expect(screen.queryByTestId('mm-send-btn')).toBeNull();
    const input = screen.getByTestId('draft-composer-input');
    fireEvent.change(input, { target: { value: 'Отправляю ответ' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(mock.confirmSendCalls).toEqual([{ thread_id: 't1', text: 'Отправляю ответ' }]));
    expect(screen.getByTestId('mm-send-status').textContent).toBe('Отправлено в Mattermost');
  });

  it('Cmd+K открывает поиск по центру и кнопка «← К результатам поиска» возвращает назад', async () => {
    window.localStorage?.removeItem('mostiq.search.llm');
    const search = api.search;
    let finishLlm!: () => void;
    const pendingLlm = new Promise<void>((resolve) => { finishLlm = resolve; });
    const searchSpy = vi.spyOn(api, 'search').mockImplementation(async (q, options) => {
      if (options?.llm) await pendingLlm;
      return search(q, options);
    });
    const mock = renderApp();
    await screen.findByTestId('slim-thread-header');
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const workspace = await screen.findByTestId('search-workspace');
    expect(screen.getByTestId('center-workspace').contains(workspace)).toBe(true);
    const checkbox = within(workspace).getByTestId('center-search-llm') as HTMLInputElement;
    await waitFor(() => expect(checkbox.checked).toBe(true));
    expect(checkbox.disabled).toBe(false);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    fireEvent.change(within(workspace).getByLabelText('Поисковый запрос'), { target: { value: 'релиз' } });
    await waitFor(() => expect(within(workspace).getAllByTestId('search-group')).toHaveLength(2));
    expect(searchSpy.mock.calls.map(([, options]) => options?.llm)).toEqual([false]);
    expect(within(workspace).queryByTestId('search-fast-badge')).toBeNull();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    fireEvent.keyDown(within(workspace).getByLabelText('Поисковый запрос'), { key: 'Enter' });
    await waitFor(() => expect(searchSpy.mock.calls.map(([, options]) => options?.llm)).toEqual([false, true]));
    expect(within(workspace).getByTestId('search-llm-loading')).toBeTruthy();
    expect(within(workspace).getAllByTestId('search-group')).toHaveLength(2);
    expect(within(workspace).queryByTestId('search-fast-badge')).toBeNull();
    await act(async () => finishLlm());
    expect(await within(workspace).findByTestId('search-fast-badge')).toBeTruthy();
    expect(within(workspace).queryByTestId('search-llm-loading')).toBeNull();
    expect(within(workspace).getByTestId('search-latency-badge').textContent).toBe('42 мс');
    const hitBtn = within(workspace).getByText('релиз завтра').closest('button')!;
    fireEvent.click(hitBtn);
    await waitFor(() => expect(mock.calls.some((c) => c.path.includes('visited'))).toBe(true));
    const returnBar = await screen.findByTestId('search-return-bar');
    fireEvent.click(within(returnBar).getByRole('button', { name: /К результатам поиска/ }));
    expect((screen.getByLabelText('Поисковый запрос') as HTMLInputElement).value).toBe('релиз');
    expect(screen.getAllByTestId('search-group')).toHaveLength(2);
  });
});

describe('Настройки: аккордеоны, Anti-Noise, LLM SSOT & Security', () => {

  it('управляет аккордеонами Настроек, Anti-Noise, LLM reasoning_effort, SSOT и TriageBar', async () => {
    const mock = renderApp();
    await screen.findByTestId('slim-thread-header');
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    const settings = await screen.findByTestId('settings-panel');
    for (const id of ['appearance', 'mm-connection', 'channel', 'policy', 'anti-noise', 'llm']) {
      expect(within(settings).getByTestId(`${id}-accordion-toggle`).getAttribute('aria-expanded')).toBe('false');
    }
    fireEvent.click(within(settings).getByTestId('mm-connection-accordion-toggle'));
    expect(within(settings).getByTestId('mm-connection-accordion-toggle').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(settings).getByTestId('channel-accordion-toggle'));
    fireEvent.click(within(settings).getByLabelText('Alert-канал'));
    await screen.findByTestId('thread-header-alert-badge');
    fireEvent.click(within(settings).getByLabelText('Уведомления канала'));
    await screen.findByTestId('thread-header-mute-badge');
    fireEvent.click(within(settings).getByTestId('anti-noise-accordion-toggle'));
    const noise = within(settings).getByTestId('anti-noise-settings');
    fireEvent.click(within(noise).getByLabelText('Канал'));
    await waitFor(() => expect((within(noise).getByLabelText('Цель правила') as HTMLInputElement).value).toBe('sdk-dev'));
    fireEvent.click(within(noise).getByTestId('anti-noise-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-create-rule'));
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'POST' && c.path === '/mute-rules')).toBe(true));
    fireEvent.click(within(noise).getByTestId('anti-noise-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-explain-rule'));
    await screen.findByTestId('decision-trace');
    fireEvent.click(within(noise).getByTestId('anti-noise-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-replay-dry-run'));
    expect((await screen.findByTestId('replay-result')).textContent).toContain('dry-run');
    fireEvent.click(within(noise).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mock.calls.some((c) => c.path === '/mute-rules/undo/audit-1')).toBe(true));
    fireEvent.click(within(settings).getByTestId('llm-accordion-toggle'));
    const llm = within(settings).getByTestId('llm-settings');
    await waitFor(() => expect(within(llm).getByTestId('llm-availability-status').textContent).toContain('LLM доступен · моделей: 2'));
    const effortSel = within(llm).getByTestId('llm-reasoning-select') as HTMLSelectElement;
    expect(effortSel.value).toBe('off');
    fireEvent.change(effortSel, { target: { value: 'off' } });
    fireEvent.click(within(llm).getByRole('button', { name: 'Сохранить LLM' }));
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'PATCH' && c.path === '/settings/llm' && JSON.stringify(c.body).includes('"off"'))).toBe(true));
    act(() => mock.emit({ type: 'llm.status', llm_available: false, llm_status_reason: 'VPN offline' }));
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    await waitFor(() => expect(screen.getByTestId('menu-item-ai-summary').getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    act(() => mock.emit({ type: 'llm.status', llm_available: true, llm_status_reason: null }));
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    await waitFor(() => expect(screen.getByTestId('menu-item-ai-summary').getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    fireEvent.click(screen.getByTestId('settings-modal-close'));
    expect(await screen.findByTestId('passport-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-answered'));
    await waitFor(() => expect(mock.calls.some((c) => c.method === 'POST' && c.path.endsWith('/triage') && JSON.stringify(c.body).includes('answered'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Анна Петрова/ }));
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    await waitFor(() => {
      const answeredItem = screen.getByTestId('menu-item-answered');
      expect(
        answeredItem.getAttribute('aria-disabled') === 'true' ||
        (answeredItem as HTMLButtonElement).disabled ||
        (answeredItem.textContent ?? '').includes('Вы уже ответили')
      ).toBe(true);
    });
    expect(screen.queryByTestId('triage-answered-btn')).toBeNull();
    expect(screen.queryByTestId('triage-reply-reason')).toBeNull();
  });

  it('electron security: isolation, loopback-only core/LLM, quiet toast, narrow preload', () => {
    const main = ['main.mjs', 'windows.mjs', 'toast.mjs', 'ipc.mjs'].map((f) => readFileSync(`${process.cwd()}/electron/${f}`, 'utf8')).join('\n');
    const security = readFileSync(`${process.cwd()}/electron/security.mjs`, 'utf8');
    const preload = readFileSync(`${process.cwd()}/electron/preload.cjs`, 'utf8');
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/nodeIntegration:\s*false/);
    expect(main).toContain('showInactive()');
    expect(security).toContain('MM_CLIENT_DATA_DIR');
    expect(preload).toContain('contextBridge.exposeInMainWorld');
    expect(preload).not.toMatch(/exposeInMainWorld\(\s*'ipcRenderer'/);
  });
});
