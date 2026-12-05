import { LlmTokenButton } from './settings/LlmTokenModal';
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import {
  clearChatSession, compactChatSession, fetchChatSession, sendChatMessage,
  type ChatMessage, type ChatScopeKind, type ChatSession,
} from '../api/batch2';
import { formatLlmReason } from '../lib/statusLabels';
import { parseInlineMarkdown } from '../lib/markdownInline';
import { tokenizeUrlSegments } from '../lib/urlSegments';
import { InlineNodes } from './feed/InlineNodes';
import { openSafeExternalDetailed } from './menu/menuActions';
import { DotMenu } from './menu/DotMenu';

export interface ThreadChatPanelProps {
  scopeKind: ChatScopeKind; scopeId: string | null; channelId?: string | null;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  onSelectThread?: (threadId: string) => void; onNotice?: (message: string) => void;
}

const THREAD_REF_RE = /(?:thread_id\s*[:=]\s*|thread[:/])([A-Za-z0-9_-]{2,64})/gi;
const ROLE_LABELS: Readonly<Record<string, string>> = { user: 'Вы', assistant: 'Ассистент', system: 'Система', tool: 'Инструмент' };
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function renderThreadRefs(text: string, prefix: string, onSelectThread?: (id: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(THREAD_REF_RE)) {
    const start = m.index ?? 0;
    if (start > last) {
      out.push(<InlineNodes key={`${prefix}-t-${last}`} nodes={parseInlineMarkdown(text.slice(last, start), null)} interactive={false} keyPrefix={`${prefix}t${last}`} />);
    }
    out.push(
      <button key={`${prefix}-r-${start}`} type="button" className="passport-link" data-testid="chat-thread-link"
        data-thread-id={m[1]} onClick={() => onSelectThread?.(m[1])}>{m[0]}</button>,
    );
    last = start + m[0].length;
  }
  if (last < text.length) {
    out.push(<InlineNodes key={`${prefix}-e-${last}`} nodes={parseInlineMarkdown(text.slice(last), null)} interactive={false} keyPrefix={`${prefix}e${last}`} />);
  }
  return out;
}

function ChatText({ text, onSelectThread, onNotice }: { text: string; onSelectThread?: (id: string) => void; onNotice?: (msg: string) => void }) {
  const onLink = (href: string, e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    void openSafeExternalDetailed(href).then((r) => { if (!r.ok) onNotice?.('Не удалось открыть ссылку безопасно'); });
  };
  return <>{tokenizeUrlSegments(text).map((seg, i) => seg.kind === 'link'
    ? <a key={`u-${i}`} href={seg.href} rel="noopener noreferrer" className="passport-link" data-testid="chat-permalink" onClick={(e) => onLink(seg.href, e)}>{seg.text}</a>
    : seg.kind === 'blocked'
      ? <span key={`b-${i}`} className="passport-link-blocked" title="Ссылка заблокирована политикой безопасности">{seg.text}</span>
      : <span key={`x-${i}`}>{renderThreadRefs(seg.text, `s${i}`, onSelectThread)}</span>)}</>;
}

function appendUnique(prev: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const seen = new Set(prev.map((m) => `${m.generation}:${m.seq}:${m.id}`));
  return [...prev, ...incoming.filter((m) => !seen.has(`${m.generation}:${m.seq}:${m.id}`))];
}

