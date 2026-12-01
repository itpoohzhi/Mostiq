import { useEffect, useState, type ReactNode } from 'react';
import { api, getBridge, type ExplainResult, type MuteRule, type ReasoningMode, type ReplayResult } from '../api';
import { displayChannelLabel } from '../lib/displayLabel';
import LlmEffortSelect from './settings/LlmEffortSelect';

export interface ChannelSettings { channel_id: string; channel_name: string; notify_enabled: boolean; sound_enabled: boolean; is_alert: boolean; }
export interface PolicySettings { silent_toasts: boolean; mention_override: boolean; mention_sound: boolean; alert_auto_detect: boolean; }
export interface LlmConfig { base_url: string; model: string; has_token: boolean; token_source?: 'saved' | 'env' | 'gigagateway_key_file' | 'none'; auto_enrich_enabled: boolean; auto_enrich_interval_min: number; search_assist_enabled: boolean; reasoning_effort?: ReasoningMode; search_reasoning_effort?: ReasoningMode | null; }
export interface MmSessionState { mm_url: string; has_session: boolean; status: string; user?: { username?: string } | null; last_sync_at?: number; }

type ApiFn = (...args: unknown[]) => Promise<unknown>;
type NoiseScope = 'thread' | 'user_in_channel' | 'user_global' | 'channel';
const LLM_PRESETS = [
  { label: 'GigaGateway (Сбер)', url: 'https://gigagateway.eye.salute.ru/litellm/v1', defaultModel: 'web-access/deepseek/deepseek-v4.1-flash' },
  { label: 'Local 1234', url: 'http://127.0.0.1:1234/v1', defaultModel: 'local-model' },
];
const DEFAULT_GATEWAY_MODELS = ['web-access/deepseek/deepseek-v4.1-flash', 'web-access/deepseek/DeepSeek-V4-Pro', 'web-access/Qwen/Qwen3.6-35B-A3B', 'web-access/Qwen/Qwen3-Coder-Next', 'web-access/zai-org/GLM-5.1', 'web-access/moonshotai/Kimi-K2.6'];
const SCOPES: { key: NoiseScope; label: string }[] = [
  { key: 'thread', label: 'Тред' }, { key: 'user_in_channel', label: 'Пользователь в канале' },
  { key: 'user_global', label: 'Пользователь глобально' }, { key: 'channel', label: 'Канал' },
];
const CHANNEL_FIELDS: [keyof Pick<ChannelSettings, 'notify_enabled' | 'sound_enabled' | 'is_alert'>, string, string][] = [
  ['notify_enabled', 'Уведомления канала', 'Уведомления канала (notify_enabled)'],
  ['sound_enabled', 'Звук канала', 'Звук канала (sound_enabled)'],
  ['is_alert', 'Alert-канал', 'Alert-канал (is_alert)'],
];
const POLICY_FIELDS: [keyof PolicySettings, string, string][] = [
  ['silent_toasts', 'Тихие тосты по умолчанию', 'Тихие тосты по умолчанию'],
  ['mention_override', '@me пробивает mute', '@me упоминания пробивают mute'],
  ['mention_sound', 'Звук при @me', 'Звук при @me упоминании'],
  ['alert_auto_detect', 'Автоопределение alert-маски', 'Автоопределение alert*/inc*'],
];

export async function callApi(names: string[], method: string, path: string, body?: unknown, args: unknown[] = []): Promise<unknown> {
  const apiMap = api as unknown as Record<string, ApiFn | undefined>;
  for (const name of names) { const fn = apiMap[name]; if (typeof fn === 'function') return fn(...args); }
  const bridge = getBridge() as unknown as { request?: (p: string, init?: { method?: string; body?: unknown }) => Promise<unknown> };
  return typeof bridge.request === 'function' ? bridge.request(path, { method, body }) : {};
}

