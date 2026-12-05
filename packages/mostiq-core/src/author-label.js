// Единый helper подписи автора: сырой user_id и литерал-заглушка никогда не попадают в DTO (REQ-03, AD-001).
// Чистые функции: без сети, без записи.
import { str } from './util.js';

export const RAW_MM_ID_RE = /^[a-z0-9]{26}$/;
export const RAW_DM_RE = /^\S+__\S+$/;
const PLACEHOLDER = String.fromCharCode(0x423, 0x447, 0x430, 0x441, 0x442, 0x43d, 0x438, 0x43a); // заглушка старого UI

// Сырой технический идентификатор: пустое значение, 26-симв. id MM или пара id__id канала ЛС.
export function isRawId(value) {
  const s = str(value).trim();
  return !s || RAW_DM_RE.test(s) || RAW_MM_ID_RE.test(s);
}

// Безопасная метка: '' для пустого, сырого id и заглушки старого UI.
export function safeAuthorLabel(value) {
  const s = str(value).trim();
  return isRawId(s) || s === PLACEHOLDER ? '' : s;
}

// Поля автора для DTO: {author, author_username, hydrate_state}.
// Нет ни имени, ни username и пользователь не известен локально → 'pending' (ждёт гидрации из MM).
export function authorFields(row = {}) {
  const author = safeAuthorLabel(row.author_name ?? row.author);
  const username = str(row.author_username).trim().replace(/^@/, '');
  const known = Number(row.author_known) > 0 || row.author_known === true;
  let state = 'done';
  if (!author && !username) state = known ? 'failed' : 'pending';
  if (str(row.hydrate_state) === 'failed' && !author && !username) state = 'failed';
  return { author, author_username: username, hydrate_state: state };
}
