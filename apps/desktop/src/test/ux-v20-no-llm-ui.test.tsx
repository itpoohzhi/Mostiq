// @vitest-environment jsdom
// UX-v20 REQ-05: полная работа без LLM — доступность, настройки (toggle), композер чата, подписи причин.
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MmBridge, RequestOptions } from '../api';
import IceChatComposer from '../components/chat/IceChatComposer';
import SettingsPanel from '../components/SettingsPanel';
import LlmSettingsFields from '../components/settings/LlmSettingsFields';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import { formatLlmReason } from '../lib/statusLabels';

type Handler = (path: string, init?: RequestOptions) => unknown;

function installBridge(handler: Handler) {
  const calls: Array<{ path: string; method: string }> = [];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      calls.push({ path, method: init?.method ?? 'GET' });
      return handler(path, init) as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}
const modelCalls = (calls: Array<{ path: string }>) => calls.filter((c) => c.path.startsWith('/settings/llm/models'));
const DISABLED = { settings: { enabled: false, base_url: 'https://gigagateway.eye.salute.ru/litellm/v1', model: 'm', has_token: false }, has_token: false, llm_available: false, llm_status_reason: 'LLM_DISABLED' };

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { cleanup(); delete window.mmApi; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('formatLlmReason: ясные русские подписи', () => {
  it.each([
    ['LLM_UNREACHABLE', 'Не удалось подключиться к LLM'],
    ['LLM_DISABLED', 'LLM отключён в настройках'],
    ['LLM_TOKEN_MISSING', 'Не задан токен LLM'],
    ['LLM_AUTH_ERROR', 'Токен LLM отклонён — обновите токен'],
    ['LLM_TIMEOUT', 'LLM не ответил вовремя — повторите запрос'],
  ])('%s → %s (сырой код наружу не уходит)', (code, text) => {
    expect(formatLlmReason(code)).toBe(text);
    expect(formatLlmReason(code)).not.toContain('LLM_');
  });
});

describe('useLlmAvailability: сбой первого опроса', () => {
  it('ядро не ответило при старте → llmAvailable=false, причина LLM_UNREACHABLE', async () => {
    installBridge(() => { throw new Error('ECONNREFUSED'); });
    const { result } = renderHook(() => useLlmAvailability({ coreReady: true }));
    await waitFor(() => expect(result.current.llmAvailable).toBe(false));
    expect(result.current.llmStatusReason).toBe('LLM_UNREACHABLE');
    expect(result.current.loading).toBe(false);
  });

  it('последующий сбой опроса сохраняет последнее подтверждённое состояние', async () => {
    let fail = false;
    installBridge(() => { if (fail) throw new Error('boom'); return { settings: {}, llm_available: false, llm_status_reason: 'LLM_TOKEN_MISSING' }; });
    const { result } = renderHook(() => useLlmAvailability({ coreReady: true }));
    await waitFor(() => expect(result.current.llmStatusReason).toBe('LLM_TOKEN_MISSING'));
    fail = true;
    await result.current.refresh(false);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.llmAvailable).toBe(false);
    expect(result.current.llmStatusReason).toBe('LLM_TOKEN_MISSING'); // не затёрто LLM_UNREACHABLE
  });
});

describe('LlmSettingsFields: toggle «Включить LLM» и честный статус', () => {
  const llm = { enabled: false, base_url: 'https://gigagateway.eye.salute.ru/litellm/v1', model: 'm', has_token: false, auto_enrich_enabled: false, auto_enrich_interval_min: 15, search_assist_enabled: false };
  const props = { tokenDraft: '', testResult: null, onChange: vi.fn(), onTokenChange: vi.fn(), onSave: vi.fn(), onTest: vi.fn() };

  it('выключен: /models не запрашивается, статус «LLM отключён в настройках»; toggle сообщает enabled', async () => {
    const calls = installBridge(() => ({ models: [] }));
    const onChange = vi.fn();
    render(<LlmSettingsFields {...props} onChange={onChange} llm={llm} />);
    const toggle = screen.getByTestId('llm-enabled-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await waitFor(() => expect(screen.getByTestId('llm-availability-status').textContent).toBe('LLM отключён в настройках'));
    expect(modelCalls(calls)).toHaveLength(0);
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ enabled: true });
  });

  it('включён, но ядро недоступно: статус не залипает на «Проверка доступности LLM…»', async () => {
    installBridge(() => { throw new Error('fetch failed'); });
    render(<LlmSettingsFields {...props} llm={{ ...llm, enabled: true }} />);
    await waitFor(() => expect(screen.getByTestId('llm-availability-status').textContent).toBe('Не удалось подключиться к LLM'));
    expect(screen.getByTestId('llm-availability-status').textContent).not.toContain('Проверка');
  });
});

