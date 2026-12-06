import { useEffect, useState } from 'react';
import { api, fetchLlmModels, subscribeEvents, type UiAppearance } from '../api';
import { LLM_PRESETS } from './settings/LlmTokenModal';
import AppearanceSection from './settings/AppearanceSection';
import CustomMenusSection from './settings/CustomMenusSection';
import IndexerAndHomeSettings from './settings/IndexerAndHomeSettings';
import OverrideEditor from './settings/OverrideEditor';
import SettingsAccordion from './settings/SettingsAccordion';
import type { UseUiSettingsResult } from '../hooks/useUiSettings';
import { displayChannelLabel } from '../lib/displayLabel';
import { DEFAULT_UI_THEME, normalizeTheme, type UiTheme, type UiThemeInput } from '../theme';
import { AntiNoiseSection, callApi, ChannelSection, LlmSection, MmConnectionSection, PolicySection, type ChannelSettings, type LlmConfig, type MmSessionState, type PolicySettings } from './SettingsSections';
export type { ChannelSettings };
const noopThemeChange = () => {};
const GIGAGATEWAY_PRESET = LLM_PRESETS.find((p) => p.url.includes('gigagateway')) ?? LLM_PRESETS[0];
interface Props {
  initialSection?: 'custom-menus' | null;
  threadId: string | null; channelId: string | null; channelName: string;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme?: UiThemeInput; themeStatusText?: string | null; onThemeChange?: (next: UiTheme) => void;
  uiSettings?: UseUiSettingsResult; overridesEnabled?: boolean;
  appearance?: UiAppearance; degradedLegacyCore?: boolean; saving?: boolean; errorText?: string | null;
  onSelectPreset?: (id: string) => void; onUpdateAppearance?: (patch: Partial<UiAppearance>) => void;
  onSetOverride?: (name: string, val: string | null) => void; onResetToPreset?: () => void;
}

function mergePolicy(prev: PolicySettings, raw: Partial<PolicySettings>): PolicySettings {
  const next = { ...prev, ...raw };
  const sz = Number(next.toast_font_size);
  next.toast_font_size = Number.isFinite(sz) ? Math.min(22, Math.max(12, Math.round(sz))) : prev.toast_font_size;
  return next;
}

function applyCoreSessionEvent(
  ev: unknown,
  setMmSession: React.Dispatch<React.SetStateAction<MmSessionState>>,
  setMmSyncMsg: (msg: string) => void,
  reloadMm: () => void,
  setPolicy: React.Dispatch<React.SetStateAction<PolicySettings>>,
) {
  const p = ev as { type?: string; body?: string; scope?: string; settings?: unknown } & Partial<MmSessionState>;
  if (p?.type === 'mm.session.updated') { setMmSession((prev) => ({ ...prev, ...p })); if (p.has_session) setMmSyncMsg('Сессия подключена, выполняется синхронизация…'); reloadMm(); }
  else if (p?.type === 'mm.synced') { setMmSyncMsg(p.body || 'Синхронизация Mattermost завершена'); reloadMm(); }
  else if (p?.type === 'mm.auth.cancelled') setMmSyncMsg('Окно входа закрыто без авторизации');
  else if (p?.type === 'core.ready') reloadMm();
  else if (p?.type === 'settings.updated' && p.scope === 'notifications' && p.settings && typeof p.settings === 'object') {
    setPolicy((prev) => mergePolicy(prev, p.settings as Partial<PolicySettings>));
  }
}

