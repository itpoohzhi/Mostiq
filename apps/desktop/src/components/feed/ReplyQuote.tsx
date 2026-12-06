import { memo } from 'react';
import { displayAuthorLabel } from '../../lib/displayLabel';
import type { ReplyQuote as ReplyQuoteData } from '../../lib/replyQuote';
import { CompactMarkdown } from './CompactMarkdown';

export type { ReplyQuoteData };

export interface ReplyQuoteProps {
  quote: ReplyQuoteData;
  /** @deprecated UX v5 REQ-02: история догружается автоматически, кнопок в цитате нет. */
  hasMoreBefore?: boolean;
  /** @deprecated UX v5 REQ-02 */
  loadingMore?: boolean;
  onJumpToMessage?: (targetId: string) => void;
  /** @deprecated UX v5 REQ-02 */
  onLoadMore?: () => void;
}

const EXCERPT_LIMIT = 160;

/** Компактная цитата родителя: переход по клику, без кнопок «Загрузить предыдущие». */
export const ReplyQuote = memo(function ReplyQuote({ quote, onJumpToMessage }: ReplyQuoteProps) {
  const excerpt = typeof quote.excerpt === 'string' ? quote.excerpt.trim().slice(0, EXCERPT_LIMIT) : '';
  const rawAuthor = typeof quote.author === 'string' ? quote.author.trim() : '';
  // UX v10 REQ-03: неизвестный автор (пусто, сырой ID, заглушка) — строка автора скрыта, без литералов-заглушек.
  const author = rawAuthor ? displayAuthorLabel(rawAuthor) : '';
  const targetId = typeof quote.targetId === 'string' ? quote.targetId.trim() : '';
  const body = (
    <>
      {author ? <span className="reply-quote__author">{author}</span> : null}
      {excerpt ? <span className="reply-quote__excerpt"><CompactMarkdown text={excerpt} interactive={false} /></span> : null}
    </>
  );

  if (quote.missing) {
    return (
      <div className="reply-quote reply-quote--missing" data-testid="reply-quote" data-missing="true" data-target-id={targetId || undefined}>
        {body}
        {!author && !excerpt ? <span className="reply-quote__hint">Исходное сообщение недоступно</span> : null}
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