describe('SettingsPanel: дефолты Core и выключенный LLM', () => {
  it('LLM_DISABLED: toggle снят, после загрузки настроек /settings/llm/models больше не вызывается, data-llm-available=false', async () => {
    const calls = installBridge((path) => (path === '/settings/llm' ? DISABLED : {}));
    render(<SettingsPanel threadId={null} channelId="c1" channelName="dev" />);
    await waitFor(() => expect((screen.getByTestId('llm-enabled-toggle') as HTMLInputElement).checked).toBe(false));
    await waitFor(() => expect(screen.getByTestId('llm-availability-status').textContent).toBe('LLM отключён в настройках'));
    expect(screen.getByTestId('settings-panel').getAttribute('data-llm-available')).toBe('false');
    const settled = modelCalls(calls).length; // не более одного локального запроса до прихода настроек
    expect(settled).toBeLessThanOrEqual(2);
    await new Promise((resolveTimer) => { setTimeout(resolveTimer, 30); });
    expect(modelCalls(calls)).toHaveLength(settled);
  });

  it('свежая установка: GigaGateway, «LLM-ассистент в поиске» выключен, LLM включён', async () => {
    installBridge((path) => (path === '/settings/llm/models' ? { models: [], llm_available: false } : {}));
    render(<SettingsPanel threadId={null} channelId="c1" channelName="dev" />);
    expect((screen.getByLabelText('LLM Base URL') as HTMLInputElement).value).toContain('gigagateway');
    expect((screen.getByLabelText('LLM-ассистент поиска в настройках') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId('llm-enabled-toggle') as HTMLInputElement).checked).toBe(true);
  });

  it('сбой /models переводит панель в «недоступен», а не оставляет оптимистичное true', async () => {
    installBridge((path) => { if (path === '/settings/llm/models') throw new Error('fetch failed'); return {}; });
    render(<SettingsPanel threadId={null} channelId="c1" channelName="dev" />);
    await waitFor(() => expect(screen.getByTestId('settings-panel').getAttribute('data-llm-available')).toBe('false'));
  });
});

describe('IceChatComposer: без LLM нет запроса каталога моделей', () => {
  const composer = (llmAvailable: boolean) => (
    <IceChatComposer draft="" onDraftChange={() => {}} onSubmit={() => {}} onClear={() => {}} onCompact={() => {}} llmAvailable={llmAvailable} llmBlocked={!llmAvailable} busy={false} thinking={false} />
  );

  it('llmAvailable=false: fetchLlmModels не вызывается, селектор модели disabled; сохранённая модель показана', async () => {
    const calls = installBridge((path) => (path === '/settings/llm' ? { settings: { model: 'web/saved-model' }, llm_available: false } : {}));
    render(composer(false));
    await waitFor(() => expect(screen.getByTestId('chat-model-selector').textContent).toContain('saved-model'));
    expect(modelCalls(calls)).toHaveLength(0);
    expect((screen.getByTestId('chat-model-selector') as HTMLButtonElement).disabled).toBe(true);
  });

  it('llmAvailable=true: каталог запрашивается', async () => {
    const calls = installBridge((path) => (path === '/settings/llm/models' ? { models: [{ id: 'web/saved-model' }], llm_available: true } : { model: 'web/saved-model' }));
    render(composer(true));
    await waitFor(() => expect(modelCalls(calls)).toHaveLength(1));
  });
});
