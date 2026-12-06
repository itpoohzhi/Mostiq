// Авто-построение базового паспорта треда и человекочитаемого имени DM-канала без ожидания ручного ввода.
import { RAW_DM_RE, isRawId, safeAuthorLabel } from './author-label.js';
import { userDisplayName } from './normalize.js';
import { formatThreadSubject } from './thread-subject.js';
import { num, preview, str } from './util.js';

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
    const name = safeAuthorLabel(p.author_name || p.author);
    if (!name || seen.has(name)) continue;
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
    const author = safeAuthorLabel(p?.author_name || p?.author);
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

const PROBLEM_RE = /\?|ошиб|error|fail|упал|не работает|сбо[йя]|инцидент|проблем|\b(?:5\d\d|429)\b|alert|alarm|\bmr\b|merge_request/i;
const REQUEST_RE = /пожалуйста|прошу|просьба|нужно|надо|необходимо|подскажи|помоги|проверь|посмотри|глянь|сделай|please|could you|can you/i;
const BOILERPLATE_RE = /^(?:Обычный тред канала|Просмотр завершён)/;
const cleanStored = (v) => (BOILERPLATE_RE.test(str(v)) ? '' : str(v));

// «В чём проблема»: последний проблемный пост, иначе последний отличный от корня ответ; без шаблонных заглушек.
function pickAutoGist(posts, overview) {
  if (!posts.length) return '';
  const hit = [...posts].reverse().find((p) => PROBLEM_RE.test(str(p.message)));
  const target = hit || (posts.length > 1 ? posts[posts.length - 1] : null);
  const text = target ? preview(target.message, 160) : '';
  return !hit && text === overview ? '' : text;
}

// «Что нужно сделать»: только при реальном сигнале действия, иначе ''.
function pickAutoNextStep({ lastPost, lastIsMe, lastAuthor, triage, replyEval }) {
  if (lastIsMe) return 'Вы уже ответили — ждём собеседника';
  if (replyEval?.needsReply) return `Ответить ${lastAuthor || 'в треде'}${replyEval.reason ? ` (${replyEval.reason})` : ''}`;
  if (triage?.status === 'no_reply_needed' || triage?.status === 'answered') return '';
  const msg = str(lastPost?.message);
  if (msg.includes('?')) return `Ответить ${lastAuthor || 'в треде'} на вопрос`;
  if (REQUEST_RE.test(msg)) return `Выполнить просьбу${lastAuthor ? ` ${lastAuthor}` : ''}: ${preview(msg, 100)}`;
  return '';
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
  const lastAuthor = safeAuthorLabel(lastPost?.author_name || threadAuthorLabel);
  const firstAuthor = safeAuthorLabel(firstPost?.author_name || threadAuthorLabel);
  const participants = collectParticipants(posts, threadAuthorLabel);

  const autoOverview = formatThreadSubject(firstPost?.message, { maxLen: 160 }) || formatThreadSubject(thread?.title, { maxLen: 160 });
  const autoGist = pickAutoGist(posts, autoOverview);
  const autoNext = pickAutoNextStep({ lastPost, lastIsMe, lastAuthor, triage, replyEval });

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
    overview: str(base.overview) || autoOverview,
    gist: cleanStored(base.gist) || autoGist,
    next_step: cleanStored(base.next_step) || autoNext,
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
