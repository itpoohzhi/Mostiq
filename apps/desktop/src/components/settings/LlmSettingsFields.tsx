import { useEffect, useState } from 'react';
import { fetchLlmModels, type LlmModelsResponse, type ReasoningMode } from '../../api';
import { CheckField, TextField } from '../SettingsSections';
import { DotMenu } from '../menu/DotMenu';
import { formatLlmReason } from '../../lib/statusLabels';
import LlmEffortSelect from './LlmEffortSelect';

export interface LlmConfig { base_url: string; model: string; has_token: boolean; token_source?: 'saved' | 'env' | 'gigagateway_key_file' | 'none'; auto_enrich_enabled: boolean; auto_enrich_interval_min: number; search_assist_enabled: boolean; reasoning_effort?: ReasoningMode; search_reasoning_effort?: ReasoningMode | null; passport_summary_posts?: number; }

const GIGAGATEWAY_URL = 'https://gigagateway.eye.salute.ru/litellm/v1';
const LLM_PRESETS = [
  { label: 'GigaGateway (Сбер)', url: GIGAGATEWAY_URL },
  { label: 'Local 1234', url: 'http://127.0.0.1:1234/v1' },
];

/** Окно паспорта: последние 20..50 сообщений (AD-004, default 20). */
export function clampPassportWindow(value: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : 20;
  return Math.min(50, Math.max(20, n));
}

function tokenHint(llm: LlmConfig): string {
  if (llm.token_source === 'gigagateway_key_file') return 'has_token: задан (gigagateway.key)';
  if (llm.token_source === 'env') return 'has_token: задан (env)';
  return llm.has_token ? 'has_token: задан' : 'has_token: не задан';
}

function availabilityText(catalog: LlmModelsResponse | null): string {
  if (!catalog) return 'Проверка доступности LLM…';
  if (catalog.llm_available) return `LLM доступен · моделей: ${catalog.models.length}`;
  if (catalog.llm_status_reason?.startsWith('LLM_')) return formatLlmReason(catalog.llm_status_reason);
  return `LLM недоступен${catalog.llm_status_reason ? `: ${catalog.llm_status_reason}` : ' — проверьте URL, токен или EYE VPN'}`;
}

function GatewayFields({ llm, tokenDraft, catalog, modelOptions, onChange, onTokenChange }: { llm: LlmConfig; tokenDraft: string; catalog: LlmModelsResponse | null; modelOptions: string[]; onChange: (p: Partial<LlmConfig>) => void; onTokenChange: (v: string) => void }) {
  return (
    <>
      <div className="preset-row">
        {LLM_PRESETS.map((p) => <button key={p.url} type="button" onClick={() => onChange({ base_url: p.url })}>{p.label}</button>)}
      </div>
      <TextField label="Base URL" ariaLabel="LLM Base URL" value={llm.base_url} onChange={(v) => onChange({ base_url: v })} />
      <TextField label="Модель" ariaLabel="LLM Модель" list="mostiq-llm-models" value={llm.model} onChange={(v) => onChange({ model: v })}><datalist id="mostiq-llm-models">{modelOptions.map((m) => <option key={m} value={m} />)}</datalist></TextField>
      <TextField label="API Token (write-only)" type="password" ariaLabel="LLM Токен" placeholder={llm.has_token ? 'Токен подключён (введите для замены)' : 'Введите API-токен GigaGateway'} value={tokenDraft} onChange={onTokenChange} />
      <p className="muted-text" data-testid="llm-has-token">{tokenHint(llm)}</p>
      <p className="muted-text" role="status" data-testid="llm-availability-status">{availabilityText(catalog)}</p>
    </>
  );
}

interface Props { llm: LlmConfig; tokenDraft: string; availableModels?: string[]; testResult: string | null; onChange: (p: Partial<LlmConfig>) => void; onTokenChange: (v: string) => void; onSave: () => void; onTest: () => void; }

/** LLM-поля настроек: пресет GigaGateway, живой каталог /v1/models без 404 ID, окно паспорта 20..50 и SSOT-статус доступности (AD-003/AD-004). */
export default function LlmSettingsFields({ llm, tokenDraft, availableModels = [], testResult, onChange, onTokenChange, onSave, onTest }: Props) {
  const [catalog, setCatalog] = useState<LlmModelsResponse | null>(null);
  useEffect(() => {
    let alive = true;
    setCatalog(null);
    fetchLlmModels().then((res) => {
      if (!alive) return;
      setCatalog(res);
      const ids = res.models.map((m) => m.id);
      // Без зашитого 404 ID: сохранённая модель, если есть в /models, иначе default_model ядра (saved -> Kimi-K2.6 -> первый доступный).
      if (ids.length && !ids.includes(llm.model)) onChange({ model: res.default_model || ids[0] });
    }).catch(() => {});
    return () => { alive = false; };
  }, [llm.base_url, llm.has_token]);
  const modelOptions = Array.from(new Set([...(catalog?.models.map((m) => m.id) ?? []), ...availableModels, ...(llm.model ? [llm.model] : [])]));
  return (
    <section className="settings-section" data-testid="llm-settings" aria-labelledby="llm-settings-heading">
      <h3 id="llm-settings-heading" className="caption">LLM (GigaGateway / OpenAI-compatible)</h3>
      <GatewayFields llm={llm} tokenDraft={tokenDraft} catalog={catalog} modelOptions={modelOptions} onChange={onChange} onTokenChange={onTokenChange} />
      <LlmEffortSelect reasoningEffort={llm.reasoning_effort ?? 'minimal'} searchReasoningEffort={llm.search_reasoning_effort ?? null} onChangeReasoning={(reasoning_effort) => onChange({ reasoning_effort })} onChangeSearchReasoning={(search_reasoning_effort) => onChange({ search_reasoning_effort })} />
      <CheckField label="Автообогащение паспортов" ariaLabel="Автообогащение паспорта" checked={llm.auto_enrich_enabled} onChange={(v) => onChange({ auto_enrich_enabled: v })} />
      <TextField label="Интервал автообогащения (мин)" type="number" min={1} ariaLabel="Интервал автообогащения" value={llm.auto_enrich_interval_min} onChange={(v) => onChange({ auto_enrich_interval_min: Number(v) || 1 })} />
      <TextField label="Окно паспорта (последние 20–50 сообщений)" type="number" min={20} ariaLabel="Окно паспорта" value={clampPassportWindow(llm.passport_summary_posts ?? 20)} onChange={(v) => onChange({ passport_summary_posts: clampPassportWindow(Number(v)) })} />
      <CheckField label="LLM-ассистент в поиске" ariaLabel="LLM-ассистент поиска в настройках" checked={llm.search_assist_enabled} onChange={(v) => onChange({ search_assist_enabled: v })} />
      <div className="noise-actions">
        <button type="button" onClick={onSave}>Сохранить LLM</button>
        <DotMenu
          items={[{ id: 'llm-test', label: 'Проверить подключение', onSelect: onTest }]}
          label="Действия LLM"
          testId="llm-menu"
          menuTestId="llm-menu-surface"
        />
      </div>
      {testResult && <p data-testid="llm-test-result">{testResult}</p>}
    </section>
  );
}
