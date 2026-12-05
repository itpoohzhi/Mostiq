import { memo, type CSSProperties } from 'react';
import type { MentionInteraction, MessageAttachment } from '../../api/types';
import { useProxyIcon } from '../../hooks/useAvatar';
import { MessageBody } from './MessageBody';

export interface MessageAttachmentsProps {
  attachments?: MessageAttachment[] | null;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function resolveAccentColor(raw?: string | null): string {
  const color = (raw ?? '').trim().toLowerCase();
  if (color === 'good' || color === 'warning' || color === 'danger') return `var(--att-${color})`;
  if (HEX_COLOR_RE.test(color)) return color;
  return 'var(--att-default)';
}

type AttachmentWithFallback = MessageAttachment & { fallback?: string };

/** Вложение без title/text/fields/footer/pretext/fallback не рендерится (ux-contracts §7.2). */
export function isEmptyAttachment(att: AttachmentWithFallback): boolean {
  return !att.title && !att.text && !att.footer && !att.pretext && !att.fallback && !(att.fields && att.fields.length);
}

/** Единый фильтр видимых вложений: им пользуются и рендер, и проверка пустого поста. */
export function getVisibleAttachments(attachments?: MessageAttachment[] | null): MessageAttachment[] {
  return (attachments ?? []).filter((att) => !isEmptyAttachment(att));
}

export function hasVisibleAttachments(attachments?: MessageAttachment[] | null): boolean {
  return getVisibleAttachments(attachments).length > 0;
}

function safeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function AttachmentFooter({ footer, footerIcon }: { footer?: string; footerIcon?: string | null }) {
  const icon = useProxyIcon(footerIcon ?? undefined);
  if (!footer && !icon.url) return null;
  return (
    <div className="msg-attachment__footer" data-testid="attachment-footer">
      {icon.url ? (
        <img src={icon.url} alt="" className="msg-attachment__footer-icon" width={16} height={16} referrerPolicy="no-referrer" />
      ) : null}
      {footer ? <span>{footer}</span> : null}
    </div>
  );
}

/** Карточки вложений Mattermost/вебхуков (Grafana, CI, алерты) с цветной полосой и Markdown. */
export const MessageAttachments = memo(function MessageAttachments({
  attachments,
  mentionContext,
  onNotice,
}: MessageAttachmentsProps) {
  const visible = getVisibleAttachments(attachments);
  if (visible.length === 0) return null;

  return (
    <div className="msg-attachments" data-testid="message-attachments">
      {visible.map((att: AttachmentWithFallback, idx) => {
        const accent = resolveAccentColor(att.color);
        const titleHref = safeHttpUrl(att.title_link);
        const authorHref = safeHttpUrl(att.author_link);

        return (
          <div key={idx} className="msg-attachment-wrap">
            {att.pretext ? (
              <div className="msg-attachment__pretext">
                <MessageBody text={att.pretext} mentionContext={mentionContext} onNotice={onNotice} />
              </div>
            ) : null}
            <div
              className="msg-attachment"
              data-testid="message-attachment"
              style={{ '--att-color': accent } as CSSProperties}
            >
              {att.author_name ? (
                <div className="msg-attachment__author">
                  {authorHref ? (
                    <a href={authorHref} target="_blank" rel="noopener noreferrer">
                      <MessageBody text={att.author_name} mentionContext={mentionContext} onNotice={onNotice} />
                    </a>
                  ) : <MessageBody text={att.author_name} mentionContext={mentionContext} onNotice={onNotice} />}
                </div>
              ) : null}
              {att.title ? (
                <div className="msg-attachment__title">
                  {titleHref ? (
                    <a href={titleHref} target="_blank" rel="noopener noreferrer">
                      <MessageBody text={att.title} mentionContext={mentionContext} onNotice={onNotice} />
                    </a>
                  ) : <MessageBody text={att.title} mentionContext={mentionContext} onNotice={onNotice} />}
                </div>
              ) : null}
              {att.text ? (
                <div className="msg-attachment__text">
                  <MessageBody text={att.text} mentionContext={mentionContext} onNotice={onNotice} />
                </div>
              ) : (!att.pretext && !att.title && !(att.fields && att.fields.length) && att.fallback ? (
                <div className="msg-attachment__text">
                  <MessageBody text={att.fallback ?? ''} mentionContext={mentionContext} onNotice={onNotice} />
                </div>
              ) : null)}
              {att.fields && att.fields.length > 0 ? (
                <div className="msg-attachment__fields">
                  {att.fields.map((f, fIdx) => (
                    <div
                      key={fIdx}
                      className={f.short ? 'msg-attachment__field msg-attachment__field--short' : 'msg-attachment__field msg-attachment__field--full'}
                    >
                      {f.title ? <div className="msg-attachment__field-title"><MessageBody text={f.title} mentionContext={mentionContext} onNotice={onNotice} /></div> : null}
                      {f.value ? (
                        <div className="msg-attachment__field-value">
                          <MessageBody text={f.value} mentionContext={mentionContext} onNotice={onNotice} />
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
              <AttachmentFooter footer={att.footer} footerIcon={att.footer_icon} />
            </div>
          </div>
        );
      })}
    </div>
  );
});

export default MessageAttachments;
