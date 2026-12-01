import { api, getBridge } from '../api';
import { displayChannelLabel } from '../lib/displayLabel';

export interface ChannelSettings {
  channel_id: string;
  channel_name: string;
  notify_enabled: boolean;
  sound_enabled: boolean;
  is_alert: boolean;
}

export interface PolicySettings {
  silent_toasts: boolean;
  mention_override: boolean;
  mention_sound: boolean;
  alert_auto_detect: boolean;
}

export interface LlmConfig {
  base_url: string;
  model: string;
  has_token: boolean;
  token_source?: 'saved' | 'env' | 'gigagateway_key_file' | 'none';
  auto_enrich_enabled: boolean;
  auto_enrich_interval_min: number;
  search_assist_enabled: boolean;
}

type ApiFn = (...args: unknown[]) => Promise<unknown>;

const LLM_PRESETS = [
  { label: 'GigaGateway (Сбер)', url: 'https://gigagateway.eye.salute.ru/litellm/v1', defaultModel: 'web-access/deepseek/deepseek-v4.1-flash' },
  { label: 'Local 1234', url: 'http://127.0.0.1:1234/v1', defaultModel: 'local-model' },
];

const DEFAULT_GATEWAY_MODELS = [
  'web-access/deepseek/deepseek-v4.1-flash',
  'web-access/deepseek/DeepSeek-V4-Pro',
  'web-access/Qwen/Qwen3.6-35B-A3B',
  'web-access/Qwen/Qwen3-Coder-Next',
  'web-access/zai-org/GLM-5.1',
  'web-access/moonshotai/Kimi-K2.6',
];

