import { memo } from 'react';

export type MessageBodySegment =
  | { kind: 'text'; content: string }
  | { kind: 'code'; content: string; language?: string }
  | { kind: 'json'; content: string };

export interface MessageBodyProps {
  text: string;
  className?: string;
}

/**
 * Splits raw message text into safe renderable segments.
 * Currently emits a single plain-text segment; fenced <pre><code> blocks
 * and JSON formatting plug in here using React text nodes only.
 */
export function splitMessageSegments(text: string): MessageBodySegment[] {
  const content = typeof text === 'string' ? text : '';
  return [{ kind: 'text', content }];
}

function renderSegment(segment: MessageBodySegment, key: number, textClassName: string) {
  if (segment.kind === 'code') {
    return (
      <pre key={key} className="message-code" data-lang={segment.language || undefined}>
        <code>{segment.content}</code>
      </pre>
    );
  }
  if (segment.kind === 'json') {
    return (
      <pre key={key} className="message-code message-json" data-lang="json">
        <code>{segment.content}</code>
      </pre>
    );
  }
  return <p key={key} className={textClassName}>{segment.content}</p>;
}

/** Renders message body content safely via React text nodes (no HTML injection). */
export const MessageBody = memo(function MessageBody({ text, className }: MessageBodyProps) {
  const textClassName = className ? `message-text ${className}` : 'message-text';
  const segments = splitMessageSegments(text);

  if (segments.length === 1 && segments[0].kind === 'text') {
    return <p className={textClassName}>{segments[0].content}</p>;
  }

  return (
    <div className="message-body">
      {segments.map((segment, index) => renderSegment(segment, index, textClassName))}
    </div>
  );
});