export default function SettingsPanel(props: Props) {
  const { threadId, channelId, channelName, onChannelUpdated, theme, themeStatusText, onThemeChange, uiSettings, overridesEnabled = true } = props;
  const [channel, setChannel] = useState<ChannelSettings>({ channel_id: channelId ?? '', channel_name: channelName, notify_enabled: true, sound_enabled: false, is_alert: /^(alert|inc)/i.test(channelName) });
  const [policy, setPolicy] = useState<PolicySettings>({ silent_toasts: true, mention_override: true, mention_sound: true, alert_auto_detect: true, toast_font_size: 15 });
  // Дефолты — как у Core (UX-v20 REQ-05): GigaGateway, LLM-ассистент поиска выключен.
  const [llm, setLlm] = useState<LlmConfig>({ enabled: true, base_url: GIGAGATEWAY_PRESET.url, model: GIGAGATEWAY_PRESET.model, provider: 'gigagateway', has_token: false, auto_enrich_enabled: false, auto_enrich_interval_min: 15, search_assist_enabled: false, reasoning_effort: 'off', search_reasoning_effort: null });
  const [tokenDraft, setTokenDraft] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [llmAvailable, setLlmAvailable] = useState(true);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [mmSession, setMmSession] = useState<MmSessionState>({ mm_url: 'https://mm.sberdevices.ru', has_session: false, status: 'disconnected' });
  const [mmSyncMsg, setMmSyncMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (channelId || channelName) { setChannel((p) => ({ ...p, channel_id: channelId ?? '', channel_name: channelName })); return; }
    let alive = true;
    api.channels().then((res) => {
      const first = res.channels?.[0];
      if (!alive || !first) return;
      setChannel({ channel_id: first.id, channel_name: displayChannelLabel({ resolved_display_name: first.display_name, channel_name: first.name, is_dm: first.type === 'D', kind: first.type }), notify_enabled: first.notify_enabled !== 0, sound_enabled: first.sound_enabled === 1, is_alert: first.is_alert === 1 });
    }).catch(() => {});
    return () => { alive = false; };
  }, [channelId, channelName]);

  useEffect(() => {
    let alive = true;
    // W2-09: GET /settings/llm может вернуть { settings, has_token } — распаковываем res.settings || res.
    const loadLlm = callApi(['getLlmSettings', 'llmSettings'], 'GET', '/settings/llm').then((res) => {
      if (alive && res && typeof res === 'object') {
        const d = ((res as { settings?: Partial<LlmConfig> }).settings ?? res) as Partial<LlmConfig> & { llm_status_reason?: string | null };
        // Ядро отдаёт enabled=false и для «ни разу не сохраняли» (там LLM фактически включён): выключен только при LLM_DISABLED.
        const reason = d.llm_status_reason ?? (res as { llm_status_reason?: string | null }).llm_status_reason;
        setLlm((p) => ({ ...p, ...d, enabled: Boolean(d.enabled) || reason !== 'LLM_DISABLED', has_token: Boolean(d.has_token ?? (res as { has_token?: boolean }).has_token) }));
      }
    }).catch(() => {});
    const loadPolicy = callApi(['getNotificationPolicy', 'notificationPolicy'], 'GET', '/settings/notifications').then((res) => {
      if (alive && res && typeof res === 'object') {
        const d = ((res as { settings?: Partial<PolicySettings> }).settings ?? res) as Partial<PolicySettings>;
        setPolicy((p) => mergePolicy(p, d));
      }
    }).catch(() => {});
    const loadMm = () => callApi([], 'GET', '/mm/session').then((res) => {
      if (alive && res && typeof res === 'object') setMmSession((p) => ({ ...p, ...(res as Partial<MmSessionState>) }));
    }).catch(() => {});
    void Promise.all([loadLlm, loadPolicy, loadMm()]);
    // W2-09: SSE + Electron IPC — статус MM обновляется по mm.session.updated/mm.synced и core.ready.
    const onEvent = (ev: unknown) => applyCoreSessionEvent(ev, setMmSession, setMmSyncMsg, () => void loadMm(), setPolicy);
    const w = window as unknown as { mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } };
    const unsubIpc = w.mostiq?.onCoreEvent?.(onEvent);
    const unsubSse = subscribeEvents(onEvent);
    return () => { alive = false; unsubIpc?.(); unsubSse(); };
  }, []);

  // W2-09 (AD-003): живой каталог /settings/llm/models при монтировании и смене пресета (base_url).
  // Выключенный LLM (UX-v20 REQ-05): /models не запрашивается; сбой запроса честно переводит в «недоступен».
  useEffect(() => {
    if (llm.enabled === false) { setAvailableModels([]); setLlmAvailable(false); return undefined; }
    let alive = true;
    fetchLlmModels().then((r) => { if (alive) { setAvailableModels(r.models.map((m) => m.id)); setLlmAvailable(Boolean(r.llm_available)); } }).catch(() => { if (alive) setLlmAvailable(false); });
    return () => { alive = false; };
  }, [llm.base_url, llm.has_token, llm.enabled]);

  const run = async (fn: () => Promise<void>) => { try { await fn(); setError(null); } catch (err) { setError(String(err)); } };
  const updateChannel = (patch: Partial<ChannelSettings>) => {
    const next = { ...channel, ...patch };
    setChannel(next); onChannelUpdated?.(next);
    const id = next.channel_id || next.channel_name;
    if (!id) { setError('Сначала выберите тред или синхронизируйте каналы'); return; }
    void run(async () => { await callApi(['saveChannelSettings', 'updateChannelSettings'], 'PATCH', `/channels/${id}/notifications`, next, [id, next]); });
  };
  const detectAlerts = () => run(async () => {
    await callApi(['detectAlertChannels'], 'POST', '/channels/detect-alerts', {});
    if (/^(alert|inc)/i.test(channel.channel_name)) updateChannel({ is_alert: true });
  });
  const updatePolicy = (patch: Partial<PolicySettings>) => {
    const next = mergePolicy(policy, patch);
    setPolicy(next);
    void run(async () => { await callApi(['saveNotificationPolicy', 'updateNotificationPolicy'], 'PATCH', '/settings/notifications', next, [next]); });
  };
  const saveLlm = () => run(async () => {
    const basePayload = { ...llm, enabled: llm.enabled !== false && Boolean(llm.base_url.trim()) };
    const payload = tokenDraft.trim() ? { ...basePayload, token: tokenDraft.trim() } : basePayload;
    const saved = await callApi(['saveLlmSettings', 'updateLlmSettings'], 'PATCH', '/settings/llm', payload, [payload]) as Partial<LlmConfig>;
    setLlm((p) => ({ ...p, base_url: saved?.base_url ?? p.base_url, model: saved?.model ?? p.model, reasoning_effort: saved?.reasoning_effort ?? p.reasoning_effort, search_reasoning_effort: saved?.search_reasoning_effort !== undefined ? saved.search_reasoning_effort : p.search_reasoning_effort, token_source: saved?.token_source ?? p.token_source, has_token: Boolean(saved?.has_token || tokenDraft.trim() || p.has_token) }));
    setTokenDraft(''); setTestResult('Настройки LLM сохранены');
  });
  const testLlm = () => run(async () => {
    const payload = tokenDraft.trim() ? { ...llm, token: tokenDraft.trim() } : llm;
    const res = await callApi(['testLlmSettings'], 'POST', '/settings/llm/test', payload, [payload]) as { ok?: boolean; status?: number; error?: string; latency_ms?: number; available_models?: string[] };
    if (Array.isArray(res?.available_models) && res.available_models.length) setAvailableModels(res.available_models);
    setTestResult(res?.ok !== false ? `Подключение успешно${res?.available_models?.length ? ` · ${res.available_models.length} мод.` : ''}${res?.latency_ms != null ? ` · ${res.latency_ms} мс` : ''}` : `Ошибка подключения: ${res?.error || (res?.status ? `HTTP ${res.status}` : 'проверьте URL, токен или EYE VPN')}`);
  });
  const onLogin = () => run(async () => {
    const mw = (window as unknown as { mostiq?: { mmAuthLogin?: (u: string) => Promise<{ ok?: boolean }> } }).mostiq;
    if (mw?.mmAuthLogin) { const out = await mw.mmAuthLogin(mmSession.mm_url); setMmSyncMsg(out?.ok === false ? 'Окно авторизации недоступно' : 'Окно входа (OTP) открыто — завершите авторизацию'); }
    else { const res = await callApi([], 'GET', '/mm/session') as MmSessionState; setMmSession((p) => ({ ...p, ...res })); }
  });
  const onSync = () => run(async () => {
    const res = await callApi([], 'POST', '/mm/sync', { maxChannels: 10 }) as { channels_synced?: number; posts_synced?: number }; setMmSyncMsg(`Синхронизировано: каналов ${res.channels_synced ?? 0}, постов ${res.posts_synced ?? 0}`);
  });
  const onLogout = () => run(async () => {
    await (window as unknown as { mostiq?: { mmAuthLogout?: (u: string) => Promise<unknown> } }).mostiq?.mmAuthLogout?.(mmSession.mm_url);
    const res = await callApi([], 'DELETE', '/mm/session') as MmSessionState;
    setMmSession((p) => ({ ...p, ...res, has_session: false, user: null })); setMmSyncMsg('Сессия MM отключена');
  });

  const safeChannel = { ...channel, channel_name: channel.channel_name.trim() ? displayChannelLabel(channel.channel_name) : '' };
  const activeAppearance = uiSettings?.appearance ?? props.appearance;
  const activeSetOverride = uiSettings?.setOverride ?? props.onSetOverride;
  const activeDegraded = uiSettings?.degradedLegacyCore ?? props.degradedLegacyCore ?? false;
  const activeSaving = uiSettings?.saving ?? props.saving ?? false;
  const activeErr = uiSettings?.errorText ?? props.errorText ?? null;
  const onPreset = (id: string) => (uiSettings?.setPreset ? void uiSettings.setPreset(id) : props.onSelectPreset ? props.onSelectPreset(id) : (onThemeChange ?? noopThemeChange)(normalizeTheme(id)));
  return (
    <section className="settings-panel" data-testid="settings-panel" data-llm-available={llmAvailable}>
      <SettingsAccordion title="Внешний вид" testId="appearance-accordion"><AppearanceSection theme={normalizeTheme(uiSettings?.theme ?? theme ?? DEFAULT_UI_THEME)} appearance={activeAppearance} onAppearanceChange={uiSettings?.updateAppearance ?? props.onUpdateAppearance} onSetOverride={activeSetOverride} overridesEnabled={overridesEnabled} statusText={uiSettings?.statusText ?? themeStatusText ?? null} degradedLegacyCore={activeDegraded} onResetToPreset={uiSettings?.resetToPreset ?? props.onResetToPreset} onChange={onPreset} overridesSlot={activeAppearance && activeSetOverride ? <OverrideEditor overrides={activeAppearance.overrides} onSetOverride={activeSetOverride} overridesEnabled={overridesEnabled} disabled={activeDegraded} saving={activeSaving} errorText={activeErr} /> : null} /></SettingsAccordion>
      <SettingsAccordion title="Меню ссылок" testId="custom-menus-accordion" defaultOpen={props.initialSection === 'custom-menus'}><CustomMenusSection /></SettingsAccordion>
      {error && <p role="alert" className="error">{error}</p>}
      <SettingsAccordion title="Mattermost (Read-Only + OTP)" testId="mm-connection-accordion"><MmConnectionSection session={mmSession} syncMsg={mmSyncMsg} onUrlChange={(mm_url) => setMmSession((p) => ({ ...p, mm_url }))} onLogin={onLogin} onSync={onSync} onLogout={onLogout} /></SettingsAccordion>
      <SettingsAccordion title="Канал" testId="channel-accordion"><ChannelSection channel={safeChannel} onToggle={updateChannel} onDetectAlerts={detectAlerts} /></SettingsAccordion>
      <SettingsAccordion title="Политика уведомлений" testId="policy-accordion"><PolicySection policy={policy} onChange={updatePolicy} /></SettingsAccordion>
      <SettingsAccordion title="Anti-Noise & Replay" testId="anti-noise-accordion"><AntiNoiseSection threadId={threadId} channelName={channelName} run={run} /></SettingsAccordion>
      <SettingsAccordion title="LLM (GigaChat / Cloud.ru)" testId="llm-accordion"><LlmSection llm={llm} tokenDraft={tokenDraft} availableModels={availableModels} testResult={testResult} onChange={(patch) => setLlm((p) => ({ ...p, ...patch }))} onTokenChange={setTokenDraft} onSave={saveLlm} onTest={testLlm} /></SettingsAccordion>
      <IndexerAndHomeSettings llmAvailable={llmAvailable} onNotice={setTestResult} />
    </section>
  );
}
