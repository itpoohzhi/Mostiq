import { memo } from 'react';
import { parseMessageSegments, type MessageSegment } from '../../lib/messageFormat';

export type { MessageSegment, MessageSegmentKind } from '../../lib/messageFormat';

export interface MessageBodyProps {
  text: string;
  className?: string;
}

function renderSegment(segment: MessageSegment, key: number, textClassName: string) {
  if (segment.kind === 'code' || segment.kind === 'json') {
    const lang = segment.lang ?? (segment.kind === 'json' ? 'json' : undefined);
    return (
      <pre key={key} className="msg-code" data-kind={segment.kind} data-lang={lang}>
        <code>{segment.text}</code>
      </pre>
    );
  }
  return <p key={key} className={textClassName}>{segment.text}</p>;
}

/** Renders message body segments strictly via React text nodes (zero HTML injection). */
export const MessageBody = memo(function MessageBody({ text, className }: MessageBodyProps) {
  const textClassName = className ? `message-text ${className}` : 'message-text';
  const segments = parseMessageSegments(text);

  if (segments.length === 1 && segments[0].kind === 'text') {
    return <p className={textClassName}>{segments[0].text}</p>;
  }

  return (
    <div className="message-body">
      {segments.map((segment, index) => renderSegment(segment, index, textClassName))}
    </div>
  );
});
