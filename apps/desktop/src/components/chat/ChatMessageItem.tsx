import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '../../api/chatTypes';
import { parseMarkdownBlocks } from '../../lib/markdownBlocks';
import type { InlineNode } from '../../lib/markdownInline';
import { parseMessageSegments, type MessageSegment } from '../../lib/messageFormat';
import { InlineNodes } from '../feed/InlineNodes';
import { MessageBody } from '../feed/MessageBody';
import { copyToClipboardSafe } from '../menu/menuActions';

const ROLE_LABELS: Readonly<Record<string, string>> = {
  user: 'Вы',
  assistant: 'Ассистент',
  system: 'Система',
  tool: 'Инструмент',
};

const THREAD_REF_SRC = '(?:thread_id\\s*[:=]\\s*|thread[:/])([A-Za-z0-9_-]{2,64})';
const HAS_THREAD_REF_RE = new RegExp(THREAD_REF_SRC, 'i');
const HAS_URL_RE = /https?:\/\//i;

function CopyBtn({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const onCopy = () => {
    void copyToClipboardSafe(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button type="button" className="ice-copy-btn" data-testid={testId} aria-label={label} title={label} onClick={onCopy}>
      {copied ? 'Скопировано' : 'Копировать'}
    </button>
  );
}

function splitThreadRefText(text: string, prefix: string, onSelectThread?: (id: string) => void): ReactNode[] {
  if (!HAS_THREAD_REF_RE.test(text)) return [<Fragment key={`${prefix}-raw`}>{text}</Fragment>];
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(THREAD_REF_SRC, 'gi'))) {
    const start = m.index ?? 0;
    if (start > last) out.push(<Fragment key={`${prefix}-t-${last}`}>{text.slice(last, start)}</Fragment>);
    out.push(
      <button
        key={`${prefix}-r-${start}`}
        type="button"
        className="passport-link ice-thread-ref"
        data-testid="chat-thread-link"
        data-thread-id={m[1]}
        onClick={() => onSelectThread?.(m[1])}
      >
        {m[0]}
      </button>,
    );
    last = start + m[0].length;
  }
  if (last < text.length) out.push(<Fragment key={`${prefix}-e-${last}`}>{text.slice(last)}</Fragment>);
  return out;
}

function renderNodesWithRefs(
  nodes: readonly InlineNode[],
  prefix: string,
  onSelectThread?: (id: string) => void,
  onNotice?: (msg: string) => void,
): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${prefix}-${idx}`;
    if (node.kind === 'text') return <Fragment key={key}>{splitThreadRefText(node.text, key, onSelectThread)}</Fragment>;
    if (node.kind === 'strong') return <strong key={key}>{renderNodesWithRefs(node.children, `${key}b`, onSelectThread, onNotice)}</strong>;
    if (node.kind === 'em') return <em key={key}>{renderNodesWithRefs(node.children, `${key}i`, onSelectThread, onNotice)}</em>;
    if (node.kind === 'strike') return <del key={key}>{renderNodesWithRefs(node.children, `${key}s`, onSelectThread, onNotice)}</del>;
    return <InlineNodes key={key} nodes={[node]} linkClassName="passport-link" linkTestId="chat-permalink" onNotice={onNotice} keyPrefix={key} />;
  });
}

function RichMarkdownSegment({ text, onSelectThread, onNotice }: { text: string; onSelectThread?: (id: string) => void; onNotice?: (msg: string) => void }) {
  if (!HAS_THREAD_REF_RE.test(text) && !HAS_URL_RE.test(text)) {
    return <MessageBody text={text} onNotice={onNotice} />;
  }
  const blocks = parseMarkdownBlocks(text, null);
  if (blocks.length === 0) return <p className="message-text">{text}</p>;
  return (
    <>
      {blocks.map((block, idx) => {
        const key = `cb-${idx}`;
        if (block.kind === 'heading') {
          return (
            <h4 key={key} className={`md-heading md-heading--${Math.min(3, block.level)}`} role="heading" aria-level={Math.min(6, block.level)}>
              {renderNodesWithRefs(block.nodes, key, onSelectThread, onNotice)}
            </h4>
          );
        }
        if (block.kind === 'quote') {
          return (
            <blockquote key={key} className="md-quote">
              {block.lines.map((line, li) => (
                <p key={`${key}-q-${li}`} className="message-text">{renderNodesWithRefs(line, `${key}q${li}`, onSelectThread, onNotice)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.kind === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag key={key} className="md-list">
              {block.items.map((item, li) => (
                <li key={`${key}-l-${li}`}>{renderNodesWithRefs(item, `${key}l${li}`, onSelectThread, onNotice)}</li>
              ))}
            </Tag>
          );
        }
        return <p key={key} className="message-text">{renderNodesWithRefs(block.nodes, key, onSelectThread, onNotice)}</p>;
      })}
    </>
  );
}

function CodeSegment({ segment }: { segment: MessageSegment }) {
  const lang = segment.lang ?? (segment.kind === 'json' ? 'json' : undefined);
  return (
    <div className="ice-code-block" data-testid="chat-code-block">
      <div className="ice-code-block__head">
        <span className="ice-code-block__lang">{lang ?? 'code'}</span>
        <CopyBtn text={segment.text} label="Копировать код" />
      </div>
      <pre className="msg-code" data-kind={segment.kind} data-lang={lang}>
        <code>{segment.text}</code>
      </pre>
    </div>
  );
}

export function ChatRichText({ text, onSelectThread, onNotice }: { text: string; onSelectThread?: (id: string) => void; onNotice?: (msg: string) => void }) {
  const segments = parseMessageSegments(text);
  return (
    <div className="ice-msg__body">
      {segments.map((seg, idx) => (seg.kind === 'code' || seg.kind === 'json'
        ? <CodeSegment key={`seg-${idx}`} segment={seg} />
        : <RichMarkdownSegment key={`seg-${idx}`} text={seg.text} onSelectThread={onSelectThread} onNotice={onNotice} />))}
    </div>
  );
}

export interface ChatMessageItemProps {
  message: ChatMessage;
  onSelectThread?: (threadId: string) => void;
  onNotice?: (message: string) => void;
}

export const ChatMessageItem = memo(function ChatMessageItem({ message, onSelectThread, onNotice }: ChatMessageItemProps) {
  const isAssistant = message.role === 'assistant';
  const roleLabel = ROLE_LABELS[message.role] ?? message.role;
  return (
    <article className={`ice-msg ice-msg--${message.role}`} data-testid={`chat-msg-${message.role}`}>
      <header className="ice-msg__head">
        <span className="ice-msg__role">
          {isAssistant && <span className="ice-sparkle" aria-hidden="true">✦</span>}
          <span>{roleLabel}</span>
        </span>
        {isAssistant && <CopyBtn text={message.content} label="Копировать ответ" testId="chat-msg-copy" />}
      </header>
      <ChatRichText text={message.content} onSelectThread={onSelectThread} onNotice={onNotice} />
    </article>
  );
});
