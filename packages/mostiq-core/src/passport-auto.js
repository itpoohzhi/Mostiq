// Авто-построение базового паспорта треда и человекочитаемого имени DM-канала без ожидания ручного ввода.
import { RAW_DM_RE, isRawId, safeAuthorLabel } from './author-label.js';
import { userDisplayName } from './normalize.js';
import { formatThreadSubject } from './thread-subject.js';
import { num, parseJson, preview, str } from './util.js';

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

// Читаемый источник темы, включая Slack/Grafana attachments; URL остаётся в исходных данных.
function cleanText(value, keepLinkDomains = false) {
  return str(value).replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^|>]+\|([^>]+)>/g, '$1').replace(/https?:\/\/[^\s<>]+/g, (url) => {
      try { return keepLinkDomains ? new URL(url).hostname : ''; } catch { return ''; }
    })
    .replace(/[*_`~#<>]/g, '').replace(/\s+/g, ' ').trim();
}
function postTextParts(post, keepLinkDomains = false) {
  const props = post?.props || parseJson(post?.props_json, {});
  const attachments = Array.isArray(props?.attachments) ? props.attachments : [];
  return [...new Set([post?.message, ...attachments.flatMap((a) =>
    a && typeof a === 'object' ? [a.title, a.pretext, a.fallback, a.text] : [])].map((value) => cleanText(value, keepLinkDomains)).filter(Boolean))];
}
export const readablePostText = (post, maxLen = 240) => preview(postTextParts(post).join(' '), maxLen);
// Заголовок корня: message, при пустом message — только первый attachment-текст (title), без склейки с text.
export const rootTitleText = (post, maxLen = 160) => preview(postTextParts(post)[0], maxLen);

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
  const texts = posts.flatMap((post) => postTextParts(post, true)).filter((text) => formatThreadSubject(text, { maxLen: 160 }) !== overview);
  const hit = [...texts].reverse().find((text) => PROBLEM_RE.test(text));
  return preview(hit || texts[texts.length - 1], 160);
}

// «Что нужно сделать»: только при реальном сигнале действия, иначе ''.
function pickAutoNextStep({ lastPost, lastIsMe, lastAuthor, triage, replyEval, posts }) {
  if (lastIsMe) return 'Вы уже ответили — ждём собеседника';
  if (replyEval?.needsReply) return `Ответить ${lastAuthor || 'в треде'}${replyEval.reason ? ` (${replyEval.reason})` : ''}`;
  if (triage?.status === 'no_reply_needed' || triage?.status === 'answered') return '';
  const msg = readablePostText(lastPost, 1000);
  if (msg.includes('?')) return `Ответить ${lastAuthor || 'в треде'} на вопрос`;
  if (REQUEST_RE.test(msg)) return `Выполнить просьбу${lastAuthor ? ` ${lastAuthor}` : ''}: ${preview(msg, 100)}`;
  const request = [...posts].reverse().map((p) => readablePostText(p, 1000)).find((text) => REQUEST_RE.test(text) || text.includes('?'));
  if (request) return formatThreadSubject(request, { maxLen: 160 });
  for (const post of posts) {
    const link = JSON.stringify(post?.props || parseJson(post?.props_json, {})).match(/https?:\/\/[^"\s]+/g)?.find((url) => /runbook/i.test(url));
    if (link) { try { return `Проверить runbook: ${new URL(link).hostname}`; } catch { /* Некорректная ссылка. */ } }
  }
  return '';
}

export function buildAutoPassport(db, thread, channel, posts, {
  rootPost = null,
  tailPost = null,
  meId = '',
  meLabel = '',
  replyEval = null,
  triage = { status: 'inbox' },
  existing = null,
  channelDisplay = '',
  threadAuthorLabel = '',
} = {}) {
  const firstPost = rootPost ? { ...posts.find((p) => p.id === rootPost.id), ...rootPost } : posts[0] || null;
  const lastPost = tailPost ? { ...posts.find((p) => p.id === tailPost.id), ...tailPost } : posts[posts.length - 1] || null;
  posts = rootPost ? [firstPost, ...posts.filter((p) => p.id !== rootPost.id)] : posts;
  const lastUid = lastPost ? str(lastPost.user_id) : '';
  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const lastAuthor = safeAuthorLabel(lastPost?.author_name || threadAuthorLabel);
  const firstAuthor = safeAuthorLabel(firstPost?.author_name || threadAuthorLabel);
  const participants = collectParticipants(posts, threadAuthorLabel);

  const autoOverview = formatThreadSubject(postTextParts(firstPost)[0], { maxLen: 160 }) || formatThreadSubject(thread?.title, { maxLen: 160 });
  const autoGist = pickAutoGist(posts, autoOverview);
  const autoNext = pickAutoNextStep({ lastPost, lastIsMe, lastAuthor, triage, replyEval, posts });

  const base = existing || {};
  const existingPoints = Array.isArray(base.points) && base.points.length ? base.points : (Array.isArray(base.pain_points) ? base.pain_points : []);
  const isDm = str(channel?.type) === 'D';
  const titleLocked = num(base.title_locked, 0);
  const finalTitle = titleLocked === 1 ? str(base.title) : ((base.title_source === 'llm' ? str(base.title) : '') || formatThreadSubject(postTextParts(firstPost)[0] || str(base.title) || str(thread?.title), { maxLen: 160, fallback: 'Тред без темы' }));
  const cleanPlace = channelDisplay || resolveChannelDisplay(db, channel, meId, threadAuthorLabel);
  return {
    ...base,
    thread_id: str(base.thread_id || thread?.id),
    title: finalTitle,
    root_text: readablePostText(firstPost),
    subject: formatThreadSubject(finalTitle, { maxLen: 160, fallback: isDm ? 'Личный диалог' : 'Тред без темы' }),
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
