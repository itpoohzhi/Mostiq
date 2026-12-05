// REQ-08, ux-contracts §9.3: пустые состояния вкладки «Треды» (тихие, без рамки и фона).
export type ThreadsEmptyReason = 'all' | 'unreads' | 'favorites' | 'query';

export interface ThreadsEmptyStateProps {
  reason: ThreadsEmptyReason;
  query?: string;
  onShowAll?: () => void;
  onClearQuery?: () => void;
}

const TEXTS: Record<Exclude<ThreadsEmptyReason, 'query'>, { title: string; hint: string }> = {
  all: { title: 'Пока нет тредов с ответами', hint: 'Здесь появятся обсуждения, в которых есть хотя бы один ответ.' },
  unreads: { title: 'Все треды прочитаны', hint: 'Новые ответы появятся здесь.' },
  favorites: { title: 'Нет избранных тредов', hint: 'Добавьте тред в избранное через меню ⋯.' },
};

export function ThreadsEmptyState({ reason, query = '', onShowAll, onClearQuery }: ThreadsEmptyStateProps) {
  const isQuery = reason === 'query';
  const title = isQuery ? `Ничего не найдено по «${query}»` : TEXTS[reason].title;
  const hint = isQuery ? 'Проверьте написание или сбросьте фильтр.' : TEXTS[reason].hint;
  const action = isQuery ? onClearQuery : reason === 'all' ? undefined : onShowAll;
  const actionLabel = isQuery ? 'Сбросить фильтр' : 'Показать все';
  return (
    <div className="threads-empty" data-testid="threads-empty" data-empty-reason={reason}>
      <svg className="threads-empty__icon" width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M4 5h16v11H9l-5 4z" />
        <path d="M8 9h8M8 12h5" />
      </svg>
      <div className="threads-empty__title">{title}</div>
      <div className="threads-empty__hint">{hint}</div>
      {action ? <button type="button" className="thread-seg__btn threads-empty__action" onClick={action}>{actionLabel}</button> : null}
    </div>
  );
}
