import { memo } from 'react';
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

/** Renders a compact parent message reply quote or missing-parent prompt without nested buttons. */
export const ReplyQuote = memo(function ReplyQuote({
  quote, hasMoreBefore = false, loadingMore = false, onJumpToMessage, onLoadMore,
}: ReplyQuoteProps) {
  const excerpt = typeof quote.excerpt === 'string' ? quote.excerpt.trim().slice(0, EXCERPT_LIMIT) : '';
  const rawAuthor = typeof quote.author === 'string' ? quote.author.trim() : '';
  const author = rawAuthor ? displayAuthorLabel(rawAuthor) : (quote.missing ? '' : 'Участник');
  const targetId = typeof quote.targetId === 'string' ? quote.targetId.trim() : '';
  const body = (
    <>
      {author ? <span className="reply-quote__author">{author}</span> : null}
      {excerpt ? <span className="reply-quote__excerpt">{excerpt}</span> : null}
    </>
  );

  if (quote.missing) {
    return (
      <div className="reply-quote reply-quote--missing" data-testid="reply-quote" data-missing="true" data-target-id={targetId || undefined}>
        {body}
        {hasMoreBefore ? (
          <span className="reply-quote__missing">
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
      onClick={(e) => { e.stopPropagation(); if (targetId) onJumpToMessage?.(targetId); }}
    >
      {body}
    </button>
  );
});
