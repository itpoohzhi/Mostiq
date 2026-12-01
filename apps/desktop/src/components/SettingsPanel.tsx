import { useEffect, useState } from 'react';
import { api, type ExplainResult, type MuteRule, type ReplayResult } from '../api';
import AppearanceSection from './AppearanceSection';
import { displayChannelLabel } from '../lib/displayLabel';
import { DEFAULT_UI_THEME, type UiTheme } from '../theme';
import {
  callApi, ChannelSection, LlmSection, MmConnectionSection, PolicySection,
  type ChannelSettings, type LlmConfig, type MmSessionState, type PolicySettings,
} from './SettingsSections';

export type { ChannelSettings };
const noopThemeChange = () => {};

interface Props {
  threadId: string | null;
  channelId: string | null;
  channelName: string;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme?: UiTheme;
  themeStatusText?: string | null;
  onThemeChange?: (next: UiTheme) => void;
}

type NoiseScope = 'thread' | 'user_in_channel' | 'user_global' | 'channel';

const SCOPES: { key: NoiseScope; label: string }[] = [
  { key: 'thread', label: 'Тред' },
  { key: 'user_in_channel', label: 'Пользователь в канале' },
  { key: 'user_global', label: 'Пользователь глобально' },
  { key: 'channel', label: 'Канал' },
];

