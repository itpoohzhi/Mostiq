import { memo, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  extractPermalinkTargets, fetchPermalinkPreview, useFileThumbnail, usePermalinkCacheEpoch,
  type PermalinkPreviewPost, type PermalinkTarget,
} from '../../api/permalink';
import type { MentionInteraction } from '../../api/types';
import { resolveEmoji } from '../../lib/emojiResolve';
import { Avatar } from '../avatar/Avatar';
import { MessageBody } from './MessageBody';
import { formatTimeMeta } from './messageHeaderModel';
import '../../styles/permalink-preview.css';

function PermalinkImageThumb({ fileId, name }: { fileId: string; name: string }) {
  const url = useFileThumbnail(fileId);
  if (!url) return null;
  return <img src={url} alt={name} className="permalink-preview-card__thumb" data-testid="permalink-preview-thumb" loading="lazy" />;
}

export interface PermalinkPreviewCardProps {
  target: PermalinkTarget;
  epoch: number;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

function isNestedInteractive(target: EventTarget | null, container: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  const hit = target.closest('a,button,input,textarea,select,[role="button"],[role="link"]');
  return Boolean(hit && hit !== container);
}

export const PermalinkPreviewCard = memo(function PermalinkPreviewCard({
  target, epoch, mentionContext, onNotice,
}: PermalinkPreviewCardProps) {
  const [post, setPost] = useState<PermalinkPreviewPost | null>(null);

  useEffect(() => {
    let active = true;
    setPost(null);
    void fetchPermalinkPreview(target.postId).then((res) => { if (active) setPost(res); });
    return () => { active = false; };
  }, [target.postId, epoch]);

  if (!post) return null;

  const authorLabel = post.author_name || post.author_username || 'Неизвестный автор';
  const time = formatTimeMeta(post.create_at);
  const images = post.files.filter((f) => f.is_image);
  const otherFiles = post.files.filter((f) => !f.is_image);
  const fallbackIds = post.files.length === 0 ? post.file_ids : [];
  const channelLabel = post.channel_display_name || post.channel_name || post.channel_id;
  const openPost = () => mentionContext?.onOpenPostLink?.(post.id, target.href);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (isNestedInteractive(event.target, event.currentTarget)) return;
    event.stopPropagation();
    openPost();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.target !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    openPost();
  };

  return (
    <div
      className="permalink-preview-card"
      data-testid="permalink-preview-card"
      data-post-id={post.id}
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <div className="permalink-preview-card__header">
        <span className="permalink-preview-card__author-wrap">
          <Avatar userId={post.user_id} name={authorLabel} size={24} />
          <span className="permalink-preview-card__author">{authorLabel}</span>
        </span>
        {time.short ? (
          <time className="muted-text permalink-preview-card__time tabular-nums" dateTime={time.iso} title={time.full}>
            {time.short}
          </time>
        ) : null}
      </div>

      {post.message ? (
        <div className="permalink-preview-card__body">
          <MessageBody text={post.message} mentionContext={mentionContext} onNotice={onNotice} />
        </div>
      ) : null}

      {images.length > 0 ? (
        <div className="permalink-preview-card__thumbs">
          {images.map((f) => <PermalinkImageThumb key={f.id} fileId={f.id} name={f.name} />)}
        </div>
      ) : null}

      {otherFiles.length > 0 ? (
        <div className="permalink-preview-card__files">
          {otherFiles.map((f) => (
            <span key={f.id} className="permalink-preview-card__file-chip" data-testid="permalink-file-chip">📎 {f.name}</span>
          ))}
        </div>
      ) : null}

      {fallbackIds.length > 0 ? (
        <div className="permalink-preview-card__files">
          <span className="permalink-preview-card__file-chip" data-testid="permalink-file-ids-fallback">
            📎 Вложения: {fallbackIds.length}
          </span>
          <div className="permalink-preview-card__thumbs">
            {fallbackIds.slice(0, 3).map((fid) => <PermalinkImageThumb key={fid} fileId={fid} name="Вложение" />)}
          </div>
        </div>
      ) : null}

      {post.reactions.length > 0 ? (
        <div className="permalink-preview-card__reactions" data-testid="permalink-preview-reactions">
          {post.reactions.map((r) => {
            const resolved = resolveEmoji(r.emoji_name);
            const glyph = resolved?.kind === 'glyph' ? resolved.char : (resolved?.kind === 'badge' ? resolved.text : `:${r.emoji_name}:`);
            return (
              <span key={r.emoji_name} className="permalink-preview-card__reaction">
                <span>{glyph}</span>
                <span className="tabular-nums">{r.count}</span>
              </span>
            );
          })}
        </div>
      ) : null}

      {channelLabel ? (
        <div className="permalink-preview-card__footer">
          <button
            type="button"
            className="permalink-preview-card__channel"
            data-testid="permalink-preview-channel"
            onClick={(event) => {
              event.stopPropagation();
              mentionContext?.onOpenChannel?.(post.channel_id || post.channel_name);
            }}
          >
            Только в ~{channelLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
});

export interface PermalinkPreviewListProps {
  text: string;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

export const PermalinkPreviewList = memo(function PermalinkPreviewList({
  text, mentionContext, onNotice,
}: PermalinkPreviewListProps) {
  const epoch = usePermalinkCacheEpoch();
  const targets = useMemo(() => extractPermalinkTargets(text, 3), [text]);
  if (targets.length === 0) return null;
  return (
    <div className="permalink-preview-list" data-testid="permalink-preview-list">
      {targets.map((t) => (
        <PermalinkPreviewCard key={`${epoch}:${t.postId}`} target={t} epoch={epoch} mentionContext={mentionContext} onNotice={onNotice} />
      ))}
    </div>
  );
});

export default PermalinkPreviewList;
