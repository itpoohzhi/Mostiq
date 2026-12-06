// Чистая сборка LLM-промпта Паспорта треда: заголовок/начало треда + последние N (20..50) сообщений.
import {
  PASSPORT_STATUSES,
  PASSPORT_SUMMARY_MIN,
  PASSPORT_SUMMARY_MAX,
  PASSPORT_SUMMARY_DEFAULT,
  clampSummaryPostsLimit,
} from './passport.js';
import { safeAuthorLabel } from './author-label.js';
import { str, num } from './util.js';

export const PASSPORT_HEAD_POSTS = 3;
const MAX_POST_CHARS = 600;
const MAX_HEAD_CHARS = 3000;
const MAX_RECENT_CHARS = 12000;

export {
  PASSPORT_SUMMARY_MIN,
  PASSPORT_SUMMARY_MAX,
  PASSPORT_SUMMARY_DEFAULT,
  clampSummaryPostsLimit,
};

export function clampPassportSummaryWindow(value, fallback = PASSPORT_SUMMARY_DEFAULT) {
  return clampSummaryPostsLimit(value, fallback);
}

function postIdentity(post) {
  const id = str(post?.id).trim();
  if (id) return `id:${id}`;
  if (post?.seq !== undefined && post?.seq !== null) return `seq:${num(post.seq)}`;
  return `content:${str(post?.user_id)}:${str(post?.create_at)}:${str(post?.message).slice(0, 64)}`;
}

export function formatPromptPost(post) {
  const author = safeAuthorLabel(post?.author_name || post?.author) || 'unknown';
  const message = str(post?.message).replace(/\s+/g, ' ').trim().slice(0, MAX_POST_CHARS);
  return `${author}: ${message}`;
}

export function selectPassportPromptPosts(posts, options = {}) {
  const rawWindow = options.summaryWindowPosts ?? options.summary_window_posts
    ?? options.summaryPostsLimit ?? options.summary_posts_limit;
  const windowSize = clampPassportSummaryWindow(rawWindow, PASSPORT_SUMMARY_DEFAULT);
  const allPosts = Array.isArray(posts) ? posts.filter(Boolean) : [];
  const headCount = Math.max(1, Math.min(5, num(options.headCount, PASSPORT_HEAD_POSTS)));
  const rawHead = Array.isArray(options.headPosts) && options.headPosts.length
    ? options.headPosts.filter(Boolean).slice(0, headCount)
    : allPosts.slice(0, headCount);
  const recent = allPosts.slice(-windowSize);

  if (!rawHead.length) return { windowSize, head: [], recent };
  if (!recent.length) return { windowSize, head: rawHead, recent: [] };

  const firstHeadKey = postIdentity(rawHead[0]);
  const firstRecentKey = postIdentity(recent[0]);
  if (firstHeadKey === firstRecentKey) {
    return { windowSize, head: rawHead.slice(0, 1), recent };
  }
  const recentKeys = new Set(recent.map(postIdentity));
  const distinctHead = rawHead.filter((post) => !recentKeys.has(postIdentity(post)));
  return {
    windowSize,
    head: distinctHead.length ? distinctHead : rawHead.slice(0, 1),
    recent,
  };
}

function formatPromptSection(posts, maxChars) {
  if (!posts.length) return '(нет сообщений)';
  return posts.map(formatPromptPost).join('\n').slice(0, maxChars);
}

export function buildPassportSystemPrompt(windowSize = PASSPORT_SUMMARY_DEFAULT) {
  const limit = clampPassportSummaryWindow(windowSize, PASSPORT_SUMMARY_DEFAULT);
  return [
    'Ты аналитик корпоративных обсуждений. Отвечай кратко на русском языке СТРОГО одним JSON-объектом без длинных рассуждений.',
    'Ключи JSON: title, overview, gist, pain_points, tags, points, status, owner, next_step, decisions, next_steps.',
    'Поле overview («Что происходит») — одно короткое предложение (до 160 символов): о чём тема по заголовку и началу обсуждения.',
    `Поле gist («В чём проблема») — суть проблемы, ошибки или вопроса по последним ${limit} сообщениям (1-2 предложения, без дословного повтора overview); если проблемы нет — пустая строка "".`,
    'Поле next_step («Что нужно сделать») — конкретное действие, которое требуется от пользователя; если явного действия нет — пустая строка "". Не пиши шаблонных фраз вроде «Просмотр завершён».',
    `status должен быть одним из: ${PASSPORT_STATUSES.join(', ')}.`,
  ].join(' ');
}

export function buildPassportPrompt(thread = {}, posts = [], passport = {}, options = {}) {
  const requestedWindow = options.summaryWindowPosts ?? options.summary_window_posts
    ?? options.summaryPostsLimit ?? options.summary_posts_limit ?? passport?.summary_posts_limit;
  const { windowSize, head, recent } = selectPassportPromptPosts(posts, {
    ...options,
    summaryWindowPosts: requestedWindow,
  });
  const channelLabel = str(options.channelName || thread?.channel_name || thread?.channel_id || '(неизвестен)');
  const currentTitle = str(passport?.title || thread?.title || '(нет)');
  const sourceTitle = str(thread?.title);
  const totalPosts = num(options.totalPosts, 0);
  const headerLines = [
    `Канал: ${channelLabel}`,
    `Текущий заголовок: ${currentTitle}`,
    ...(sourceTitle && sourceTitle !== currentTitle ? [`Исходный заголовок треда: ${sourceTitle}`] : []),
    `Окно последних сообщений: ${windowSize}${totalPosts > 0 ? ` (всего в треде: ${totalPosts})` : ''}`,
  ];
  const user = [
    ...headerLines,
    '',
    '=== Начало треда (контекст для overview) ===',
    formatPromptSection(head, MAX_HEAD_CHARS),
    '',
    `=== Последние сообщения (окно: ${windowSize}, показано: ${recent.length}; для gist и актуальных шагов) ===`,
    formatPromptSection(recent, MAX_RECENT_CHARS),
    '',
    'Верни JSON с раздельными полями overview (что происходит), gist (в чём проблема, "" если нет) и next_step (что нужно сделать, "" если нет).',
  ].join('\n');
  return [
    { role: 'system', content: buildPassportSystemPrompt(windowSize) },
    { role: 'user', content: user },
  ];
}

export { buildPassportPrompt as buildEnrichMessages };
