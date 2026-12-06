import { useEffect, useId, useRef, useState } from 'react';
import {
  clearChatSession, compactChatSession, fetchChatSession, sendChatMessageAsync,
  type ChatActiveTurn, type ChatMessage, type ChatScopeKind, type ChatSession, type ChatTurnStep,
} from '../api/batch2';
import { subscribeEvents } from '../api/client';
import { formatLlmReason } from '../lib/statusLabels';
import { ChatMessageItem, ChatRichText } from './chat/ChatMessageItem';
import IceChatComposer from './chat/IceChatComposer';
import ThreadChatSteps from './chat/ThreadChatSteps';
import { DotMenu } from './menu/DotMenu';
import { LlmTokenButton } from './settings/LlmTokenModal';

export interface ThreadChatPanelProps {
  defaultOpen?: boolean;
  scopeKind: ChatScopeKind;
  scopeId: string | null;
  channelId?: string | null;
  scopeLabel?: string | null;
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
  onOpenSettings?: () => void;
  onSelectThread?: (threadId: string) => void;
  onNotice?: (message: string) => void;
}

const SCOPE_LABELS: Record<ChatScopeKind, string> = {
  thread: 'Чат с моделью', dm: 'Чат с моделью по диалогу',
  channel: 'Чат с моделью по каналу', global: 'Чат с моделью по workspace',
};
const QUICK_PROMPTS = ['Кратко суть треда', 'Задачи и ответственные', 'Черновик ответа'] as const;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function appendUnique(prev: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const seen = new Set(prev.map((m) => `${m.generation}:${m.seq}:${m.id}`));
  return [...prev, ...incoming.filter((m) => !seen.has(`${m.generation}:${m.seq}:${m.id}`))];
}

function sameStep(a: ChatTurnStep, b: ChatTurnStep): boolean {
  if (a.id != null || b.id != null) return a.id === b.id;
  return a.step === b.step && a.type === b.type && a.tool === b.tool && a.name === b.name
    && a.error?.code === b.error?.code && a.error?.message === b.error?.message;
}

function mergeTurn(previous: ChatActiveTurn | null, incoming: ChatActiveTurn): ChatActiveTurn {
  if (!previous || previous.turn_id !== incoming.turn_id) return incoming;
  const steps = [...incoming.steps];
  for (const step of previous.steps) {
    if (!steps.some((item) => sameStep(item, step))) steps.push(step);
  }
  // Запоздалый GET не должен возвращать завершённый ход в состояние running.
  return {
    ...incoming,
    steps,
    status: previous.status !== 'running' ? previous.status : incoming.status,
    error: incoming.error ?? previous.error,
  };
}