export function CheckField({ label, ariaLabel, checked, onChange }: { label: string; ariaLabel: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="field-inline"><input type="checkbox" aria-label={ariaLabel} checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

export function TextField({ label, ariaLabel, value, onChange, type, min, list, placeholder, children }: { label: string; ariaLabel: string; value: string | number; onChange: (value: string) => void; type?: string; min?: number; list?: string; placeholder?: string; children?: ReactNode }) {
  return <label className="field">{label}<input type={type} min={min} list={list} placeholder={placeholder} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />{children}</label>;
}

export function ChannelSection({ channel, onToggle, onDetectAlerts }: { channel: ChannelSettings; onToggle: (p: Partial<ChannelSettings>) => void; onDetectAlerts: () => void }) {
  const label = channel.channel_name.trim() ? displayChannelLabel(channel.channel_name) : 'текущий';
  return (
    <section className="settings-section" data-testid="channel-settings" aria-labelledby="channel-settings-heading">
      <h3 id="channel-settings-heading" className="caption">Канал: {label}</h3>
      {CHANNEL_FIELDS.map(([key, aria, text]) => <CheckField key={key} label={text} ariaLabel={aria} checked={channel[key]} onChange={(v) => onToggle({ [key]: v })} />)}
      <button type="button" onClick={onDetectAlerts}>Определить alert-каналы (alert*/inc*)</button>
    </section>
  );
}

export function PolicySection({ policy, onChange }: { policy: PolicySettings; onChange: (p: Partial<PolicySettings>) => void }) {
  return (
    <section className="settings-section" data-testid="policy-settings" aria-labelledby="policy-settings-heading">
      <h3 id="policy-settings-heading" className="caption">Глобальная политика уведомлений</h3>
      {POLICY_FIELDS.map(([key, aria, text]) => <CheckField key={key} label={text} ariaLabel={aria} checked={policy[key]} onChange={(v) => onChange({ [key]: v })} />)}
    </section>
  );
}

export function LlmSection({ llm, tokenDraft, availableModels = [], testResult, onChange, onTokenChange, onSave, onTest }: { llm: LlmConfig; tokenDraft: string; availableModels?: string[]; testResult: string | null; onChange: (p: Partial<LlmConfig>) => void; onTokenChange: (v: string) => void; onSave: () => void; onTest: () => void }) {
  const modelOptions = Array.from(new Set([...availableModels, ...DEFAULT_GATEWAY_MODELS]));
  const tokenHint = llm.token_source === 'gigagateway_key_file' ? 'has_token: задан (gigagateway.key)' : llm.token_source === 'env' ? 'has_token: задан (env)' : (llm.has_token ? 'has_token: задан' : 'has_token: не задан');
  return (
    <section className="settings-section" data-testid="llm-settings" aria-labelledby="llm-settings-heading">
      <h3 id="llm-settings-heading" className="caption">LLM (GigaGateway / OpenAI-compatible)</h3>
      <div className="preset-row">
        {LLM_PRESETS.map((p) => <button key={p.url} type="button" onClick={() => onChange({ base_url: p.url, ...(p.url.includes('gigagateway.eye.salute.ru') && (!llm.model || !llm.model.startsWith('web-access/')) ? { model: p.defaultModel } : {}) })}>{p.label}</button>)}
      </div>
      <TextField label="Base URL" ariaLabel="LLM Base URL" value={llm.base_url} onChange={(v) => onChange({ base_url: v })} />
      <TextField label="Модель" ariaLabel="LLM Модель" list="mostiq-llm-models" value={llm.model} onChange={(v) => onChange({ model: v })}><datalist id="mostiq-llm-models">{modelOptions.map((m) => <option key={m} value={m} />)}</datalist></TextField>
      <TextField label="API Token (write-only)" type="password" ariaLabel="LLM Токен" placeholder={llm.has_token ? 'Токен подключён (введите для замены)' : 'Введите API-токен GigaGateway'} value={tokenDraft} onChange={onTokenChange} />
      <p className="muted-text" data-testid="llm-has-token">{tokenHint}</p>
      <LlmEffortSelect reasoningEffort={llm.reasoning_effort ?? 'minimal'} searchReasoningEffort={llm.search_reasoning_effort ?? null} onChangeReasoning={(reasoning_effort) => onChange({ reasoning_effort })} onChangeSearchReasoning={(search_reasoning_effort) => onChange({ search_reasoning_effort })} />
      <CheckField label="Автообогащение паспортов" ariaLabel="Автообогащение паспорта" checked={llm.auto_enrich_enabled} onChange={(v) => onChange({ auto_enrich_enabled: v })} />
      <TextField label="Интервал автообогащения (мин)" type="number" min={1} ariaLabel="Интервал автообогащения" value={llm.auto_enrich_interval_min} onChange={(v) => onChange({ auto_enrich_interval_min: Number(v) || 1 })} />
      <CheckField label="LLM-ассистент в поиске" ariaLabel="LLM-ассистент поиска в настройках" checked={llm.search_assist_enabled} onChange={(v) => onChange({ search_assist_enabled: v })} />
      <div className="noise-actions"><button type="button" onClick={onSave}>Сохранить LLM</button><button type="button" onClick={onTest}>Проверить подключение</button></div>
      {testResult && <p data-testid="llm-test-result">{testResult}</p>}
    </section>
  );
}

export function MmConnectionSection({ session, syncMsg, onUrlChange, onLogin, onSync, onLogout }: { session: MmSessionState; syncMsg: string | null; onUrlChange: (url: string) => void; onLogin: () => void; onSync: () => void; onLogout: () => void }) {
  return (
    <section className="settings-section" data-testid="mm-connection-settings" aria-labelledby="mm-connection-heading">
      <h3 id="mm-connection-heading" className="caption">Mattermost (Read-Only + OTP)</h3>
      <TextField label="Ссылка на Mattermost" ariaLabel="Ссылка на Mattermost" value={session.mm_url} onChange={onUrlChange} />
      <p className="muted-text" data-testid="mm-session-status">{session.has_session ? `Подключено: @${session.user?.username || 'user'}` : 'Сессия не подключена'}</p>
      <div className="noise-actions">
        <button type="button" data-testid="mm-login-otp-btn" onClick={onLogin}>Войти по ссылке (OTP)</button>
        <button type="button" data-testid="mm-sync-btn" disabled={!session.has_session} onClick={onSync}>Синхронизировать (RO)</button>
        {session.has_session && <button type="button" onClick={onLogout}>Выйти</button>}
      </div>
      {syncMsg && <p data-testid="mm-sync-result">{syncMsg}</p>}
    </section>
  );
}

export function AntiNoiseSection({ threadId, channelName, run }: { threadId: string | null; channelName: string; run: (fn: () => Promise<void>) => Promise<void> }) {
  const [scope, setScope] = useState<NoiseScope>('thread');
  const [target, setTarget] = useState('');
  const [override, setOverride] = useState(true);
  const [rules, setRules] = useState<MuteRule[]>([]);
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [replay, setReplay] = useState<ReplayResult | null>(null);
  const [auditId, setAuditId] = useState<string | null>(null);

  useEffect(() => { let alive = true; api.muteRules().then((r) => { if (alive) setRules(r.rules); }).catch(() => {}); return () => { alive = false; }; }, []);
  useEffect(() => { setTarget(scope === 'thread' ? (threadId ?? '') : scope === 'channel' ? channelName : ''); }, [scope, threadId, channelName]);

  const onCreate = () => run(async () => { const r = await api.createMuteRule({ scope: scope as never, target, unmute_override: override }); setRules((p) => [...p, r.rule]); setAuditId(r.audit_id); });
  const onExplain = () => run(async () => { const r = await api.explain(threadId ?? ''); setExplain(r); if (r.audit_id) setAuditId(r.audit_id); });
  const onUndo = () => run(async () => { await api.undo(auditId ?? ''); setAuditId(null); setReplay(null); setRules([]); });
  return (
    <section className="settings-section" data-testid="anti-noise-settings" aria-labelledby="anti-noise-heading">
      <h3 id="anti-noise-heading" className="caption">Anti-Noise &amp; Replay</h3>
      <fieldset className="scopes"><legend>Скоуп правила</legend>
        {SCOPES.map((i) => <label key={i.key}><input type="radio" name="mute-scope" checked={scope === i.key} onChange={() => setScope(i.key)} />{i.label}</label>)}
      </fieldset>
      <TextField label="Цель правила" ariaLabel="Цель правила" value={target} onChange={setTarget} />
      <CheckField label="unmute_override" ariaLabel="unmute_override" checked={override} onChange={setOverride} />
      <div className="noise-actions">
        <button type="button" disabled={!target} onClick={onCreate}>Создать правило</button>
        <button type="button" disabled={!threadId} onClick={onExplain}>Explain</button>
        <button type="button" onClick={() => run(async () => setReplay(await api.replay({ scope: scope as never, target })))}>Replay (dry-run)</button>
        <button type="button" disabled={!auditId} onClick={onUndo}>Undo</button>
      </div>
      {explain && <div className="trace" data-testid="decision-trace"><strong>DecisionTrace · {explain.decision}</strong><p>{explain.reason}</p><ol>{explain.trace.map((s, i) => <li key={`${s.step}-${i}`}>{s.step} · {s.matched ? 'match' : 'skip'}</li>)}</ol></div>}
      {replay && <div className="replay" data-testid="replay-result"><strong>Replay dry-run</strong><p>dry-run · затронуто {replay.affected} · замьючено {replay.muted} · возвращено {replay.restored}</p></div>}
      <ul className="rules" data-testid="mute-rules">{rules.map((r) => <li key={r.id}>{r.scope}: {r.scope === 'channel' ? displayChannelLabel(r.target) : r.target}</li>)}</ul>
    </section>
  );
}
