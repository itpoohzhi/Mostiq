// AD-005 (REQ-05) & UX v4 (#3): ссылки, #/~каналы и @упоминания строго React-узлами вне <pre>/<code>.
import { memo, useMemo, type MouseEvent, type ReactNode } from 'react';
import type { MentionInteraction } from '../../api/types';
import { buildMentionIndex, type MentionIndex } from '../../lib/mentionFormat';
import { parseMessageSegments, type MessageSegment } from '../../lib/messageFormat';
import { tokenizeRichMessage, type RichTextToken } from '../../lib/messageRichTokens';
import { openSafeExternalDetailed } from '../menu/menuActions';
import { MentionChip } from './MentionChip';

export type { MessageSegment, MessageSegmentKind } from '../../lib/messageFormat';

export interface MessageBodyProps {
  text: string;
  className?: string;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

interface TextRenderCtx {
  className: string;
  mentionContext?: MentionInteraction;
  knownSlugs?: ReadonlySet<string>;
  onNotice?: (message: string) => void;
}

function handleRichLinkClick(
  token: Extract<RichTextToken, { kind: 'link' }>,
  ctx: TextRenderCtx,
  event: MouseEvent<HTMLAnchorElement>,
) {
  event.preventDefault();
  if (!event.metaKey && !event.ctrlKey) {
    if (token.mmPostId && ctx.mentionContext?.onOpenPostLink) {
      ctx.mentionContext.onOpenPostLink(token.mmPostId, token.href);
      return;
    }
    if (token.mmChannelSlug && ctx.mentionContext?.onOpenChannel) {
      ctx.mentionContext.onOpenChannel(token.mmChannelSlug);
      return;
    }
  }
  void openSafeExternalDetailed(token.href).then((res) => {
    if (!res.ok) ctx.onNotice?.('Не удалось открыть ссылку безопасно');
  });
}

function renderToken(token: RichTextToken, i: number, ctx: TextRenderCtx): ReactNode {
  if (token.kind === 'text' || token.kind === 'code') return token.text;
  if (token.kind === 'blocked') {
    return (
      <span key={i} className="passport-link-blocked" title="Ссылка заблокирована политикой безопасности">
        {token.text}
      </span>
    );
  }
  if (token.kind === 'link') {
    return (
      <a
        key={i}
        href={token.href}
        rel="noopener noreferrer"
        className="msg-inline-link"
        data-testid={token.mmPostId ? 'msg-thread-link' : token.mmChannelSlug ? 'msg-channel-link' : 'msg-external-link'}
        onClick={(e) => handleRichLinkClick(token, ctx, e)}
      >
        {token.text}
      </a>
    );
  }
  if (token.kind === 'channel') {
    return (
      <button
        key={i}
        type="button"
        className="channel-mention-chip"
        data-testid="channel-mention-chip"
        onClick={() => ctx.mentionContext?.onOpenChannel?.(token.slug)}
      >
        {token.text}
      </button>
    );
  }
  if (!ctx.mentionContext) return token.text;
  return (
    <MentionChip
      key={i}
      text={token.text}
      query={token.query}
      matches={token.matches}
      context={ctx.mentionContext}
      onNotice={ctx.onNotice}
    />
  );
}

function renderTextSegment(text: string, key: number, ctx: TextRenderCtx, index: MentionIndex | null): ReactNode {
  const tokens = tokenizeRichMessage(text, index, ctx.knownSlugs);
  const hasInteractive = tokens.some((t) => t.kind === 'mention' || t.kind === 'link' || t.kind === 'blocked' || t.kind === 'channel');
  if (!hasInteractive) return <p key={key} className={ctx.className}>{text}</p>;
  return <p key={key} className={ctx.className}>{tokens.map((token, i) => renderToken(token, i, ctx))}</p>;
}

function renderSegment(segment: MessageSegment, key: number, ctx: TextRenderCtx, index: MentionIndex | null): ReactNode {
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
  const ctx: TextRenderCtx = { className: textClassName, mentionContext, knownSlugs, onNotice };

  if (segments.length === 1 && segments[0].kind === 'text') {
    return renderTextSegment(segments[0].text, 0, ctx, index);
  }
  return <div className="message-body">{segments.map((seg, i) => renderSegment(seg, i, ctx, index))}</div>;
});
