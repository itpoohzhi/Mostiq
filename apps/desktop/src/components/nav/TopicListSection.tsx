import type { ReactNode } from 'react';
import type { ThreadSummary } from '../../api';
import { TopicRowItem } from './ChannelRows';

export interface TopicListSectionProps {
  topics: ThreadSummary[];
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
  renderTopicMenu?: (topic: ThreadSummary) => ReactNode;
}

export function TopicListSection({
  topics,
  selectedThreadId,
  onSelectThread,
  renderTopicMenu,
}: TopicListSectionProps) {
  if (topics.length === 0) return null;
  return (
    <ul className="topic-list" data-testid="channel-topic-list">
      {topics.map((topic) => (
        <li key={topic.id}>
          <TopicRowItem
            topic={topic}
            selected={selectedThreadId === topic.id}
            onSelect={onSelectThread}
            rightActionSlot={renderTopicMenu?.(topic)}
          />
        </li>
      ))}
    </ul>
  );
}