export default function SettingsPanel({
  threadId, channelId, channelName, onChannelUpdated, theme, themeStatusText, onThemeChange,
}: Props) {
  const [channel, setChannel] = useState<ChannelSettings>({
    channel_id: channelId ?? '',
    channel_name: channelName,
    notify_enabled: true,
    sound_enabled: false,
    is_alert: /^(alert|inc)/i.test(channelName),
  });
  const [policy, setPolicy] = useState<PolicySettings>({
    silent_toasts: true,
    mention_override: true,
    mention_sound: true,
    alert_auto_detect: true,
  });
  const [llm, setLlm] = useState<LlmConfig>({
    base_url: 'https://gigagateway.eye.salute.ru/litellm/v1',
    model: 'web-access/deepseek/deepseek-v4.1-flash',
    has_token: false,
    auto_enrich_enabled: false,
    auto_enrich_interval_min: 15,
    search_assist_enabled: true,
  });
  const [tokenDraft, setTokenDraft] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [mmSession, setMmSession] = useState<MmSessionState>({ mm_url: 'https://mm.sberdevices.ru', has_session: false, status: 'disconnected' });
  const [mmSyncMsg, setMmSyncMsg] = useState<string | null>(null);
  const [scope, setScope] = useState<NoiseScope>('thread');
  const [target, setTarget] = useState('');
  const [override, setOverride] = useState(true);
  const [rules, setRules] = useState<MuteRule[]>([]);
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [replay, setReplay] = useState<ReplayResult | null>(null);
  const [auditId, setAuditId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (channelId || channelName) {
      setChannel((prev) => ({ ...prev, channel_id: channelId ?? '', channel_name: channelName }));
      return;
    }
    let alive = true;
    api.channels().then((res) => {
      const first = res.channels?.[0];
      if (!alive || !first) return;
      setChannel({
        channel_id: first.id,
        channel_name: displayChannelLabel({ resolved_display_name: first.display_name, channel_name: first.name, is_dm: first.type === 'D', kind: first.type }),
        notify_enabled: first.notify_enabled !== 0,
        sound_enabled: first.sound_enabled === 1,
        is_alert: first.is_alert === 1,
      });
    }).catch(() => {});
    return () => { alive = false; };
  }, [channelId, channelName]);

  useEffect(() => {
    if (scope === 'thread') setTarget(threadId ?? '');
    else if (scope === 'channel') setTarget(channelName);
    else setTarget('');
  }, [scope, threadId, channelName]);

  useEffect(() => {
    let alive = true;
    api.muteRules().then((res) => { if (alive) setRules(res.rules); }).catch(() => {});
    const loadLlm = callApi(['getLlmSettings', 'llmSettings'], 'GET', '/settings/llm').then((res) => {
      if (!alive || !res || typeof res !== 'object') return;
      const d = res as Partial<LlmConfig>;
      setLlm((prev) => ({ ...prev, ...d, has_token: Boolean(d.has_token) }));
    }).catch(() => {});
    const loadPolicy = callApi(['getNotificationPolicy', 'notificationPolicy'], 'GET', '/settings/notifications').then((res) => {
      if (alive && res && typeof res === 'object') setPolicy((prev) => ({ ...prev, ...(res as Partial<PolicySettings>) }));
    }).catch(() => {});
    const loadMm = callApi([], 'GET', '/mm/session').then((res) => {
      if (alive && res && typeof res === 'object') setMmSession((prev) => ({ ...prev, ...(res as Partial<MmSessionState>) }));
    }).catch(() => {});
    void Promise.all([loadLlm, loadPolicy, loadMm]);
    const w = window as unknown as { mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } };
    const unsub = w.mostiq?.onCoreEvent?.((ev: unknown) => {
      const p = ev as { type?: string; body?: string } & Partial<MmSessionState>;
      if (p?.type === 'mm.session.updated') {
        setMmSession((prev) => ({ ...prev, ...p }));
        if (p.has_session) setMmSyncMsg('Сессия подключена, выполняется синхронизация…');
      } else if (p?.type === 'mm.synced') {
        setMmSyncMsg(p.body || 'Синхронизация Mattermost завершена');
      } else if (p?.type === 'mm.auth.cancelled') {
        setMmSyncMsg('Окно входа закрыто без авторизации');
      }
    });
    return () => { alive = false; unsub?.(); };
  }, []);

  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const updateChannel = (patch: Partial<ChannelSettings>) => {
    const next = { ...channel, ...patch };
    setChannel(next);
    onChannelUpdated?.(next);
    const id = next.channel_id || next.channel_name;
    if (!id) {
      setError('Сначала выберите тред или синхронизируйте каналы');
      return;
    }
    void run(async () => {
      await callApi(['saveChannelSettings', 'updateChannelSettings'], 'PATCH', `/channels/${id}/notifications`, next, [id, next]);
    });
  };

  const detectAlerts = () => run(async () => {
    await callApi(['detectAlertChannels'], 'POST', '/channels/detect-alerts', {});
    if (/^(alert|inc)/i.test(channel.channel_name)) updateChannel({ is_alert: true });
  });

  const updatePolicy = (patch: Partial<PolicySettings>) => {
    const next = { ...policy, ...patch };
    setPolicy(next);
    void run(async () => {
      await callApi(['saveNotificationPolicy', 'updateNotificationPolicy'], 'PATCH', '/settings/notifications', next, [next]);
    });
  };

  const saveLlm = () => run(async () => {
    const basePayload = { ...llm, enabled: Boolean(llm.base_url.trim()) };
    const payload = tokenDraft.trim() ? { ...basePayload, token: tokenDraft.trim() } : basePayload;
    const saved = await callApi(['saveLlmSettings', 'updateLlmSettings'], 'PATCH', '/settings/llm', payload, [payload]) as Partial<LlmConfig>;
    const hasToken = Boolean(saved?.has_token || tokenDraft.trim() || llm.has_token);
    setLlm((prev) => ({
      ...prev,
      base_url: saved?.base_url ?? prev.base_url,
      model: saved?.model ?? prev.model,
      token_source: saved?.token_source ?? prev.token_source,
      has_token: hasToken,
    }));
    setTokenDraft('');
    setTestResult('Настройки LLM сохранены');
  });

  const testLlm = () => run(async () => {
    const payload = tokenDraft.trim() ? { ...llm, token: tokenDraft.trim() } : llm;
    const res = await callApi(['testLlmSettings'], 'POST', '/settings/llm/test', payload, [payload]) as {
      ok?: boolean; status?: number; error?: string; latency_ms?: number; available_models?: string[];
    };
    const ok = res?.ok !== false;
    if (Array.isArray(res?.available_models) && res.available_models.length) {
      setAvailableModels(res.available_models);
    }
    if (ok) {
      const countTxt = res?.available_models?.length ? ` · ${res.available_models.length} мод.` : '';
      const msTxt = res?.latency_ms != null ? ` · ${res.latency_ms} мс` : '';
      setTestResult(`Подключение успешно${countTxt}${msTxt}`);
    } else {
      setTestResult(`Ошибка подключения: ${res?.error || (res?.status ? `HTTP ${res.status}` : 'проверьте URL, токен или EYE VPN')}`);
    }
  });

  const safeChannel = { ...channel, channel_name: channel.channel_name.trim() ? displayChannelLabel(channel.channel_name) : '' };
  return (
    <section className="settings-panel" data-testid="settings-panel">
      <AppearanceSection theme={theme ?? DEFAULT_UI_THEME} statusText={themeStatusText ?? null} onChange={onThemeChange ?? noopThemeChange} />
      {error && <p role="alert" className="error">{error}</p>}
      <MmConnectionSection
        session={mmSession}
        syncMsg={mmSyncMsg}
        onUrlChange={(mm_url) => setMmSession((prev) => ({ ...prev, mm_url }))}
        onLogin={() => run(async () => {
          const mostiqWin = (window as unknown as { mostiq?: { mmAuthLogin?: (u: string) => Promise<{ ok?: boolean }> } }).mostiq;
          if (mostiqWin?.mmAuthLogin) {
            const out = await mostiqWin.mmAuthLogin(mmSession.mm_url);
            setMmSyncMsg(out?.ok === false ? 'Окно авторизации недоступно' : 'Окно входа (OTP) открыто — завершите авторизацию');
          } else {
            const res = await callApi([], 'GET', '/mm/session') as MmSessionState;
            setMmSession((prev) => ({ ...prev, ...res }));
          }
        })}
        onSync={() => run(async () => {
          const res = await callApi([], 'POST', '/mm/sync', { maxChannels: 10 }) as { channels_synced?: number; posts_synced?: number };
          setMmSyncMsg(`Синхронизировано: каналов ${res.channels_synced ?? 0}, постов ${res.posts_synced ?? 0}`);
        })}
        onLogout={() => run(async () => {
          const mostiqWin = (window as unknown as { mostiq?: { mmAuthLogout?: (u: string) => Promise<unknown> } }).mostiq;
          await mostiqWin?.mmAuthLogout?.(mmSession.mm_url);
          const res = await callApi([], 'DELETE', '/mm/session') as MmSessionState;
          setMmSession((prev) => ({ ...prev, ...res, has_session: false, user: null }));
          setMmSyncMsg('Сессия MM отключена');
        })}
      />
      <ChannelSection channel={safeChannel} onToggle={updateChannel} onDetectAlerts={detectAlerts} />
      <PolicySection policy={policy} onChange={updatePolicy} />
      <section className="settings-section" data-testid="anti-noise-settings" aria-labelledby="anti-noise-heading">
        <h3 id="anti-noise-heading" className="caption">Anti-Noise &amp; Replay</h3>
        <fieldset className="scopes">
          <legend>Скоуп правила</legend>
          {SCOPES.map((item) => (
            <label key={item.key}>
              <input type="radio" name="mute-scope" checked={scope === item.key} onChange={() => setScope(item.key)} />
              {item.label}
            </label>
          ))}
        </fieldset>
        <label className="field">
          Цель правила
          <input aria-label="Цель правила" value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>
        <label className="field-inline">
          <input type="checkbox" aria-label="unmute_override" checked={override} onChange={(e) => setOverride(e.target.checked)} />
          unmute_override
        </label>
        <div className="noise-actions">
          <button type="button" disabled={!target} onClick={() => run(async () => {
            const res = await api.createMuteRule({ scope: scope as never, target, unmute_override: override });
            setRules((prev) => [...prev, res.rule]); setAuditId(res.audit_id);
          })}>Создать правило</button>
          <button type="button" disabled={!threadId} onClick={() => run(async () => {
            const res = await api.explain(threadId ?? ''); setExplain(res);
            if (res.audit_id) setAuditId(res.audit_id);
          })}>Explain</button>
          <button type="button" onClick={() => run(async () => setReplay(await api.replay({ scope: scope as never, target })))}>Replay (dry-run)</button>
          <button type="button" disabled={!auditId} onClick={() => run(async () => {
            await api.undo(auditId ?? ''); setAuditId(null); setReplay(null); setRules([]);
          })}>Undo</button>
        </div>
        {explain && (
          <div className="trace" data-testid="decision-trace">
            <strong>DecisionTrace · {explain.decision}</strong>
            <p>{explain.reason}</p>
            <ol>
              {explain.trace.map((step, idx) => (
                <li key={`${step.step}-${idx}`}>{step.step} · {step.matched ? 'match' : 'skip'}</li>
              ))}
            </ol>
          </div>
        )}
        {replay && (
          <div className="replay" data-testid="replay-result">
            <strong>Replay dry-run</strong>
            <p>dry-run · затронуто {replay.affected} · замьючено {replay.muted} · возвращено {replay.restored}</p>
          </div>
        )}
        <ul className="rules" data-testid="mute-rules">
          {rules.map((rule) => (
            <li key={rule.id}>{rule.scope}: {rule.scope === 'channel' ? displayChannelLabel(rule.target) : rule.target}</li>
          ))}
        </ul>
      </section>
      <LlmSection llm={llm} tokenDraft={tokenDraft} availableModels={availableModels} testResult={testResult} onChange={(patch) => setLlm((prev) => ({ ...prev, ...patch }))} onTokenChange={setTokenDraft} onSave={saveLlm} onTest={testLlm} />
    </section>
  );
}
