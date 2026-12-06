import { comparePinnedFirst } from './pins-store.js';

const RU_COLLATOR = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

function channelLabel(channel, resolveLabel) {
  return String(
    resolveLabel?.(channel)
      ?? channel?.display_name
      ?? channel?.resolved_display_name
      ?? channel?.name
      ?? channel?.id
      ?? '',
  );
}

export function compareChannelsAlphabetically(a, b, resolveLabel) {
  const pinned = comparePinnedFirst(a, b);
  if (pinned) return pinned;
  const byLabel = RU_COLLATOR.compare(
    channelLabel(a, resolveLabel),
    channelLabel(b, resolveLabel),
  );
  if (byLabel !== 0) return byLabel;
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

export function sortChannelsAlphabetically(items, resolveLabel) {
  return [...items].sort((a, b) => compareChannelsAlphabetically(a, b, resolveLabel));
}
