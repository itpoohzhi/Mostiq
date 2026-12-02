// AD-003 (REQ-03): компактное время последнего сообщения топика для TopicRowItem.
// Сегодня -> HH:MM; текущий год -> ДД.ММ; прошлые годы -> ДД.ММ.ГГ.
// Принимает мс или секунды (эвристика < 1e12, как в ThreadRow.formatTimestamp).

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** null для отсутствующих/некорректных значений — UI просто не рендерит <time>. */
export function formatTopicTimestamp(ts?: number | null, now: number = Date.now()): string | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null;
  const date = new Date(ts < 1e12 ? ts * 1000 : ts);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const dayMonth = `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}`;
  if (date.getFullYear() === today.getFullYear()) return dayMonth;
  return `${dayMonth}.${pad2(date.getFullYear() % 100)}`;
}