export default function ThreadChatPanel({
  defaultOpen = false, scopeKind, scopeId: rawScopeId, channelId = null, scopeLabel = null,
  llmAvailable = true, llmStatusReason = null, onOpenSettings, onSelectThread, onNotice,
}: ThreadChatPanelProps) {
  const scopeId = rawScopeId ?? (scopeKind === 'global' ? 'workspace' : null);
  const [open, setOpen] = useState(() => defaultOpen || (typeof window === 'undefined' ? true : window.innerHeight >= 640));
  const [activeTurn, setActiveTurn] = useState<ChatActiveTurn | null>(null);
  useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);

  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [summaryText, setSummaryText] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyId = useId();
  const messagesRef = useRef<HTMLDivElement>(null);

  const scopeKey = scopeId ? `${scopeKind}:${scopeId}` : '';
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const sessionIdRef = useRef(session?.session_id);
  sessionIdRef.current = session?.session_id;
  const activeTurnRef = useRef(activeTurn);
  activeTurnRef.current = activeTurn;

  useEffect(() => {
    setActiveTurn(null); setSession(null); setMessages([]); setSummaryText(''); setError(null); setBusy(false);
    if (!scopeId) return;
    let cancelled = false;
    void fetchChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {})
      .then((res) => {
        if (cancelled || scopeKeyRef.current !== scopeKey) return;
        setActiveTurn(res.active_turn ?? null);
        setSession(res.session);
        setMessages(Array.isArray(res.messages) ? res.messages : []);
        setSummaryText(res.summary_text || res.session?.summary_text || '');
      })
      .catch((e) => { if (!cancelled && scopeKeyRef.current === scopeKey) setError(errMsg(e)); });
    return () => { cancelled = true; };
  }, [scopeKind, scopeId, channelId, scopeKey]);

  useEffect(() => {
    if (!scopeId) return;
    let alive = true;
    const off = subscribeEvents((event) => {
      if (!alive) return;
      const ev = event as { type?: string; session_id?: string; turn_id?: string; step?: ChatTurnStep };
      if (ev.type !== 'chat.updated' || !ev.step || ev.session_id !== sessionIdRef.current) return;
      if (activeTurnRef.current && ev.turn_id !== activeTurnRef.current.turn_id) return;
      const step = ev.step;
      setActiveTurn((previous) => {
        if (!previous || previous.turn_id !== ev.turn_id) return previous;
        const steps = previous.steps.some((item) => sameStep(item, step)) ? previous.steps : [...previous.steps, step];
        return {
          ...previous,
          steps,
          status: step.type === 'done' || step.type === 'error' ? step.type : previous.status,
          error: step.error ?? previous.error,
        };
      });
      if (step.type === 'done' || step.type === 'error') {
        void fetchChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {}).then((res) => {
          if (!alive || scopeKeyRef.current !== scopeKey) return;
          setMessages(res.messages ?? []);
          setSession(res.session);
          setActiveTurn(res.active_turn ?? null);
        }).catch((err) => { if (alive) setError(errMsg(err)); });
      }
    });
    return () => { alive = false; off(); };
    // Подписка снимается при смене контекста и размонтировании.
  }, [scopeKind, scopeId, channelId, scopeKey]);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeTurn?.steps.length, activeTurn?.status]);

  const offlineReason = !llmAvailable && llmStatusReason ? formatLlmReason(llmStatusReason, '') : '';
  const llmHint = !llmAvailable ? (offlineReason || 'LLM недоступен — отправка и компактизация отключены') : undefined;
  const llmBlocked = !llmAvailable || busy || activeTurn?.status === 'running' || !scopeId;
  const showEmptyOffline = !llmAvailable && messages.length === 0 && !activeTurn;

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { if (scopeKeyRef.current === scopeKey) setError(errMsg(e)); }
    finally { if (scopeKeyRef.current === scopeKey) setBusy(false); }
  };

  const sendText = (rawText: string, clearDraft = false) => {
    const text = rawText.trim();
    if (!text || llmBlocked || !scopeId) return;
    void runAction(async () => {
      const res = await sendChatMessageAsync(scopeKind, scopeId, {
        text,
        channel_id: channelId || undefined,
        expected_generation: session?.generation,
      });
      if (scopeKeyRef.current !== scopeKey) return;
      if (res.session) setSession(res.session);
      if (res.user_message) setMessages((p) => appendUnique(p, [res.user_message!]));
      if (res.active_turn) setActiveTurn((previous) => mergeTurn(previous, res.active_turn));
      if (clearDraft) setDraft('');
      // Сверка закрывает окно между ответом POST и подключением обработчика SSE.
      const current = await fetchChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {});
      if (scopeKeyRef.current !== scopeKey) return;
      setMessages((previous) => appendUnique(previous, current.messages ?? []));
      setActiveTurn((previous) => (current.active_turn
        ? mergeTurn(previous, current.active_turn)
        : previous && previous.status !== 'running' ? previous : null));
    });
  };

  const onClear = () => scopeId && !busy && activeTurn?.status !== 'running' && void runAction(async () => {
    const res = await clearChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {});
    if (scopeKeyRef.current === scopeKey) {
      setSession(res.session ?? res);
      setMessages([]);
      setSummaryText('');
      setActiveTurn(null);
    }
  });

  const onCompact = () => scopeId && !llmBlocked && void runAction(async () => {
    const res = await compactChatSession(scopeKind, scopeId, {
      channel_id: channelId || undefined,
      expected_generation: session?.generation,
    });
    if (scopeKeyRef.current === scopeKey) {
      setSession(res.session ?? res);
      setSummaryText(res.summary_text || res.session?.summary_text || '');
    }
  });

  return (
    <section
      className={`thread-chat-panel settings-accordion${defaultOpen ? ' is-tab-mode' : ''}`}
      data-testid="thread-chat-panel"
      data-llm-available={llmAvailable}
      aria-label="Чат по контексту"
    >
      <div className="settings-accordion__head ice-chat-head">
        <button
          type="button"
          className="settings-accordion__toggle"
          data-testid="thread-chat-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>{' '}
          <span className="ice-chat-head__kind">{SCOPE_LABELS[scopeKind]}</span>
          {scopeKind !== 'thread' && scopeLabel && <span className="muted-text ice-chat-head__scope" data-testid="chat-scope-label" title={scopeLabel}>{scopeLabel}</span>}
        </button>
        {scopeId && (
          <DotMenu
            items={[
              { id: 'thread-clear', label: 'Очистить', disabled: busy || activeTurn?.status === 'running', onSelect: onClear },
              { id: 'thread-compact', label: 'Компактизация', disabled: llmBlocked, reason: llmHint || undefined, onSelect: onCompact },
            ]}
            label="Действия с чатом"
            testId="thread-chat-menu"
            menuTestId="thread-chat-menu-surface"
          />
        )}
      </div>
      <div id={bodyId} className="settings-accordion__body" hidden={!open}>
        {!scopeId ? <p className="empty">Выберите тред или диалог для чата</p> : (
          <div className="ice-chat-shell">
            {((!showEmptyOffline && llmHint) || error || summaryText) && (
              <div className="ice-chat-notices">
                {!showEmptyOffline && llmHint && (
                  <p className="muted-text ice-llm-hint" data-testid="chat-llm-hint">
                    {llmHint}
                    {onOpenSettings && <>{' '}<button type="button" className="ice-inline-link" data-testid="chat-open-settings" onClick={onOpenSettings}>Открыть настройки</button></>}
                  </p>
                )}
                {error && <p role="alert" className="error ice-chat-error" data-testid="chat-error">{error}</p>}
                {summaryText && (
                  <details className="passport-block ice-summary" data-testid="chat-summary" open>
                    <summary className="caption">Сводка истории</summary>
                    <ChatRichText text={summaryText} onSelectThread={onSelectThread} onNotice={onNotice} />
                  </details>
                )}
              </div>
            )}
            <div ref={messagesRef} className="thread-chat-messages" data-testid="chat-messages">
              {messages.length === 0 && !activeTurn ? (
                <div className={`ice-empty-state${llmAvailable ? '' : ' ice-empty-state--offline'}`} data-testid="chat-empty-state">
                  <span className="ice-empty-state__icon" aria-hidden="true">✦</span>
                  {!llmAvailable ? (
                    <div className="ice-offline-block" data-testid="chat-offline-state">
                      <p className="empty ice-empty-state__title">{offlineReason ? `Чат с моделью отключён — ${offlineReason}` : 'Чат с моделью отключён — подключите LLM в настройках'}</p>
                      {onOpenSettings ? <button type="button" className="ice-inline-link" data-testid="chat-open-settings" onClick={onOpenSettings}>Открыть настройки</button> : <LlmTokenButton available={llmAvailable} reason={llmStatusReason} />}
                    </div>
                  ) : (
                    <>
                      <p className="empty ice-empty-state__title">Сообщений пока нет</p>
                      <p className="ice-empty-state__sub">Выберите быстрый запрос или спросите модель:</p>
                      <div className="ice-quick-prompts" data-testid="chat-quick-prompts">
                        {QUICK_PROMPTS.map((prompt) => (
                          <button key={prompt} type="button" className="ice-prompt-chip llm-disabled-control" disabled={llmBlocked} onClick={() => sendText(prompt)}>
                            {prompt}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                messages.map((m) => (
                  <ChatMessageItem
                    key={`${m.generation}-${m.seq}-${m.id}`}
                    message={m}
                    onSelectThread={onSelectThread}
                    onNotice={onNotice}
                  />
                ))
              )}
              {activeTurn && <ThreadChatSteps steps={activeTurn.steps} running={activeTurn.status === 'running'} />}
            </div>
            <IceChatComposer
              draft={draft}
              onDraftChange={setDraft}
              onSubmit={() => sendText(draft, true)}
              onClear={onClear}
              onCompact={onCompact}
              llmAvailable={llmAvailable}
              llmBlocked={llmBlocked}
              llmHint={llmHint}
              busy={busy}
              thinking={activeTurn?.status === 'running'}
            />
          </div>
        )}
      </div>
    </section>
  );
}
