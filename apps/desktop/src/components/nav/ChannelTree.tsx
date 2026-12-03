import { useMemo, type ReactNode } from 'react';
import type { ChannelCategory, ChannelSummary } from '../../api';
import { ChevronIcon } from '../icons';
import { ChannelTreeRow } from './ChannelTreeRow';
import { sortChannelsAlphabetically } from './channelSort';
export type TreeFlatRow =
  | { kind: 'category'; key: string; id: string; title: string; collapsed: boolean; count: number }
  | { kind: 'channel'; key: string; categoryId: string; channel: ChannelSummary };

export function buildTreeRows(
  channels: ChannelSummary[],
  categories: ChannelCategory[],
  collapsedMap: Record<string, boolean>,
): TreeFlatRow[] {
  if (channels.length === 0) return [];
  const byId = new Map<string, ChannelSummary>(channels.map((ch) => [ch.id, ch]));
  const used = new Set<string>();
  const sections: { id: string; title: string; collapsedDefault: boolean; items: ChannelSummary[] }[] = [];

  for (const cat of categories) {
    const items: ChannelSummary[] = [];
    for (const cid of cat.channel_ids) {
      const ch = byId.get(cid);
      if (ch && !used.has(ch.id)) { used.add(ch.id); items.push(ch); }
    }
    if (items.length > 0) sections.push({ id: cat.id, title: cat.display_name, collapsedDefault: Boolean(cat.collapsed), items: sortChannelsAlphabetically(items) });
  }

  const remaining = channels.filter((ch) => !used.has(ch.id));
  if (remaining.length > 0) {
    const pubs = sortChannelsAlphabetically(remaining.filter((c) => c.type !== 'D' && c.type !== 'G'));
    const dms = sortChannelsAlphabetically(remaining.filter((c) => c.type === 'D' || c.type === 'G'));
    if (pubs.length > 0) sections.push({ id: 'channels', title: 'Каналы', collapsedDefault: false, items: pubs });
    if (dms.length > 0) sections.push({ id: 'direct_messages', title: 'Личные сообщения', collapsedDefault: false, items: dms });
  }

  const rows: TreeFlatRow[] = [];
  for (const sec of sections) {
    const collapsed = sec.id in collapsedMap ? collapsedMap[sec.id] : sec.collapsedDefault;
    rows.push({ kind: 'category', key: `cat-${sec.id}`, id: sec.id, title: sec.title, collapsed, count: sec.items.length });
    if (!collapsed) {
      for (const ch of sec.items) rows.push({ kind: 'channel', key: `ch-${ch.id}`, categoryId: sec.id, channel: ch });
    }
  }
  return rows;
}

interface Props {
  channels: ChannelSummary[];
  categories: ChannelCategory[];
  collapsedMap: Record<string, boolean>;
  draftIds: Set<string>;
  mmUrl?: string;
  onToggleCategory: (categoryId: string) => void;
  onSelectChannel: (channel: ChannelSummary) => void;
  renderChannelMenu?: (channel: ChannelSummary) => ReactNode;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onShowTechDetails?: (channel: ChannelSummary) => void;
}

export default function ChannelTree({
  channels, categories, collapsedMap, draftIds, mmUrl,
  onToggleCategory, onSelectChannel, renderChannelMenu, onReload, onNotice, onShowTechDetails,
}: Props) {
  const rows = useMemo(() => buildTreeRows(channels, categories, collapsedMap), [channels, categories, collapsedMap]);

  return (
    <div className="channel-tree" data-testid="channel-tree">
      {rows.map((row) => {
        if (row.kind === 'category') {
          return (
            <button
              key={row.key}
              type="button"
              className="channel-category-toggle"
              data-testid={`category-toggle-${row.id}`}
              aria-expanded={!row.collapsed}
              onClick={() => onToggleCategory(row.id)}
            >
              <span className={`category-chevron${row.collapsed ? ' is-collapsed' : ''}`} aria-hidden="true">
                <ChevronIcon size={12} />
              </span>
              <span className="category-title">{row.title}</span>
              <span className="category-count tabular-nums">{row.count}</span>
            </button>
          );
        }
        return (
          <ChannelTreeRow
            key={row.key}
            channel={row.channel}
            hasDraft={draftIds.has(row.channel.id)}
            mmUrl={mmUrl}
            onSelect={onSelectChannel}
            rightActionSlot={renderChannelMenu?.(row.channel)}
            onReload={onReload}
            onNotice={onNotice}
            onShowTechDetails={onShowTechDetails}
          />
        );
      })}
    </div>
  );
}
