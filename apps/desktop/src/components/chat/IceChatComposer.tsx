import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { LlmModelInfo } from '../../api/realtimeTypes';
import { fetchLlmModels, fetchLlmSettings, updateLlmSettings } from '../../api/settings';
import { useAutoGrow } from '../composer/useAutoGrow';

const ICE_HIDDEN_KEY = 'mostiq_chat_ice_hidden';

function readIceHidden(): boolean {
  try { return typeof window !== 'undefined' && window.localStorage?.getItem(ICE_HIDDEN_KEY) === '1'; }
  catch { return false; }
}

function shortModelName(modelId: string, models: readonly LlmModelInfo[]): string {
  if (!modelId) return 'Модель';
  const label = (models.find((m) => m.id === modelId)?.name || modelId).trim();
  const tail = label.includes('/') ? label.slice(label.lastIndexOf('/') + 1) : label;
  return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
}

export interface IceChatComposerProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  onCompact: () => void;
  llmAvailable: boolean;
  llmBlocked: boolean;
  llmHint?: string;
  busy: boolean;
  thinking: boolean;
}

export default function IceChatComposer({
  draft, onDraftChange, onSubmit, onClear, onCompact,
  llmAvailable, llmBlocked, llmHint, busy, thinking,
}: IceChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const [iceHidden, setIceHidden] = useState(readIceHidden);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [models, setModels] = useState<LlmModelInfo[]>([]);
  const [activeModel, setActiveModel] = useState('');
  const [modelBusy, setModelBusy] = useState(false);

  useAutoGrow(textareaRef, draft);

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchLlmModels().catch(() => null), fetchLlmSettings().catch(() => null)])
      .then(([catalog, settings]) => {
        if (!alive) return;
        const list = Array.isArray(catalog?.models) ? catalog.models : [];
        setModels(list);
        const saved = typeof settings?.model === 'string' ? settings.model.trim() : '';
        const ids = new Set(list.map((m) => m.id));
        const fallback = catalog?.default_model || catalog?.recommended_model || list[0]?.id || '';
        const next = saved && (ids.size === 0 || ids.has(saved)) ? saved : (fallback || saved);
        if (next) setActiveModel(next);
      });
    return () => { alive = false; };
  }, [llmAvailable]);

  useEffect(() => {
    if (!actionsOpen && !modelOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!dockRef.current?.contains(e.target as Node)) { setActionsOpen(false); setModelOpen(false); }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [actionsOpen, modelOpen]);

  const toggleIce = () => {
    setIceHidden((prev) => {
      const next = !prev;
      try { window.localStorage?.setItem(ICE_HIDDEN_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const handleFormSubmit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSubmit(); }
    else if (e.key === 'Escape') { setActionsOpen(false); setModelOpen(false); }
  };

  const selectModel = (modelId: string) => {
    if (!modelId || modelBusy) return;
    const prev = activeModel;
    setActiveModel(modelId); setModelOpen(false); setModelBusy(true);
    void updateLlmSettings({ model: modelId })
      .then((res) => { if (typeof res?.model === 'string' && res.model.trim()) setActiveModel(res.model.trim()); })
      .catch(() => { setActiveModel(prev); })
      .finally(() => { setModelBusy(false); });
  };

  return (
    <div ref={dockRef} className="ice-composer-dock">
      <div className="ice-composer-dock__meta">
        <button type="button" className="ice-toggle-pill" data-testid="ice-toggle-btn" aria-pressed={!iceHidden} onClick={toggleIce}>
          {iceHidden ? 'Лёд' : 'Скрыть лёд ×'}
        </button>
      </div>
      <form className={`ice-composer${iceHidden ? ' is-ice-hidden' : ''}`} onSubmit={handleFormSubmit}>
        {!iceHidden && (
          <div className="ice-composer__rim-wrap" aria-hidden="true">
            <svg className="ice-composer__rim" viewBox="0 0 360 12" preserveAspectRatio="none" aria-hidden="true">
              <path fill="currentColor" d="M0,0 L360,0 L360,5 C330,10 300,2 270,6 C240,10 210,3 180,7 C150,11 120,3 90,6 C60,9 30,3 0,6 Z" />
            </svg>
          </div>
        )}
        <textarea
          ref={textareaRef} rows={1} className="ice-composer__input llm-disabled-control"
          data-testid="chat-input" aria-label="Сообщение в чат" placeholder="Спросить по контексту…"
          value={draft} disabled={llmBlocked} title={llmHint}
          onChange={(e) => onDraftChange(e.target.value)} onKeyDown={handleKeyDown}
        />
        <div className="ice-composer__bar">
          <div className="ice-composer__left">
            <div className="ice-popover-anchor">
              <button
                type="button" className="ice-plus-btn" data-testid="ice-actions-btn"
                aria-label="Действия чата" aria-haspopup="menu" aria-expanded={actionsOpen}
                onClick={() => { setModelOpen(false); setActionsOpen((v) => !v); }}
              >+</button>
              {actionsOpen && (
                <div className="ice-popover" role="menu" data-testid="ice-actions-popover">
                  <button type="button" role="menuitem" className="ice-popover__item" data-testid="ice-action-clear"
                    disabled={busy || thinking} onClick={() => { setActionsOpen(false); onClear(); }}>
                    Очистить
                  </button>
                  <button type="button" role="menuitem" className="ice-popover__item" data-testid="ice-action-compact"
                    disabled={llmBlocked} title={llmHint} onClick={() => { setActionsOpen(false); onCompact(); }}>
                    Сжать контекст
                  </button>
                </div>
              )}
            </div>
            <div className="ice-popover-anchor">
              <button
                type="button" className="ice-model-btn" data-testid="chat-model-selector"
                aria-label="Выбор модели LLM" aria-haspopup="listbox" aria-expanded={modelOpen}
                disabled={!llmAvailable || modelBusy || models.length === 0} title={activeModel || 'Модель LLM'}
                onClick={() => { setActionsOpen(false); setModelOpen((v) => !v); }}
              >
                <span className="ice-sparkle" aria-hidden="true">✦</span>
                <span className="ice-model-btn__label">{shortModelName(activeModel, models)}</span>
              </button>
              {modelOpen && models.length > 0 && (
                <div className="ice-popover ice-popover--models" role="listbox" data-testid="chat-model-menu">
                  {models.map((m) => (
                    <button key={m.id} type="button" role="option" className="ice-popover__item"
                      data-testid={`chat-model-option-${m.id}`} aria-selected={m.id === activeModel}
                      onClick={() => selectModel(m.id)}>
                      {m.name || m.id}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button
            type="submit" className={`ice-send-btn llm-disabled-control${thinking ? ' is-thinking' : ''}`}
            data-testid="chat-send-btn" aria-label="Отправить" disabled={llmBlocked || !draft.trim()}
            title={llmHint || 'Отправить (Enter)'}
          >
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </div>
  );
}
