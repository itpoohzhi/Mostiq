import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import App from './App';
import { installMockBridge } from './test/mm-bridge-mock';

function renderApp() {
  const mock = installMockBridge();
  render(<App />);
  return mock;
}

describe('Триаж и Side Panel вкладки', () => {
  it('показывает 5 вкладок inbox и 3 вкладки Side Panel', async () => {
    const mock = renderApp();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.slice(0, 5).map((tab) => tab.textContent)).toEqual([
      'Нужен ответ', '@Упоминания', 'Активные', 'Закреплённые', 'Замьюченные',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');

    const sidePanel = screen.getByTestId('side-panel');
    const sideTabs = within(sidePanel).getAllByRole('tab');
    expect(sideTabs.map((tab) => tab.textContent)).toEqual(['Поиск', 'Паспорт', 'Настройки']);

    fireEvent.click(screen.getByRole('tab', { name: 'Замьюченные' }));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.path === '/inbox?tab=muted')).toBe(true);
    });
    expect(screen.getByRole('tab', { name: 'Замьюченные' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Sticky Passport & Панель Паспорта', () => {
  it('показывает компактный StickyPassport и полный редактор с ручным обновлением', async () => {
    const mock = renderApp();
    const sticky = await screen.findByTestId('sticky-passport');
    expect(sticky.dataset.sticky).toBe('true');
    expect(sticky.className).toContain('sticky-passport');
    expect(screen.getByTestId('topbar-search-input')).toBeTruthy();
    expect(document.querySelector('.workspace-grid')).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId('sticky-passport-title').textContent).toBe('Релиз SDK 2.0'));

    fireEvent.click(within(sticky).getByTestId('summarize-thread-btn'));
    await waitFor(() => expect(mock.calls.some((call) => call.method === 'POST' && call.path === '/threads/t1/passport/enrich')).toBe(true));

    fireEvent.click(within(sticky).getByRole('button', { name: 'Паспорт треда' }));
    const panel = await screen.findByTestId('passport-panel');
    expect(within(panel).getByTestId('passport-summary-view')).toBeTruthy();
    expect(within(panel).getByTestId('passport-place').textContent).toBe('sdk-dev');

    fireEvent.click(within(panel).getByTestId('passport-edit-btn'));
    const title = within(panel).getByLabelText('Заголовок треда') as HTMLInputElement;
    expect(title.value).toBe('Релиз SDK 2.0');

    fireEvent.change(title, { target: { value: 'Мой релиз SDK' } });
    fireEvent.change(within(panel).getByLabelText('Ответственный'), { target: { value: '@ivan' } });
    fireEvent.change(within(panel).getByLabelText('Следующий шаг'), { target: { value: 'Проверить стенд' } });
    fireEvent.change(within(panel).getByLabelText('Теги'), { target: { value: 'sdk, release' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      const patch = mock.calls.find((call) => call.method === 'PATCH' && call.path === '/threads/t1/passport');
      expect(patch?.body).toMatchObject({ title: 'Мой релиз SDK', title_locked: 1, title_source: 'manual' });
    });
    expect(within(panel).getByRole('button', { name: 'Замок заголовка' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(panel).getByTestId('title-lock-hint')).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Обновить паспорт' }));
    await within(panel).findByText('LLM: релиз сдвинут на пятницу');
    expect(mock.calls.some((call) => call.method === 'POST' && call.path === '/threads/t1/passport/enrich')).toBe(true);
    fireEvent.click(within(panel).getByTestId('passport-edit-btn'));
    expect((within(panel).getByLabelText('Заголовок треда') as HTMLInputElement).value).toBe('Мой релиз SDK');
  });

  it('показывает список всех каналов и список топиков выбранного канала', async () => {
    renderApp();
    await screen.findByTestId('sticky-passport');
    const toggleChannelsBtn = screen.getByTestId('toggle-channels-btn');
    expect(toggleChannelsBtn.closest('.tabs')).not.toBeNull();
    fireEvent.click(toggleChannelsBtn);
    const browser = await screen.findByTestId('channel-browser');
    const chBtn = await within(browser).findByTestId('channel-item-ch-1');
    fireEvent.click(chBtn);
    await within(browser).findByTestId('active-channel-title');
    const topicBtn = await within(browser).findByTestId('channel-topic-t1');
    fireEvent.click(topicBtn);
    expect(within(browser).getByTestId('channels-back-btn')).toBeTruthy();
  });

  it('для DM показывает resolved_display_name', async () => {
    renderApp();
    await screen.findByTestId('sticky-passport');
    fireEvent.click(screen.getByRole('button', { name: /Анна Петрова/ }));
    await waitFor(() => expect(screen.getByTestId('sticky-passport-place').textContent).toBeTruthy());
  });
});

describe('Визуальная группировка сообщений в ленте', () => {
  it('показывает все сообщения серии в чате с groupPosition без аккордеона', async () => {
    renderApp();
    await screen.findByText('Сборка упала');
    expect(screen.queryByTestId('burst-toggle')).toBeNull();
    expect(screen.getByText('Логи тут')).toBeTruthy();
    expect(screen.getByText('Откатил коммит')).toBeTruthy();
    expect(screen.getByText('Проверьте стенд')).toBeTruthy();
    expect(screen.getByText('Стенд свободен, запускаю')).toBeTruthy();

    const rows = document.querySelectorAll('.feed-row');
    expect(Array.from(rows).map((el) => el.getAttribute('data-group-position'))).toEqual([
      'first', 'middle', 'middle', 'last', 'single',
    ]);
    expect(rows[0]?.getAttribute('data-self')).toBe('false');
    expect(rows[4]?.getAttribute('data-self')).toBe('true');
  });
});

describe('Persistent Search Workspace & Cmd+K', () => {
  it('ищет по тредам, помечает hit как visited и сохраняет состояние при переключении вкладок', async () => {
    const mock = renderApp();
    await screen.findByTestId('sticky-passport-title');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const workspace = await screen.findByTestId('search-workspace');
    fireEvent.change(within(workspace).getByLabelText('Поисковый запрос'), { target: { value: 'релиз' } });

    await waitFor(() => expect(within(workspace).getAllByTestId('search-group')).toHaveLength(2));
    expect(mock.calls.some((call) => call.path.startsWith('/search?q='))).toBe(true);

    const hitBtn = within(workspace).getByText('релиз завтра').closest('button')!;
    fireEvent.click(hitBtn);
    expect(hitBtn.className).toContain('is-visited');
    expect(within(hitBtn).getByTestId('visited-badge').textContent).toBe('Просмотрено');
    await waitFor(() => {
      expect(mock.calls.some((call) => call.path.includes('visited'))).toBe(true);
    });

    fireEvent.click(within(screen.getByTestId('side-panel')).getByRole('tab', { name: 'Настройки' }));
    fireEvent.click(within(screen.getByTestId('side-panel')).getByRole('tab', { name: 'Поиск' }));
    expect((screen.getByLabelText('Поисковый запрос') as HTMLInputElement).value).toBe('релиз');
    expect(screen.getAllByTestId('search-group')).toHaveLength(2);
  });
});

describe('Настройки: Channel alert/mute, Anti-Noise & LLM (has_token)', () => {
  it('управляет каналами, 4-уровневым Anti-Noise и LLM-конфигурацией без утечки токена', async () => {
    const mock = renderApp();
    await screen.findByTestId('sticky-passport-title');

    fireEvent.click(within(screen.getByTestId('side-panel')).getByRole('tab', { name: 'Настройки' }));
    const settings = await screen.findByTestId('settings-panel');

    fireEvent.click(within(settings).getByLabelText('Alert-канал'));
    await screen.findByTestId('sticky-alert-badge');
    fireEvent.click(within(settings).getByLabelText('Уведомления канала'));
    await screen.findByTestId('sticky-mute-badge');

    const noise = within(settings).getByTestId('anti-noise-settings');
    expect(within(noise).getByLabelText('Пользователь в канале')).toBeTruthy();
    expect(within(noise).getByLabelText('Пользователь глобально')).toBeTruthy();
    fireEvent.click(within(noise).getByLabelText('Канал'));
    await waitFor(() => {
      expect((within(noise).getByLabelText('Цель правила') as HTMLInputElement).value).toBe('sdk-dev');
    });
    fireEvent.click(within(noise).getByRole('button', { name: 'Создать правило' }));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.method === 'POST' && call.path === '/mute-rules')).toBe(true);
    });

    fireEvent.click(within(noise).getByRole('button', { name: 'Explain' }));
    await screen.findByTestId('decision-trace');
    fireEvent.click(within(noise).getByRole('button', { name: 'Replay (dry-run)' }));
    const replay = await screen.findByTestId('replay-result');
    expect(replay.textContent).toContain('dry-run');
    fireEvent.click(within(noise).getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.path === '/mute-rules/undo/audit-1')).toBe(true);
    });

    const llm = within(settings).getByTestId('llm-settings');
    const tokenInput = within(llm).getByLabelText('LLM Токен') as HTMLInputElement;
    expect(tokenInput.value).toBe('');
    expect(within(llm).getByTestId('llm-has-token').textContent).toMatch(/has_token:/);
    fireEvent.click(within(llm).getByRole('button', { name: 'GigaGateway (Сбер)' }));
    expect((within(llm).getByLabelText('LLM Base URL') as HTMLInputElement).value).toBe('https://gigagateway.eye.salute.ru/litellm/v1');
    expect((within(llm).getByLabelText('LLM Модель') as HTMLInputElement).value).toBe('web-access/deepseek/deepseek-v4.1-flash');
    fireEvent.click(within(llm).getByRole('button', { name: 'Local 1234' }));
    expect((within(llm).getByLabelText('LLM Base URL') as HTMLInputElement).value).toBe('http://127.0.0.1:1234/v1');
    fireEvent.click(within(llm).getByRole('button', { name: 'Проверить подключение' }));
    await screen.findByTestId('llm-test-result');
  });

  it('помечает тред «Ответил» и «Ответ не требуется» через TriageBar', async () => {
    const mock = renderApp();
    await screen.findByTestId('sticky-passport-title');

    fireEvent.click(screen.getByTestId('triage-answered-btn'));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/triage') && JSON.stringify(call.body).includes('answered'))).toBe(true);
    });
    const openMmBtn = screen.getByTestId('triage-open-mm-btn') as HTMLButtonElement;
    expect(openMmBtn).toBeTruthy();
    await waitFor(() => expect(openMmBtn.disabled).toBe(false));

    fireEvent.click(screen.getByTestId('triage-no-reply-btn'));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/triage') && JSON.stringify(call.body).includes('no_reply_needed'))).toBe(true);
    });

    // В треде где последнее сообщение моё — кнопок Ответил / Ответ не требуется быть не должно
    fireEvent.click(screen.getByRole('button', { name: /Анна Петрова/ }));
    await waitFor(() => expect(screen.getByTestId('triage-reply-reason').textContent).toContain('Вы уже ответили'));
    expect(screen.queryByTestId('triage-answered-btn')).toBeNull();
    expect(screen.queryByTestId('triage-no-reply-btn')).toBeNull();
  });
});

