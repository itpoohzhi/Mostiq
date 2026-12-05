import { memo } from 'react';
import { Avatar } from '../avatar/Avatar';

export interface ThreadParticipant {
  id: string;
  name?: string;
  username?: string;
}

export interface ThreadParticipantsStackProps {
  participants?: ReadonlyArray<ThreadParticipant>;
  replyCount: number;
  onOpenThread: () => void;
}

/** Склонение слова «ответ» для русского интерфейса. */
export function pluralReplies(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 19) return 'ответов';
  if (mod10 === 1) return 'ответ';
  if (mod10 >= 2 && mod10 <= 4) return 'ответа';
  return 'ответов';
}

export const ThreadParticipantsStack = memo(function ThreadParticipantsStack({
  participants,
  replyCount,
  onOpenThread,
}: ThreadParticipantsStackProps) {
  const unique: ThreadParticipant[] = [];
  const seen = new Set<string>();
  for (const p of participants ?? []) {
    if (!p?.id || seen.has(p.id)) continue;
    seen.add(p.id);
    unique.push(p);
    if (unique.length >= 5) break;
  }

  return (
    <div className="thread-participants-row" data-testid="thread-participants-row">
      {unique.length > 0 ? (
        <span className="thread-participants-stack" data-testid="thread-participants-stack">
          {unique.map((p) => (
            <span key={p.id} className="thread-participants-stack__item">
              <Avatar userId={p.id} name={p.name || p.username || ''} size={24} />
            </span>
          ))}
        </span>
      ) : null}
      <button
        type="button"
        className="thread-participants-btn"
        data-testid="thread-replies-btn"
        onClick={(e) => {
          e.stopPropagation();
          onOpenThread();
        }}
      >
        {replyCount} {pluralReplies(replyCount)}
      </button>
    </div>
  );
});

export default ThreadParticipantsStack;
