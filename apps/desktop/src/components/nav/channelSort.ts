export interface ChannelLike {
  id?: string | null;
  display_name?: string | null;
  resolved_display_name?: string | null;
  name?: string | null;
}

export type ChannelLabelResolver<T> = (channel: T) => string | null | undefined;

const RU_COLLATOR = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

function channelLabel<T extends ChannelLike>(channel: T, resolveLabel?: ChannelLabelResolver<T>): string {
  return String(
    resolveLabel?.(channel)
      ?? channel.display_name
      ?? channel.resolved_display_name
      ?? channel.name
      ?? channel.id
      ?? '',
  );
}

export function compareChannelsAlphabetically<T extends ChannelLike>(
  a: T,
  b: T,
  resolveLabel?: ChannelLabelResolver<T>,
): number {
  const byLabel = RU_COLLATOR.compare(channelLabel(a, resolveLabel), channelLabel(b, resolveLabel));
  if (byLabel !== 0) return byLabel;
  return String(a.id ?? '').localeCompare(String(b.id ?? ''));
}

export function sortChannelsAlphabetically<T extends ChannelLike>(
  items: readonly T[],
  resolveLabel?: ChannelLabelResolver<T>,
): T[] {
  return [...items].sort((a, b) => compareChannelsAlphabetically(a, b, resolveLabel));
}
