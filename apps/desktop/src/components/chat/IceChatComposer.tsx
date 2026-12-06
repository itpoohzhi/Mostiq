import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { LlmModelInfo } from '../../api/realtimeTypes';
import { fetchLlmModels, fetchLlmSettings, updateLlmSettings } from '../../api/settings';
import { useAutoGrow } from '../composer/useAutoGrow';
import { useFixedPopoverPosition } from '../../hooks/useFixedPopoverPosition';

// Полный хвост имени без искусственной обрезки: ширину ограничивает CSS (text-overflow: ellipsis).
function shortModelName(modelId: string, models: readonly LlmModelInfo[]): string {
  if (!modelId) return 'Модель';
  const label = (models.find((m) => m.id === modelId)?.name || modelId).trim();
  const tail = label.includes('/') ? label.slice(label.lastIndexOf('/') + 1) : label;
  return tail;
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
  const composerRef = useRef<HTMLFormElement>(null);
  const modelBtnRef = useRef<HTMLButtonElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [models, setModels] = useState<LlmModelInfo[]>([]);
  const [activeModel, setActiveModel] = useState('');
  const [modelBusy, setModelBusy] = useState(false);

  useAutoGrow(textareaRef, draft);
  // Меню моделей живёт в портале: позиционируем fixed по кнопке и правому краю композера.
  const modelMenuStyle = useFixedPopoverPosition(modelOpen, modelBtnRef, composerRef);

  useEffect(() => {
    let alive = true;
    // UX-v20 REQ-05: LLM недоступен/выключен — каталог моделей (исходящий /models) не запрашиваем; сохранённая модель берётся из настроек.
    const catalogRequest = llmAvailable ? fetchLlmModels().catch(() => null) : Promise.resolve(null);
    void Promise.all([catalogRequest, fetchLlmSettings().catch(() => null)])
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

  // Клик вне дока И вне портала меню закрывает поповеры; Escape работает из любой точки.
  useEffect(() => {
    if (!actionsOpen && !modelOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (dockRef.current?.contains(target) || modelMenuRef.current?.contains(target)) return;
      setActionsOpen(false); setModelOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setActionsOpen(false); setModelOpen(false); }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [actionsOpen, modelOpen]);

  const handleFormSubmit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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
      <form ref={composerRef} className="ice-composer" onSubmit={handleFormSubmit}>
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
                ref={modelBtnRef} type="button" className="ice-model-btn" data-testid="chat-model-selector"
                aria-label="Выбор модели LLM" aria-haspopup="listbox" aria-expanded={modelOpen}
                disabled={!llmAvailable || modelBusy || models.length === 0} title={activeModel || 'Модель LLM'}
                onClick={() => { setActionsOpen(false); setModelOpen((v) => !v); }}
              >
                <span className="ice-sparkle" aria-hidden="true">✦</span>
                <span className="ice-model-btn__label">{shortModelName(activeModel, models)}</span>
              </button>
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
      {modelOpen && models.length > 0 && createPortal(
        <div ref={modelMenuRef} className="ice-popover ice-popover--models" role="listbox"
          data-testid="chat-model-menu" style={modelMenuStyle ?? undefined}>
          {models.map((m) => (
            <button key={m.id} type="button" role="option" className="ice-popover__item"
              data-testid={`chat-model-option-${m.id}`} aria-selected={m.id === activeModel}
              title={m.id} onClick={() => selectModel(m.id)}>
              {m.name || m.id}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
