// Настройки фонового семантического индекса эмбеддингов (UX-v21 REQ-07). Без raw hex/rgb.
import { useEffect, useState } from 'react';
import { apiFetch, subscribeEvents } from '../../api';
import { DotMenu } from '../menu/DotMenu';

export const EMBEDDING_MODELS = [
  'web-access/Qwen/Qwen3-Embedding-0.6B',
  'web-access/BAAI/bge-m3',
] as const;

export interface SemanticIndexStatus {
  enabled: boolean;
  paused?: boolean;
  status: string;
  model: string;
  dims?: number;
  done: number;
  total: number;
  last_error?: string | null;
}

export interface SemanticIndexSettingsProps {
  semantic?: SemanticIndexStatus | null;
  onUpdated?: (next: SemanticIndexStatus) => void;
  onNotice?: (message: string) => void;
}

const DEFAULT_STATUS: SemanticIndexStatus = {
  enabled: true,
  paused: false,
  status: 'idle',
  model: EMBEDDING_MODELS[0],
  done: 0,
  total: 0,
  last_error: null,
};

const STATUS_LABELS: Record<string, string> = {
  idle: 'готов',
  indexing: 'индексация',
  paused: 'пауза',
  disabled: 'выключен',
  error: 'ошибка',
};

export function SemanticIndexSettings({ semantic, onUpdated, onNotice }: SemanticIndexSettingsProps) {
  const [state, setState] = useState<SemanticIndexStatus>(() => semantic ?? DEFAULT_STATUS);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (semantic) setState(semantic);
  }, [semantic]);

  useEffect(() => {
    if (semantic !== undefined) return undefined;
    let alive = true;
    void apiFetch<{ semantic?: SemanticIndexStatus }>('/indexer/status')
      .then((res) => { if (alive && res?.semantic) setState(res.semantic); })
      .catch(() => {});
    const unsub = subscribeEvents((ev) => {
      if (!alive || ev?.type !== 'indexer.status') return;
      const sem = (ev as { semantic?: SemanticIndexStatus }).semantic;
      if (sem) setState(sem);
    });
    return () => { alive = false; unsub(); };
  }, [semantic]);

  const sendAction = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetch<{ semantic?: SemanticIndexStatus }>('/indexer/semantic', { method: 'POST', body });
      if (res?.semantic) {
        setState(res.semantic);
        onUpdated?.(res.semantic);
      }
      onNotice?.(msg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const models = EMBEDDING_MODELS.includes(state.model as (typeof EMBEDDING_MODELS)[number])
    ? [...EMBEDDING_MODELS]
    : [state.model, ...EMBEDDING_MODELS];

  return (
    <div className="semantic-index-settings" data-testid="semantic-index-settings" style={{ marginTop: 'var(--space-2)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
        <label className="field-inline">
          <input
            type="checkbox"
            data-testid="semantic-index-toggle"
            aria-label="Семантический индекс (эмбеддинги)"
            checked={state.enabled && !state.paused}
            disabled={busy}
            onChange={(e) => void sendAction(
              { action: 'toggle', enabled: e.target.checked, model: state.model },
              e.target.checked ? 'Семантическая индексация включена' : 'Семантическая индексация приостановлена',
            )}
          />
          Семантический индекс (эмбеддинги)
        </label>
        <DotMenu
          label="Действия семантического индекса"
          testId="semantic-index-menu"
          menuTestId="semantic-index-menu-surface"
          items={[
            {
              id: 'semantic-pause',
              label: state.paused ? 'Возобновить' : 'Пауза',
              disabled: busy,
              onSelect: () => void sendAction({ action: state.paused ? 'resume' : 'pause' }, state.paused ? 'Семантический индекс возобновлён' : 'Семантический индекс на паузе'),
            },
            {
              id: 'semantic-reindex',
              label: 'Переиндексировать',
              disabled: busy,
              onSelect: () => void sendAction({ action: 'reindex', model: state.model }, 'Запущена переиндексация эмбеддингов'),
            },
          ]}
        />
      </div>
      <p className="muted-text" data-testid="semantic-index-status">
        Семантический индекс: {state.done} / {state.total} ({STATUS_LABELS[state.status] ?? state.status})
        {state.last_error ? ` · ${state.last_error}` : ''}
      </p>
      <label className="field">
        Модель эмбеддингов
        <select
          data-testid="semantic-model-select"
          aria-label="Модель эмбеддингов"
          value={state.model}
          disabled={busy}
          onChange={(e) => void sendAction({ model: e.target.value }, `Модель эмбеддингов: ${e.target.value}`)}
        >
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      {err && <p role="alert" className="error" data-testid="semantic-index-error">{err}</p>}
    </div>
  );
}

export default SemanticIndexSettings;
