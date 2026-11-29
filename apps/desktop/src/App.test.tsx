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

describe('Триаж: 5 вкладок', () => {
  it('показывает все вкладки и переключает inbox', async () => {
    const mock = renderApp();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Нужен ответ', '@Упоминания', 'Активные', 'Закреплённые', 'Замьюченные',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('tab', { name: 'Замьюченные' }));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.path === '/inbox?tab=muted')).toBe(true);
    });
    expect(screen.getByRole('tab', { name: 'Замьюченные' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Sticky Thread Passport', () => {
  it('редактирует заголовок, ставит замок и обогащает через AI Enrich', async () => {
    const mock = renderApp();
    const passport = await screen.findByTestId('thread-passport');
    expect(passport.dataset.sticky).toBe('true');
    expect(passport.className).toContain('passport-sticky');

    const title = (await screen.findByLabelText('Заголовок треда')) as HTMLInputElement;
    await waitFor(() => expect(title.value).toBe('Релиз SDK 2.0'));
    expect(screen.getByTestId('passport-place').textContent).toBe('sdk-dev');

    fireEvent.change(title, { target: { value: 'Мой релиз SDK' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      const patch = mock.calls.find((call) => call.method === 'PATCH' && call.path === '/threads/t1/passport');
      expect(patch?.body).toMatchObject({ title: 'Мой релиз SDK', title_locked: 1, title_source: 'manual' });
    });
    const lock = screen.getByRole('button', { name: 'Замок заголовка' });
    await waitFor(() => expect(lock.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId('title-lock-hint')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'AI Enrich' }));
    await screen.findByText('LLM: релиз сдвинут на пятницу');
    expect(mock.calls.some((call) => call.method === 'POST' && call.path === '/threads/t1/passport/enrich')).toBe(true);
    expect((screen.getByLabelText('Заголовок треда') as HTMLInputElement).value).toBe('Мой релиз SDK');
  });

  it('для DM показывает resolved_display_name', async () => {
    renderApp();
    await screen.findByTestId('thread-passport');
    fireEvent.click(screen.getByRole('button', { name: /Анна Петрова/ }));
    await waitFor(() => expect(screen.getByTestId('passport-place').textContent).toBeTruthy());
  });
});

describe('Burst Coalescing', () => {
  it('сворачивает серию сообщений и раскрывает в один клик', async () => {
    renderApp();
    const toggle = await screen.findByTestId('burst-toggle');
    expect(toggle.textContent).toContain('4 сообщения от Иван');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Сборка упала')).toBeNull();
    expect(screen.getByText('Стенд свободен, запускаю')).toBeTruthy();

    fireEvent.click(toggle);
    await screen.findByText('Сборка упала');
    expect(screen.getByText('Проверьте стенд')).toBeTruthy();
    expect(screen.getByTestId('burst-toggle').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Cmd+K поиск', () => {
  it('открывается хоткеем, группирует результаты по тредам и открывает тред', async () => {
    const mock = renderApp();
    await screen.findByTestId('thread-passport');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Поиск по тредам' });
    fireEvent.change(within(dialog).getByLabelText('Поисковый запрос'), { target: { value: 'релиз' } });

    await waitFor(() => expect(screen.getAllByTestId('search-group')).toHaveLength(2));
    expect(mock.calls.some((call) => call.path.startsWith('/search?q='))).toBe(true);
    expect(screen.getByText('релиз блокирован стендом')).toBeTruthy();

    fireEvent.click(screen.getByText('релиз завтра'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Поиск по тредам' })).toBeNull());
  });
});

describe('Anti-Noise & Replay', () => {
  it('создаёт правило, показывает DecisionTrace, dry-run Replay и Undo', async () => {
    const mock = renderApp();
    await screen.findByTestId('thread-passport');
    fireEvent.click(screen.getByRole('button', { name: 'Anti-Noise' }));
    const dialog = await screen.findByRole('dialog', { name: 'Anti-Noise & Replay' });

    fireEvent.click(within(dialog).getByLabelText('Канал'));
    await waitFor(() => {
      expect((within(dialog).getByLabelText('Цель правила') as HTMLInputElement).value).toBe('sdk-dev');
    });
    expect(within(dialog).getByLabelText('unmute_override')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Создать правило' }));

    await waitFor(() => {
      const post = mock.calls.find((call) => call.method === 'POST' && call.path === '/mute-rules');
      expect(post?.body).toMatchObject({ scope: 'channel', target: 'sdk-dev', unmute_override: true });
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Explain' }));
    const trace = await screen.findByTestId('decision-trace');
    expect(trace.textContent).toContain('scope:channel');
    expect(trace.textContent).toContain('unmute_override');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Replay (dry-run)' }));
    const replay = await screen.findByTestId('replay-result');
    expect(replay.textContent).toContain('dry-run');
    expect(replay.textContent).toContain('затронуто 7');
    const replayCall = mock.calls.find((call) => call.path === '/mute-rules/replay');
    expect(replayCall?.body).toMatchObject({ dry_run: true });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(mock.calls.some((call) => call.path === '/mute-rules/undo/audit-1')).toBe(true);
    });
  });
});

describe('Security-настройки electron/main.mjs', () => {
  const main = readFileSync(`${process.cwd()}/electron/main.mjs`, 'utf8');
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
    expect(main).not.toContain('shell.openExternal');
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
