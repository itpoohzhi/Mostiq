import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LlmTokenModal, { LlmTokenContext } from '../components/settings/LlmTokenModal';
import { testLlmSettings, updateLlmSettings } from '../api/settings';
import TopBar from '../components/TopBar';
import LlmEffortSelect from '../components/settings/LlmEffortSelect';
import App from '../App';
import { installMockBridge } from './mm-bridge-mock';

vi.mock('../api/settings', async (original) => ({
  ...await original<typeof import('../api/settings')>(), updateLlmSettings: vi.fn(), testLlmSettings: vi.fn(),
}));
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); sessionStorage.clear(); });
describe('UX-v11: окно токена LLM', () => {
  it('Cloud.ru по умолчанию, секрет только в password; PATCH до test без повторной передачи токена', async () => {
    vi.mocked(updateLlmSettings).mockResolvedValue({ has_token: true, token_source: 'keychain', keychain_supported: true });
    vi.mocked(testLlmSettings).mockResolvedValue({ ok: true });
    const saved = vi.fn(), close = vi.fn();
    const storageWrite = vi.spyOn(Storage.prototype, 'setItem');
    render(<LlmTokenModal onClose={close} onSaved={saved} />);
    expect((screen.getByLabelText('URL (ключ Keychain)') as HTMLInputElement).value).toBe('https://foundation-models.api.cloud.ru/v1');
    expect((screen.getByLabelText('Модель LLM') as HTMLInputElement).value).toBe('GigaChat/GigaChat-4-708B-A41');
    const input = screen.getByLabelText('API-токен');
    expect(input.getAttribute('type')).toBe('password'); expect(input.getAttribute('autocomplete')).toBe('off');
    fireEvent.change(input, { target: { value: 'test-only-token' } });
    fireEvent.click(screen.getByText('Сохранить в Keychain и проверить'));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(updateLlmSettings).toHaveBeenCalledWith(expect.objectContaining({ provider: 'cloudru', token: 'test-only-token' }));
    expect(vi.mocked(updateLlmSettings).mock.calls[0][0]).not.toHaveProperty('reasoning_effort');
    expect(testLlmSettings).toHaveBeenCalledWith();
    expect(vi.mocked(updateLlmSettings).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(testLlmSettings).mock.invocationCallOrder[0]);
    expect(close).toHaveBeenCalledOnce(); expect((input as HTMLInputElement).value).toBe('');
    expect(storageWrite).not.toHaveBeenCalled();
  });
  it.each(['http://remote.example/v1', 'ftp://remote.example/v1'])('блокирует небезопасный URL %s до PATCH и проверки', async (url) => {
    render(<LlmTokenModal initialUrl={url} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('API-токен'), { target: { value: 'test-only-token' } });
    fireEvent.click(screen.getByText('Сохранить в Keychain и проверить'));
    expect(screen.getByRole('alert').textContent).toContain('Для удалённых серверов используйте HTTPS');
    expect(updateLlmSettings).not.toHaveBeenCalled(); expect(testLlmSettings).not.toHaveBeenCalled();
  });
  it.each(['localhost', '127.0.0.1', '[::1]'])('разрешает HTTP для %s', async (host) => {
    vi.mocked(updateLlmSettings).mockResolvedValue({ has_token: true, token_source: 'keychain', keychain_supported: true });
    vi.mocked(testLlmSettings).mockResolvedValue({ ok: true });
    render(<LlmTokenModal initialUrl={`http://${host}:1234/v1`} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('API-токен'), { target: { value: 'test-only-token' } });
    fireEvent.click(screen.getByText('Сохранить в Keychain и проверить'));
    await waitFor(() => expect(testLlmSettings).toHaveBeenCalledOnce());
  });
  it('не закрывает окно при ошибке проверки и не отражает секрет из ошибки API', async () => {
    vi.mocked(updateLlmSettings).mockRejectedValue(new Error('test-only-token'));
    const close = vi.fn(); render(<LlmTokenModal onClose={close} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('API-токен'), { target: { value: 'test-only-token' } });
    fireEvent.click(screen.getByText('Сохранить в Keychain и проверить'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).not.toContain('test-only-token');
    expect(close).not.toHaveBeenCalled(); expect(testLlmSettings).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); expect(close).toHaveBeenCalledOnce();
  });
  it('кнопка в TopBar доступна для missing/auth; скрыта при доступном LLM', () => {
    const open = vi.fn();
    const view = render(<LlmTokenContext.Provider value={open}><TopBar status={null} meName="" llmAvailable={false} llmStatusReason="LLM_AUTH_ERROR" /></LlmTokenContext.Provider>);
    fireEvent.click(screen.getByText('Задать токен LLM')); expect(open).toHaveBeenCalledOnce();
    view.rerender(<TopBar status={null} meName="" llmAvailable llmStatusReason={null} />);
    expect(screen.queryByText('Задать токен LLM')).toBeNull();
  });
  it('App мягко открывает окно один раз; Позже запрещает повторный автопоказ в сессии', async () => {
    const mock = installMockBridge();
    mock.state.llmAvailable = false; mock.state.llmStatusReason = 'LLM_TOKEN_MISSING';
    const view = render(<App />);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Токен LLM' })).toBeTruthy());
    fireEvent.click(screen.getByText('Позже'));
    expect(sessionStorage.getItem('mostiq_llm_modal_dismissed')).toBe('1');
    view.unmount(); render(<App />);
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'Токен LLM' })).toBeNull();
    fireEvent.click(screen.getAllByText('Задать токен LLM')[0]);
    expect(screen.getByRole('dialog', { name: 'Токен LLM' })).toBeTruthy();
  });
  it('предлагает off/low/medium/high/auto и нормализует legacy minimal в low', () => {
    render(<LlmEffortSelect reasoningEffort="minimal" searchReasoningEffort={null} onChangeReasoning={vi.fn()} onChangeSearchReasoning={vi.fn()} />);
    const select = screen.getByTestId('llm-reasoning-select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['off', 'low', 'medium', 'high', 'auto']);
    expect(select.value).toBe('low');
  });
});
