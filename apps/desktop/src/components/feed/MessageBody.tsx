// AD-005 (REQ-05): @упоминания рендерятся ТОЛЬКО внутри <p className="message-text">,
// вне любых <button>-обёрток (MentionChip). code/json не токенизируются; ненайденные
// упоминания остаются обычным текстом. Строго React text nodes: 0 HTML, 0 вызовов к MM.
import { memo, useMemo, type ReactNode } from 'react';
import type { MentionInteraction } from '../../api/types';
import { buildMentionIndex, tokenizeMentionsWithIndex, type MentionIndex } from '../../lib/mentionFormat';
import { parseMessageSegments, type MessageSegment } from '../../lib/messageFormat';
import { MentionChip } from './MentionChip';

export type { MessageSegment, MessageSegmentKind } from '../../lib/messageFormat';

export interface MessageBodyProps {
  text: string;
  className?: string;
  /** Единый DTO интерактива @упоминаний; без него тело — обычный текст. */
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

interface TextRenderCtx {
  className: string;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

function renderTextSegment(text: string, key: number, ctx: TextRenderCtx, index: MentionIndex): ReactNode {
  const context = ctx.mentionContext;
  if (!context) return <p key={key} className={ctx.className}>{text}</p>;
  const tokens = tokenizeMentionsWithIndex(text, index);
  if (!tokens.some((token) => token.kind === 'mention')) {
    return <p key={key} className={ctx.className}>{text}</p>;
  }
  return (
    <p key={key} className={ctx.className}>
      {tokens.map((token, i) => token.kind === 'mention' ? (
        <MentionChip
          key={i}
          text={token.text}
          query={token.query}
          matches={token.matches}
          context={context}
          onNotice={ctx.onNotice}
        />
      ) : token.text)}
    </p>
  );
}

function renderSegment(segment: MessageSegment, key: number, ctx: TextRenderCtx, index: MentionIndex): ReactNode {
  if (segment.kind === 'code' || segment.kind === 'json') {
    const lang = segment.lang ?? (segment.kind === 'json' ? 'json' : undefined);
    return (
      <pre key={key} className="msg-code" data-kind={segment.kind} data-lang={lang}>
        <code>{segment.text}</code>
      </pre>
    );
  }
  return renderTextSegment(segment.text, key, ctx, index);
}

/** Renders message body segments strictly via React text nodes (zero HTML injection). */
export const MessageBody = memo(function MessageBody({ text, className, mentionContext, onNotice }: MessageBodyProps) {
  const textClassName = className ? `message-text ${className}` : 'message-text';
  const segments = parseMessageSegments(text);
  const users = mentionContext?.users;
  const index = useMemo(() => buildMentionIndex(users ?? []), [users]);
  const ctx: TextRenderCtx = { className: textClassName, mentionContext, onNotice };

  if (segments.length === 1 && segments[0].kind === 'text') {
    return renderTextSegment(segments[0].text, 0, ctx, index);
  }

  return (
    <div className="message-body">
      {segments.map((segment, i) => renderSegment(segment, i, ctx, index))}
    </div>
  );
});
