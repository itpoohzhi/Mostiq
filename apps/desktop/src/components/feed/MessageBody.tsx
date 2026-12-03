// AD-005 & UX v6 (REQ-01/REQ-02): полный безопасный Markdown + :emoji: поверх React-узлов вне <pre>/<code>.
import { memo, useMemo } from 'react';
import type { MentionInteraction } from '../../api/types';
import { buildMentionIndex } from '../../lib/mentionFormat';
import { parseMessageSegments } from '../../lib/messageFormat';
import { MarkdownBlocks } from './MarkdownBlocks';

export type { MessageSegment, MessageSegmentKind } from '../../lib/messageFormat';

export interface MessageBodyProps {
  text: string;
  className?: string;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

/** Renders message body segments strictly via React nodes (zero HTML injection). */
export const MessageBody = memo(function MessageBody({ text, className, mentionContext, onNotice }: MessageBodyProps) {
  const textClassName = className ? `message-text ${className}` : 'message-text';
  const segments = parseMessageSegments(text);
  const users = mentionContext?.users;
  const channels = mentionContext?.channels;
  const index = useMemo(() => (mentionContext ? buildMentionIndex(users ?? []) : null), [mentionContext, users]);
  const knownSlugs = useMemo(() => {
    if (!channels?.length) return undefined;
    const s = new Set<string>();
    for (const c of channels) {
      if (c.name) s.add(c.name.toLowerCase());
      if (c.display_name) s.add(c.display_name.toLowerCase());
    }
    return s;
  }, [channels]);

  if (segments.length === 1 && segments[0].kind === 'text') {
    return (
      <MarkdownBlocks
        text={segments[0].text}
        textClassName={textClassName}
        mentionIndex={index}
        knownSlugs={knownSlugs}
        mentionContext={mentionContext}
        onNotice={onNotice}
      />
    );
  }
  return (
    <div className="message-body">
      {segments.map((segment, i) => {
        if (segment.kind === 'code' || segment.kind === 'json') {
          const lang = segment.lang ?? (segment.kind === 'json' ? 'json' : undefined);
          return (
            <pre key={i} className="msg-code" data-kind={segment.kind} data-lang={lang}>
              <code>{segment.text}</code>
            </pre>
          );
        }
        return (
          <MarkdownBlocks
            key={i}
            text={segment.text}
            textClassName={textClassName}
            mentionIndex={index}
            knownSlugs={knownSlugs}
            mentionContext={mentionContext}
            onNotice={onNotice}
          />
        );
      })}
    </div>
  );
});