export async function callApi(
  names: string[],
  method: string,
  path: string,
  body?: unknown,
  args: unknown[] = [],
): Promise<unknown> {
  const apiMap = api as unknown as Record<string, ApiFn | undefined>;
  for (const name of names) {
    const fn = apiMap[name];
    if (typeof fn === 'function') return fn(...args);
  }
  const bridge = getBridge() as unknown as {
    request?: (p: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
  };
  if (typeof bridge.request === 'function') return bridge.request(path, { method, body });
  return {};
}

export function ChannelSection({
  channel,
  onToggle,
  onDetectAlerts,
}: {
  channel: ChannelSettings;
  onToggle: (patch: Partial<ChannelSettings>) => void;
  onDetectAlerts: () => void;
}) {
  const channelLabel = channel.channel_name.trim() ? displayChannelLabel(channel.channel_name) : 'текущий';
  return (
    <section className="settings-section" data-testid="channel-settings" aria-labelledby="channel-settings-heading">
      <h3 id="channel-settings-heading" className="caption">Канал: {channelLabel}</h3>
      <label className="field-inline">
        <input type="checkbox" aria-label="Уведомления канала" checked={channel.notify_enabled} onChange={(e) => onToggle({ notify_enabled: e.target.checked })} />
        Уведомления канала (notify_enabled)
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="Звук канала" checked={channel.sound_enabled} onChange={(e) => onToggle({ sound_enabled: e.target.checked })} />
        Звук канала (sound_enabled)
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="Alert-канал" checked={channel.is_alert} onChange={(e) => onToggle({ is_alert: e.target.checked })} />
        Alert-канал (is_alert)
      </label>
      <button type="button" onClick={onDetectAlerts}>Определить alert-каналы (alert*/inc*)</button>
    </section>
  );
}

export function PolicySection({
  policy,
  onChange,
}: {
  policy: PolicySettings;
  onChange: (patch: Partial<PolicySettings>) => void;
}) {
  return (
    <section className="settings-section" data-testid="policy-settings" aria-labelledby="policy-settings-heading">
      <h3 id="policy-settings-heading" className="caption">Глобальная политика уведомлений</h3>
      <label className="field-inline">
        <input type="checkbox" aria-label="Тихие тосты по умолчанию" checked={policy.silent_toasts} onChange={(e) => onChange({ silent_toasts: e.target.checked })} />
        Тихие тосты по умолчанию
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="@me пробивает mute" checked={policy.mention_override} onChange={(e) => onChange({ mention_override: e.target.checked })} />
        @me упоминания пробивают mute
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="Звук при @me" checked={policy.mention_sound} onChange={(e) => onChange({ mention_sound: e.target.checked })} />
        Звук при @me упоминании
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="Автоопределение alert-маски" checked={policy.alert_auto_detect} onChange={(e) => onChange({ alert_auto_detect: e.target.checked })} />
        Автоопределение alert*/inc*
      </label>
    </section>
  );
}

export function LlmSection({
  llm,
  tokenDraft,
  availableModels = [],
  testResult,
  onChange,
  onTokenChange,
  onSave,
  onTest,
}: {
  llm: LlmConfig;
  tokenDraft: string;
  availableModels?: string[];
  testResult: string | null;
  onChange: (patch: Partial<LlmConfig>) => void;
  onTokenChange: (value: string) => void;
  onSave: () => void;
  onTest: () => void;
}) {
  const modelOptions = Array.from(new Set([...availableModels, ...DEFAULT_GATEWAY_MODELS]));
  const tokenHint = llm.token_source === 'gigagateway_key_file'
    ? 'has_token: задан (gigagateway.key)'
    : llm.token_source === 'env'
      ? 'has_token: задан (env)'
      : (llm.has_token ? 'has_token: задан' : 'has_token: не задан');
  return (
    <section className="settings-section" data-testid="llm-settings" aria-labelledby="llm-settings-heading">
      <h3 id="llm-settings-heading" className="caption">LLM (GigaGateway / OpenAI-compatible)</h3>
      <div className="preset-row">
        {LLM_PRESETS.map((preset) => (
          <button
            key={preset.url}
            type="button"
            onClick={() => onChange({
              base_url: preset.url,
              ...(preset.url.includes('gigagateway.eye.salute.ru') && (!llm.model || !llm.model.startsWith('web-access/'))
                ? { model: preset.defaultModel }
                : {}),
            })}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <label className="field">
        Base URL
        <input aria-label="LLM Base URL" value={llm.base_url} onChange={(e) => onChange({ base_url: e.target.value })} />
      </label>
      <label className="field">
        Модель
        <input aria-label="LLM Модель" list="mostiq-llm-models" value={llm.model} onChange={(e) => onChange({ model: e.target.value })} />
        <datalist id="mostiq-llm-models">
          {modelOptions.map((m) => <option key={m} value={m} />)}
        </datalist>
      </label>
      <label className="field">
        API Token (write-only)
        <input type="password" aria-label="LLM Токен" placeholder={llm.has_token ? 'Токен подключён (введите для замены)' : 'Введите API-токен GigaGateway'} value={tokenDraft} onChange={(e) => onTokenChange(e.target.value)} />
      </label>
      <p className="muted-text" data-testid="llm-has-token">{tokenHint}</p>
      <label className="field-inline">
        <input type="checkbox" aria-label="Автообогащение паспорта" checked={llm.auto_enrich_enabled} onChange={(e) => onChange({ auto_enrich_enabled: e.target.checked })} />
        Автообогащение паспортов
      </label>
      <label className="field">
        Интервал автообогащения (мин)
        <input type="number" min={1} aria-label="Интервал автообогащения" value={llm.auto_enrich_interval_min} onChange={(e) => onChange({ auto_enrich_interval_min: Number(e.target.value) || 1 })} />
      </label>
      <label className="field-inline">
        <input type="checkbox" aria-label="LLM-ассистент поиска в настройках" checked={llm.search_assist_enabled} onChange={(e) => onChange({ search_assist_enabled: e.target.checked })} />
        Search Assist (llm=1)
      </label>
      <div className="noise-actions">
        <button type="button" onClick={onSave}>Сохранить LLM</button>
        <button type="button" onClick={onTest}>Проверить подключение</button>
      </div>
      {testResult && <p data-testid="llm-test-result">{testResult}</p>}
    </section>
  );
}

export interface MmSessionState {
  mm_url: string;
  has_session: boolean;
  status: string;
  user?: { username?: string } | null;
  last_sync_at?: number;
}

export function MmConnectionSection({
  session,
  syncMsg,
  onUrlChange,
  onLogin,
  onSync,
  onLogout,
}: {
  session: MmSessionState;
  syncMsg: string | null;
  onUrlChange: (url: string) => void;
  onLogin: () => void;
  onSync: () => void;
  onLogout: () => void;
}) {
  return (
    <section className="settings-section" data-testid="mm-connection-settings" aria-labelledby="mm-connection-heading">
      <h3 id="mm-connection-heading" className="caption">Mattermost (Read-Only + OTP)</h3>
      <label className="field">
        Ссылка на Mattermost
        <input aria-label="Ссылка на Mattermost" value={session.mm_url} onChange={(e) => onUrlChange(e.target.value)} />
      </label>
      <p className="muted-text" data-testid="mm-session-status">
        {session.has_session ? `Подключено: @${session.user?.username || 'user'}` : 'Сессия не подключена'}
      </p>
      <div className="noise-actions">
        <button type="button" data-testid="mm-login-otp-btn" onClick={onLogin}>Войти по ссылке (OTP)</button>
        <button type="button" data-testid="mm-sync-btn" disabled={!session.has_session} onClick={onSync}>Синхронизировать (RO)</button>
        {session.has_session && <button type="button" onClick={onLogout}>Выйти</button>}
      </div>
      {syncMsg && <p data-testid="mm-sync-result">{syncMsg}</p>}
    </section>
  );
}
