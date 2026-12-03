// Авто-построение базового паспорта треда и человекочитаемого имени DM-канала без ожидания ручного ввода.
import { userDisplayName } from './normalize.js';
import { formatThreadSubject } from './thread-subject.js';
import { num, preview, str } from './util.js';

const RAW_DM_RE = /^\S+__\S+$/;
const RAW_MM_ID_RE = /^[a-z0-9]{26}$/;
const isRawId = (v) => !v || RAW_DM_RE.test(v) || RAW_MM_ID_RE.test(v);

export function hasUsersTable(db) {
  if (!db) return false;
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get());
}

export function resolveChannelDisplay(db, channel, meId = '', fallbackAuthor = '') {
  if (!channel) return fallbackAuthor || '';
  const dn = str(channel.display_name);
  const rdn = str(channel.resolved_display_name);
  const nm = str(channel.name);
  if (str(channel.type) === 'D' || RAW_DM_RE.test(nm)) {
    if (dn && !isRawId(dn)) return dn;
    if (rdn && !isRawId(rdn)) return rdn;
    let peerId = str(channel.peer_user_id);
    if (!peerId && RAW_DM_RE.test(nm)) {
      const parts = nm.split('__').filter(Boolean);
      peerId = parts.find((id) => id !== meId) || parts[0] || '';
    }
    if (peerId && hasUsersTable(db)) {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(peerId);
      const label = u ? userDisplayName(u) : '';
      if (label && !isRawId(label)) return label;
    }
    if (fallbackAuthor && !isRawId(fallbackAuthor)) return fallbackAuthor;
    return 'Личные сообщения';
  }
  return (!isRawId(rdn) ? rdn : '') || (!isRawId(dn) ? dn : '') || (!isRawId(nm) ? nm : '') || 'Канал';
}

function collectParticipants(posts, threadAuthorLabel = '') {
  const seen = new Set();
  const list = [];
  for (const p of posts) {
    const name = str(p.author_name || p.author || p.user_id);
    if (isRawId(name) || seen.has(name)) continue;
    seen.add(name);
    list.push(name);
  }
  if (!list.length && threadAuthorLabel && !isRawId(threadAuthorLabel)) list.push(threadAuthorLabel);
  return list;
}

function collectAutoPoints(posts) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const txt = preview(p?.message, 120);
    if (!txt || seen.has(txt)) return;
    seen.add(txt);
    const author = str(p?.author_name || p?.author || '');
    out.push(author ? `${author}: ${txt}` : txt);
  };
  if (posts.length) add(posts[0]);
  for (const p of posts) {
    if (out.length >= 4) break;
    const msg = str(p.message);
    if (msg.includes('http') || msg.includes('?') || /ошиб|502|429|alert|alarm|mr|merge_request/i.test(msg)) add(p);
  }
  if (posts.length > 1 && out.length < 4) add(posts[posts.length - 1]);
  return out.slice(0, 4);
}

function collectAutoTags(posts, channel, channelDisplay) {
  const tags = [];
  const joined = posts.map((p) => str(p.message)).join(' ');
  if (str(channel?.type) === 'D') tags.push('ЛС');
  else if (channelDisplay) tags.push(channelDisplay);
  if (/merge_request|\/-\/merge/i.test(joined)) tags.push('MR');
  if (/https?:\/\//i.test(joined)) tags.push('ссылка');
  if (joined.includes('?')) tags.push('вопрос');
  if (/502|429|error|ошиб|alert|alarm/i.test(joined)) tags.push('инцидент');
  return [...new Set(tags)].slice(0, 5);
}

export function buildAutoPassport(db, thread, channel, posts, {
  meId = '',
  meLabel = '',
  replyEval = null,
  triage = { status: 'inbox' },
  existing = null,
  channelDisplay = '',
  threadAuthorLabel = '',
} = {}) {
  const firstPost = posts[0] || null;
  const lastPost = posts[posts.length - 1] || null;
  const lastUid = lastPost ? str(lastPost.user_id) : '';
  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const lastAuthor = str(lastPost?.author_name || threadAuthorLabel);
  const firstAuthor = str(firstPost?.author_name || threadAuthorLabel);
  const participants = collectParticipants(posts, threadAuthorLabel);

  const autoGist = !firstPost
    ? ''
    : posts.length === 1 || lastPost?.id === firstPost.id
      ? `${firstAuthor ? `${firstAuthor}: ` : ''}${preview(firstPost.message, 180)}`
      : `${firstAuthor ? `${firstAuthor}: ` : ''}${preview(firstPost.message, 90)} → ${lastAuthor ? `${lastAuthor}: ` : ''}${preview(lastPost.message, 90)}`;

  let autoNext = 'Просмотр завершён';
  if (lastIsMe) autoNext = 'Вы уже ответили — ждём собеседника';
  else if (triage?.status === 'no_reply_needed') autoNext = 'Ответ не требуется';
  else if (replyEval?.needsReply) autoNext = `Ответить ${lastAuthor || 'в треде'} (${replyEval.reason})`;
  else if (triage?.status === 'answered') autoNext = 'Отмечено: вы ответили';
  else if (lastAuthor) autoNext = `Обычный тред канала (последнее от ${lastAuthor})`;

  const base = existing || {};
  const existingPoints = Array.isArray(base.points) && base.points.length ? base.points : (Array.isArray(base.pain_points) ? base.pain_points : []);
  const isDm = str(channel?.type) === 'D';
  const titleLocked = num(base.title_locked, 0);
  const finalTitle = str(base.title) || (titleLocked === 1 ? '' : formatThreadSubject(str(thread?.title) || str(firstPost?.message), { maxLen: 96, fallback: 'Тред без темы' }));
  const cleanPlace = channelDisplay || resolveChannelDisplay(db, channel, meId, threadAuthorLabel);
  return {
    ...base,
    thread_id: str(base.thread_id || thread?.id),
    title: finalTitle,
    subject: formatThreadSubject(finalTitle, { maxLen: 96, fallback: isDm ? 'Личный диалог' : 'Тред без темы' }),
    last_post_at: Math.max(num(thread?.last_post_at, 0), num(lastPost?.create_at, 0)),
    title_locked: titleLocked,
    title_source: str(base.title_source, 'auto'),
    gist: str(base.gist) || autoGist,
    next_step: str(base.next_step) || autoNext,
    owner: str(base.owner) || (replyEval?.needsReply ? (meLabel || 'Вы') : (lastAuthor || firstAuthor)),
    participants,
    points: existingPoints.length ? existingPoints : collectAutoPoints(posts),
    pain_points: existingPoints.length ? existingPoints : collectAutoPoints(posts),
    tags: Array.isArray(base.tags) && base.tags.length ? base.tags : collectAutoTags(posts, channel, cleanPlace),
    status: str(base.status, 'new'),
    channel_id: str(thread?.channel_id),
    channel_name: isDm ? cleanPlace : (cleanPlace || str(channel?.name)),
    resolved_display_name: cleanPlace,
    is_dm: isDm,
    posts_count: posts.length,
    auto_generated: !(num(base.enriched_at, 0) > 0 && str(base.gist)),
    enriched_at: num(base.enriched_at, 0),
  };
}