describe('Security-настройки electron/main.mjs', () => {
  const main = [
    readFileSync(`${process.cwd()}/electron/main.mjs`, 'utf8'),
    readFileSync(`${process.cwd()}/electron/windows.mjs`, 'utf8'),
    readFileSync(`${process.cwd()}/electron/toast.mjs`, 'utf8'),
    readFileSync(`${process.cwd()}/electron/ipc.mjs`, 'utf8'),
  ].join('\n');
  const security = readFileSync(`${process.cwd()}/electron/security.mjs`, 'utf8');
  const preload = readFileSync(`${process.cwd()}/electron/preload.cjs`, 'utf8');

  it('изолирует рендерер и блокирует навигацию наружу', () => {
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/nodeIntegration:\s*false/);
    expect(main).toContain("on('will-navigate'");
    expect(main).toContain('setWindowOpenHandler');
    expect(main).toMatch(/action:\s*'deny'/);
    expect(main).toContain('event.preventDefault()');
  });

  it('держит Core и LLM на loopback и пишет только в MM_CLIENT_DATA_DIR', () => {
    expect(main).toContain('assertLocalDataDir(resolveDataDir');
    expect(security).toContain('MM_CLIENT_DATA_DIR');
    expect(main).toContain('buildCoreEnv');
    expect(main).toContain('isLoopbackUrl');
    expect(main).toContain('../../packages/mostiq-core/src/index.js');
    expect(main).not.toMatch(/https:\/\/mm\.sberdevices\.ru/);
    const mainOnly = readFileSync(`${process.cwd()}/electron/main.mjs`, 'utf8');
    expect(mainOnly).not.toContain('shell.openExternal');
  });

  it('тосты тихие и не активируют окно', () => {
    expect(main).toMatch(/focusable:\s*false/);
    expect(main).toContain('showInactive()');
    expect(main).not.toContain('shell.beep');
    expect(main).not.toContain('new Audio');
  });

  it('preload отдаёт только узкий мост без сырого ipcRenderer', () => {
    expect(preload).toContain('contextBridge.exposeInMainWorld');
    expect(preload).not.toMatch(/exposeInMainWorld\(\s*'ipcRenderer'/);
    expect(preload).toContain("require('electron')");
  });
});
