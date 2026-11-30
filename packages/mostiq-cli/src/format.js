// Форматирование вывода: --json (машинный) и человекочитаемый (по умолчанию / --pretty).

function pickArray(data, keys) {
  for (const key of keys) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return Array.isArray(data) ? data : [];
}

function itemLine(item) {
  const id = item.id ?? item.threadId ?? item.thread_id ?? '?';
  const title = item.title ?? item.passport?.title ?? item.name ?? '(без заголовка)';
  const extra = [];
  if (item.channel !== undefined) extra.push(`ch=${item.channel}`);
  if (item.unread !== undefined) extra.push(`unread=${item.unread}`);
  if (item.score !== undefined) extra.push(`score=${item.score}`);
  return `  ${id}  ${title}${extra.length ? `  [${extra.join(' ')}]` : ''}`;
}

function renderList(data, keys, label) {
  const items = pickArray(data, keys);
  return [`${label}: ${items.length}`, ...items.map(itemLine)].join('\n');
}

function renderThread(data) {
  const thread = data.thread ?? data;
  const messages = pickArray(data.messages ? data : thread, ['messages', 'posts']);
  const head = `${thread.id ?? thread.threadId ?? '?'}: ${thread.title ?? thread.passport?.title ?? '(без заголовка)'}`;
  const body = messages.map((m) => `  ${m.user ?? m.userId ?? '?'}: ${m.text ?? m.message ?? ''}`);
  return [head, ...body].join('\n');
}

function renderPassport(data) {
  const p = data.passport ?? data;
  const locked = p.title_locked ?? p.locked ?? 0;
  const lines = [
    `thread: ${p.threadId ?? p.id ?? '?'}`,
    `title: ${p.title ?? '(нет)'}`,
    `source: ${p.title_source ?? p.source ?? '?'}`,
    `locked: ${locked ? 'yes' : 'no'}`,
  ];
  if (p.skipped) lines.push('enrich: пропущен (заголовок зафиксирован вручную)');
  if (p.auditId) lines.push(`audit: ${p.auditId}`);
  return lines.join('\n');
}

function renderExplain(data) {
  const reasons = pickArray(data, ['reasons', 'rules', 'factors']);
  const head = `explain ${data.threadId ?? data.id ?? '?'} (score=${data.score ?? '?'})`;
  const body = reasons.map((r) => (typeof r === 'string'
    ? `  - ${r}`
    : `  - ${r.rule ?? r.id ?? '?'}: ${r.detail ?? r.reason ?? ''} (w=${r.weight ?? '?'})`));
  return [head, ...body].join('\n');
}

function renderGeneric(data) {
  if (data === null || data === undefined) return '(пусто)';
  if (typeof data !== 'object') return String(data);
  return Object.entries(data)
    .map(([k, v]) => `${k}: ${v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('\n');
}

export function render(command, data, flags = {}) {
  if (flags.json) return JSON.stringify(data ?? null, null, 2);
  switch (command) {
    case 'health':
      return `mm-core: ${data?.status ?? (data?.ok ? 'ok' : 'unknown')}${data?.version ? ` v${data.version}` : ''}`;
    case 'inbox':
      return renderList(data, ['items', 'threads', 'rows'], `inbox ${data?.tab ?? 'all'}`);
    case 'search':
      return renderList(data, ['results', 'items', 'hits'], `search "${data?.query ?? ''}"`);
    case 'thread':
      return renderThread(data ?? {});
    case 'passport':
      return renderPassport(data ?? {});
    case 'explain':
      return renderExplain(data ?? {});
    default:
      return renderGeneric(data);
  }
}
