import { createContext, useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import { testLlmSettings, updateLlmSettings } from '../../api/settings';
import type { LlmSettings } from '../../api/types';
import '../../styles/llm-modal.css';

export const LLM_PRESETS = [
  { label: 'GigaChat (Cloud.ru)', url: 'https://foundation-models.api.cloud.ru/v1', model: 'GigaChat/GigaChat-4-708B-A41', provider: 'cloudru' },
  { label: 'GigaGateway (Сбер)', url: 'https://gigagateway.eye.salute.ru/litellm/v1', model: '', provider: 'openai' },
  { label: 'Local 1234', url: 'http://127.0.0.1:1234/v1', model: '', provider: 'openai' },
];
export const LlmTokenContext = createContext<() => void>(() => {});
export function LlmTokenButton({ available, reason, inTopBar = false }: { available: boolean; reason?: string | null; inTopBar?: boolean }) {
  const open = useContext(LlmTokenContext);
  if (available || (reason !== 'LLM_TOKEN_MISSING' && reason !== 'LLM_AUTH_ERROR')) return null;
  // В верхней панели нет <button> (инвариант header.topbar button === 0) — ролевой span
  return inTopBar
    ? <span role="button" tabIndex={0} className="topbar-llm-token-btn" onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}>Задать токен LLM</span>
    : <button type="button" onClick={open}>Задать токен LLM</button>;
}
interface Props {
  onClose: () => void; onSaved: (settings: LlmSettings) => void | Promise<void>;
  initialUrl?: string; initialModel?: string;
}
export default function LlmTokenModal({ onClose, onSaved, initialUrl, initialModel }: Props) {
  const [url, setUrl] = useState(initialUrl || LLM_PRESETS[0].url);
  const [model, setModel] = useState(initialModel || LLM_PRESETS[0].model);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.querySelector<HTMLElement>('select')?.focus();
    return () => { alive.current = false; previous?.focus(); };
  }, []);
  const close = () => { setToken(''); onClose(); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy || !token.trim()) return;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname))) {
        setError('Для удалённых серверов используйте HTTPS; HTTP разрешён только для localhost / 127.0.0.1');
        return;
      }
    } catch { setError('Введите корректный URL сервера LLM'); return; }
    setBusy(true); setError(null);
    try {
      const preset = LLM_PRESETS.find((item) => item.url === url);
      const saved = await updateLlmSettings({ base_url: url, model, provider: preset?.provider ?? 'openai', token: token.trim(), enabled: true });
      setToken('');
      if (saved.keychain_supported === false || saved.token_source !== 'keychain') {
        if (alive.current) setError('Сохранение в macOS Keychain не подтверждено. Проверьте доступ к связке ключей.');
        return;
      }
      const result = await testLlmSettings();
      if (result.ok !== true) { if (alive.current) setError('Проверка подключения не пройдена. Проверьте URL, модель и токен.'); return; }
      await onSaved(saved);
      if (alive.current) onClose();
    } catch { if (alive.current) setError('Не удалось сохранить или проверить токен. Проверьте подключение и доступ к Keychain.'); }
    finally { if (alive.current) setBusy(false); }
  };
  return <div className="modal-overlay llm-token-overlay" onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key === 'Tab') {
      const fields = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select');
      if (!fields?.length) return;
      const first = fields[0], last = fields[fields.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }}>
    <div ref={dialog} className="modal llm-token-modal" role="dialog" aria-modal="true" aria-labelledby="llm-token-heading">
      <h2 id="llm-token-heading">Токен LLM</h2>
      <form onSubmit={(event) => void save(event)}>
        <label className="field">Пресет<select aria-label="Пресет LLM" value={LLM_PRESETS.some((p) => p.url === url) ? url : ''} onChange={(event) => {
          const preset = LLM_PRESETS.find((p) => p.url === event.target.value);
          if (preset) { setUrl(preset.url); setModel(preset.model); }
        }}><option value="" disabled>Другой URL</option>{LLM_PRESETS.map((p) => <option key={p.url} value={p.url}>{p.label}</option>)}</select></label>
        <label className="field">URL (ключ Keychain)<input required type="url" aria-label="URL (ключ Keychain)" value={url} onChange={(event) => setUrl(event.target.value)} /></label>
        <label className="field">Модель<input required aria-label="Модель LLM" value={model} onChange={(event) => setModel(event.target.value)} /></label>
        <label className="field">API-токен<input required type="password" autoComplete="off" aria-label="API-токен" value={token} onChange={(event) => setToken(event.target.value)} /></label>
        <p>Токен сохраняется в macOS Keychain (ключ = URL, значение = токен) и никогда не логируется</p>
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Сохранение и проверка…</p>}
        <div className="llm-token-actions"><button type="button" onClick={close}>Позже</button><button type="submit" disabled={busy || !token.trim()}>Сохранить в Keychain и проверить</button></div>
      </form>
    </div>
  </div>;
}
