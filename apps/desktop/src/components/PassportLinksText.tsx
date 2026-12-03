import type { MouseEvent } from 'react';
import type { MentionInteraction } from '../api/types';
import { tokenizeRichMessage } from '../lib/messageRichTokens';
import { openSafeExternalDetailed } from './menu/menuActions';

interface Props {
  text: string;
  onNotice?: (message: string) => void;
  mentionContext?: MentionInteraction;
}

export default function PassportLinksText({ text, onNotice, mentionContext }: Props) {
  const tokens = tokenizeRichMessage(text, null);
  if (tokens.length === 0) return null;

  const handleOpen = (href: string, mmPostId: string | undefined, mmChannelSlug: string | undefined, event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (!event.metaKey && !event.ctrlKey) {
      if (mmPostId && mentionContext?.onOpenPostLink) {
        mentionContext.onOpenPostLink(mmPostId, href);
        return;
      }
      if (mmChannelSlug && mentionContext?.onOpenChannel) {
        mentionContext.onOpenChannel(mmChannelSlug);
        return;
      }
    }
    void openSafeExternalDetailed(href).then((res) => {
      if (!res.ok) onNotice?.('Не удалось открыть ссылку безопасно');
    });
  };

  return (
    <>
      {tokens.map((seg, idx) => {
        if (seg.kind === 'link') {
          return (
            <a
              key={`${idx}-${seg.href}`}
              href={seg.href}
              rel="noopener noreferrer"
              className="passport-link"
              data-testid="passport-external-link"
              onClick={(e) => handleOpen(seg.href, seg.mmPostId, seg.mmChannelSlug, e)}
            >
              {seg.text}
            </a>
          );
        }
        if (seg.kind === 'channel' && mentionContext?.onOpenChannel) {
          return (
            <button
              key={`${idx}-ch`}
              type="button"
              className="channel-mention-chip"
              onClick={() => mentionContext.onOpenChannel?.(seg.slug)}
            >
              {seg.text}
            </button>
          );
        }
        if (seg.kind === 'blocked') {
          return (
            <span
              key={`${idx}-blk`}
              className="passport-link-blocked"
              title="Ссылка заблокирована политикой безопасности"
            >
              {seg.text}
            </span>
          );
        }
        return <span key={`${idx}-txt`}>{seg.text}</span>;
      })}
    </>
  );
}
