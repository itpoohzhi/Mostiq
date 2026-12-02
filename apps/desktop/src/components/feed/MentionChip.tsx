// AD-005 (REQ-05): кликабельное @упоминание. Рендерится ТОЛЬКО внутри <p className="message-text">
// (MessageBody), вне любых <button>-обёрток. Все действия строго локальные:
// поиск (GET /api/v1/search), ЛС по локальному dm_channel_id, копирование @username. 0 вызовов к MM.
import { useMemo, useRef, useState } from 'react';
import type { DirectoryUser, MentionInteraction } from '../../api/types';
import { MenuSurface, type MenuActionItem } from '../menu/MenuSurface';
import { copyToClipboardSafe } from '../menu/menuActions';

export interface MentionChipProps {
  /** Токен упоминания из tokenizeMentions (text — с '@', query — без '@'). */
  text: string;
  query: string;
  /** Детерминированные кандидаты (точный username либо все омонимы display_name). */
  matches: DirectoryUser[];
  /** Единый DTO контекста интерактива (кэш users + локальные обработчики). */
  context: MentionInteraction;
  onNotice?: (message: string) => void;
}

const DM_MISSING_REASON = 'Локальный ЛС-канал не синхронизирован';

function candidateLabel(user: DirectoryUser): string {
  const name = user.display_name?.trim();
  return name ? `${name} (@${user.username})` : `@${user.username}`;
}

/** 3 локальных действия для выбранного адресата (омонимы выбираются шагом раньше). */
function buildUserActions(user: DirectoryUser, context: MentionInteraction, onNotice?: (message: string) => void): MenuActionItem[] {
  const dmReady = Boolean(user.dm_channel_id && context.onOpenDm);
  return [
    { id: 'mention-search', label: 'Найти сообщения', testId: 'mention-action-search', onSelect: () => context.onSearchMention(user) },
    {
      id: 'mention-dm',
      label: 'Открыть ЛС',
      testId: 'mention-action-dm',
      disabled: !dmReady,
      reason: dmReady ? undefined : DM_MISSING_REASON,
      onSelect: () => { if (dmReady) context.onOpenDm?.(user); },
    },
    {
      id: 'mention-copy',
      label: `Скопировать @${user.username}`,
      testId: 'mention-action-copy',
      onSelect: () => {
        void copyToClipboardSafe(`@${user.username}`).then((ok) => onNotice?.(ok ? `@${user.username} скопирован` : 'Не удалось скопировать'));
      },
    },
  ];
}

/** Инлайн-чип @упоминания с MenuSurface: омонимы -> выбор кандидата -> 3 локальных действия. */
export function MentionChip({ text, query, matches, context, onNotice }: MentionChipProps) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<DirectoryUser | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const items = useMemo<MenuActionItem[]>(() => {
    const single = chosen ?? (matches.length === 1 ? matches[0] : null);
    if (single) return buildUserActions(single, context, onNotice);
    return matches.map((user) => ({
      id: `mention-candidate-${user.id}`,
      label: candidateLabel(user),
      keepOpen: true,
      testId: `mention-candidate-${user.username}`,
      onSelect: () => setChosen(user),
    }));
  }, [chosen, matches, context, onNotice]);

  const handleClick = () => {
    if (matches.length > 0) { setChosen(null); setOpen(true); return; }
    // Промах кэша: локальный fallback GET /users/resolve (0 MM calls); при неудаче — текст остаётся как есть.
    if (!context.resolveUsers) return;
    void context.resolveUsers(query).then((found) => {
      if (found.length > 0) { setChosen(null); setOpen(true); }
    }).catch(() => undefined);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="mention-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="mention-chip"
        data-mention-query={query}
        onClick={handleClick}
      >
        {text}
      </button>
      <MenuSurface
        open={open}
        items={items}
        label={chosen || matches.length === 1 ? `Действия для ${text}` : `Выбор адресата ${text}`}
        triggerRef={triggerRef}
        placement="bottom-start"
        testId="mention-menu"
        onClose={() => { setOpen(false); setChosen(null); }}
      />
    </>
  );
}

export default MentionChip;
