import { memo, type CSSProperties } from 'react';
import { displayAuthorLabel } from '../../lib/displayLabel';
import type { ReplyQuote as ReplyQuoteData } from '../../lib/replyQuote';

export type { ReplyQuoteData };

export interface ReplyQuoteProps {
  quote: ReplyQuoteData;
  hasMoreBefore?: boolean;
  loadingMore?: boolean;
  onJumpToMessage?: (targetId: string) => void;
  onLoadMore?: () => void;
}

const EXCERPT_LIMIT = 160;
const QUOTE_STYLE: CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px',
  width: '100%', minHeight: 'unset', marginBottom: 'var(--space-1)',
  padding: 'var(--space-1) var(--space-2)', border: 'none',
  borderLeft: '3px solid var(--accent-bar)', borderRadius: 'var(--radius-control)',
  background: 'var(--surface-secondary)', color: 'var(--text-secondary)',
  fontSize: '12px', fontWeight: 400, textAlign: 'left',
};
const AUTHOR_STYLE: CSSProperties = { fontWeight: 600, color: 'var(--text-primary)' };
const EXCERPT_STYLE: CSSProperties = { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const HINT_ROW_STYLE: CSSProperties = { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' };

/** Renders a parent message reply quote or missing-parent prompt without nested buttons. */
export const ReplyQuote = memo(function ReplyQuote({
  quote, hasMoreBefore = false, loadingMore = false, onJumpToMessage, onLoadMore,
}: ReplyQuoteProps) {
  const excerpt = typeof quote.excerpt === 'string' ? quote.excerpt.trim().slice(0, EXCERPT_LIMIT) : '';
  const rawAuthor = typeof quote.author === 'string' ? quote.author.trim() : '';
  const author = rawAuthor ? displayAuthorLabel(rawAuthor) : (quote.missing ? '' : 'Участник');
  const targetId = typeof quote.targetId === 'string' ? quote.targetId.trim() : '';

  if (quote.missing) {
    return (
      <div className="reply-quote reply-quote--missing" data-testid="reply-quote" data-missing="true" data-target-id={targetId || undefined} style={QUOTE_STYLE}>
        {author ? <span className="reply-quote__author" style={AUTHOR_STYLE}>{author}</span> : null}
        {excerpt ? <span className="reply-quote__excerpt" style={EXCERPT_STYLE}>{excerpt}</span> : null}
        {hasMoreBefore ? (
          <span className="reply-quote__missing" style={HINT_ROW_STYLE}>
            <span className="reply-quote__hint">Родитель выше в треде</span>
            <button type="button" className="btn-compact reply-quote__load" data-testid="reply-quote-load-more" disabled={loadingMore || !onLoadMore} onClick={(e) => { e.stopPropagation(); onLoadMore?.(); }}>
              {loadingMore ? 'Загрузка…' : 'Загрузить предыдущие'}
            </button>
          </span>
        ) : (!author && !excerpt ? <span className="reply-quote__hint">Исходное сообщение недоступно</span> : null)}
      </div>
    );
  }

  return (
    <button
      type="button" className="reply-quote" data-testid="reply-quote" data-missing="false" data-target-id={targetId || undefined}
      disabled={!targetId || !onJumpToMessage} aria-label={`Перейти к цитируемому сообщению${author ? ` от ${author}` : ''}`}
      style={QUOTE_STYLE} onClick={(e) => { e.stopPropagation(); if (targetId) onJumpToMessage?.(targetId); }}
    >
      {author ? <span className="reply-quote__author" style={AUTHOR_STYLE}>{author}</span> : null}
      {excerpt ? <span className="reply-quote__excerpt" style={EXCERPT_STYLE}>{excerpt}</span> : null}
    </button>
  );
});