export default function ThreadChatPanel({
  scopeKind, scopeId, channelId = null, llmAvailable = true, llmStatusReason = null, onSelectThread, onNotice,
}: ThreadChatPanelProps) {
  const [open, setOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerHeight >= 640));
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [summaryText, setSummaryText] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyId = useId();
  const scopeKey = scopeId ? `${scopeKind}:${scopeId}` : '';
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  useEffect(() => {
    setSession(null); setMessages([]); setSummaryText(''); setError(null); setBusy(false);
    if (!scopeId) return;
    let cancelled = false;
    void fetchChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {})
      .then((res) => {
        if (cancelled || scopeKeyRef.current !== scopeKey) return;
        setSession(res.session); setMessages(Array.isArray(res.messages) ? res.messages : []);
        setSummaryText(res.summary_text || res.session?.summary_text || '');
      })
      .catch((e) => { if (!cancelled && scopeKeyRef.current === scopeKey) setError(errMsg(e)); });
    return () => { cancelled = true; };
  }, [scopeKind, scopeId, channelId, scopeKey]);

  const llmHint = !llmAvailable ? formatLlmReason(llmStatusReason, 'LLM недоступен — отправка и компактизация отключены') : undefined;
  const llmBlocked = !llmAvailable || busy || !scopeId;

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { if (scopeKeyRef.current === scopeKey) setError(errMsg(e)); }
    finally { if (scopeKeyRef.current === scopeKey) setBusy(false); }
  };
  const onSend = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || llmBlocked || !scopeId) return;
    void runAction(async () => {
      const res = await sendChatMessage(scopeKind, scopeId, { text, channel_id: channelId || undefined, expected_generation: session?.generation });
      if (scopeKeyRef.current !== scopeKey) return;
      setSession(res.session); setMessages((p) => appendUnique(p, [res.user_message, res.assistant_message].filter(Boolean))); setDraft('');
    });
  };
  const onClear = () => scopeId && !busy && void runAction(async () => {
    const res = await clearChatSession(scopeKind, scopeId, channelId ? { channel_id: channelId } : {});
    if (scopeKeyRef.current === scopeKey) { setSession(res.session ?? res); setMessages([]); setSummaryText(''); }
  });
  const onCompact = () => scopeId && !llmBlocked && void runAction(async () => {
    const res = await compactChatSession(scopeKind, scopeId, { channel_id: channelId || undefined, expected_generation: session?.generation });
    if (scopeKeyRef.current === scopeKey) { setSession(res.session ?? res); setSummaryText(res.summary_text || res.session?.summary_text || ''); }
  });

  return (
    <section className="thread-chat-panel settings-accordion" data-testid="thread-chat-panel" data-llm-available={llmAvailable} aria-label="Чат по контексту">
      <div className="settings-accordion__head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
        <button type="button" className="settings-accordion__toggle" data-testid="thread-chat-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> <span>{scopeKind === 'dm' ? 'Чат с моделью по диалогу' : 'Чат с моделью по треду'}</span>
        </button>
        {scopeId && <DotMenu items={[{ id: 'thread-clear', label: 'Очистить', disabled: busy, onSelect: onClear }, { id: 'thread-compact', label: 'Компактизация', disabled: llmBlocked, reason: llmHint || undefined, onSelect: onCompact }]} label="Действия с чатом" testId="thread-chat-menu" menuTestId="thread-chat-menu-surface" />}
      </div>
      <div id={bodyId} className="settings-accordion__body" hidden={!open}>
        {!scopeId ? <p className="empty">Выберите тред или диалог для чата</p> : (
          <div className="passport-panel">
            <LlmTokenButton available={llmAvailable} reason={llmStatusReason} />
      {llmHint && <p className="muted-text" data-testid="chat-llm-hint">{llmHint}</p>}
            {error && <p role="alert" className="error" data-testid="chat-error">{error}</p>}
            {summaryText && <div className="passport-block" data-testid="chat-summary"><h4 className="caption">Сводка истории</h4><p><ChatText text={summaryText} onSelectThread={onSelectThread} onNotice={onNotice} /></p></div>}
            <div className="passport-panel" data-testid="chat-messages">
              {messages.length === 0 ? <p className="empty">Сообщений пока нет</p> : messages.map((m) => (
                <div key={`${m.generation}-${m.seq}-${m.id}`} className="passport-block" data-testid={`chat-msg-${m.role}`}>
                  <h4 className="caption">{ROLE_LABELS[m.role] ?? m.role}</h4>
                  <p><ChatText text={m.content} onSelectThread={onSelectThread} onNotice={onNotice} /></p>
                </div>
              ))}
            </div>
            <form className="field" onSubmit={onSend}>
              <input type="text" className="llm-disabled-control" data-testid="chat-input" aria-label="Сообщение в чат" placeholder="Спросить по контексту…" value={draft} disabled={llmBlocked} title={llmHint} onChange={(e) => setDraft(e.target.value)} />
              <button type="submit" className="llm-disabled-control" data-testid="chat-send-btn" disabled={llmBlocked || !draft.trim()} title={llmHint}>Отправить</button>
            </form>
          </div>
        )}
      </div>
    </section>
  );
}
