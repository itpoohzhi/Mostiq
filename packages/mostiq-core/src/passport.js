import { str, num, boolInt, clampInt, jsonText, parseJson, toStringArray, fail } from './util.js';

export const PASSPORT_STATUSES = ['new', 'triaged', 'in_progress', 'waiting', 'done', 'archived'];
export const PASSPORT_SUMMARY_MIN = 20;
export const PASSPORT_SUMMARY_MAX = 50;
export const PASSPORT_SUMMARY_DEFAULT = 20;
const EDITABLE_FIELDS = ['title', 'overview', 'gist', 'tags', 'points', 'status', 'owner', 'next_step'];
const COLUMNS = new WeakMap();

export function clampSummaryPostsLimit(value, fallback = PASSPORT_SUMMARY_DEFAULT) {
  const safeFallback = clampInt(fallback, PASSPORT_SUMMARY_MIN, PASSPORT_SUMMARY_MAX, PASSPORT_SUMMARY_DEFAULT);
  if (value === undefined || value === null || value === '') return safeFallback;
  return clampInt(value, PASSPORT_SUMMARY_MIN, PASSPORT_SUMMARY_MAX, safeFallback);
}

function ensureColumns(db) {
  if (COLUMNS.get(db)) return;
  const rows = db.prepare('PRAGMA table_info(thread_passports)').all();
  const names = new Set(rows.map((row) => row.name));
  const additions = {
    tags_json: "TEXT NOT NULL DEFAULT '[]'",
    points_json: "TEXT NOT NULL DEFAULT '[]'",
    manual_fields_json: "TEXT NOT NULL DEFAULT '{}'",
    last_enriched_post_seq: 'INTEGER NOT NULL DEFAULT 0',
    owner: "TEXT NOT NULL DEFAULT ''",
    next_step: "TEXT NOT NULL DEFAULT ''",
    overview: "TEXT NOT NULL DEFAULT ''",
    summary_posts_limit: 'INTEGER NOT NULL DEFAULT 20',
  };
  for (const [name, type] of Object.entries(additions)) {
    if (!names.has(name)) db.exec(`ALTER TABLE thread_passports ADD COLUMN ${name} ${type}`);
  }
  COLUMNS.set(db, true);
}

function objectJson(value, fallback = {}) {
  const parsed = parseJson(value, fallback);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
}

export function mapPassport(row) {
  if (!row) return null;
  return {
    thread_id: row.thread_id,
    title: str(row.title),
    title_locked: num(row.title_locked),
    title_source: str(row.title_source, 'auto'),
    overview: str(row.overview),
    gist: str(row.gist),
    pain_points: parseJson(row.pain_points_json, []),
    tags: parseJson(row.tags_json, []),
    points: parseJson(row.points_json, []),
    manual_fields: objectJson(row.manual_fields_json),
    status: str(row.status, 'new'),
    decisions: parseJson(row.decisions_json, []),
    next_steps: parseJson(row.next_steps_json, []),
    owner: str(row.owner),
    next_step: str(row.next_step),
    llm_model: str(row.llm_model),
    enriched_at: num(row.enriched_at),
    updated_at: num(row.updated_at),
    last_enriched_post_seq: num(row.last_enriched_post_seq),
    summary_posts_limit: clampSummaryPostsLimit(row.summary_posts_limit, PASSPORT_SUMMARY_DEFAULT),
  };
}

export function getPassport(db, threadId) {
  ensureColumns(db);
  return mapPassport(db.prepare('SELECT * FROM thread_passports WHERE thread_id = ?').get(str(threadId)));
}

export function ensurePassport(db, threadId, { now = Date.now() } = {}) {
  ensureColumns(db);
  const id = str(threadId);
  const existing = getPassport(db, id);
  if (existing) return existing;
  const thread = db.prepare('SELECT title FROM threads WHERE id = ?').get(id);
  db.prepare(`INSERT INTO thread_passports
    (thread_id,title,title_locked,title_source,overview,gist,pain_points_json,tags_json,points_json,
     manual_fields_json,status,decisions_json,next_steps_json,owner,next_step,llm_model,
     enriched_at,updated_at,last_enriched_post_seq,summary_posts_limit)
    VALUES(?,?,0,'auto','','','[]','[]','{}','{}','new','[]','[]','','','',0,?,0,?)
    ON CONFLICT(thread_id) DO NOTHING`)
    .run(id, str(thread && thread.title), now, PASSPORT_SUMMARY_DEFAULT);
  return getPassport(db, id);
}

export function isManual(passport) {
  return !!passport && (num(passport.title_locked) === 1 || passport.title_source === 'manual');
}

function editedFields(patch) {
  return EDITABLE_FIELDS.filter((field) => patch[field] !== undefined);
}

function resolveTitlePatch(current, patch, source) {
  const wantsTitle = patch.title !== undefined && patch.title !== null;
  const maySetTitle = wantsTitle && (source === 'manual' || !isManual(current));
  const suggestedTitle = wantsTitle && !maySetTitle ? str(patch.title) : null;
  const title = maySetTitle ? str(patch.title) : current.title;
  let locked = num(current.title_locked);
  let titleSource = current.title_source;
  const lockFlag = patch.title_locked ?? patch.titleLocked;
  if (source === 'manual') {
    if (lockFlag !== undefined) locked = boolInt(lockFlag);
    else if (wantsTitle) locked = 1;
    titleSource = locked ? 'manual' : 'auto';
  } else if (maySetTitle) {
    titleSource = 'llm';
  }
  return { title, locked, titleSource, wantsTitle, maySetTitle, suggestedTitle };
}

function buildPassportValues(current, patch) {
  const rawLimit = patch.summary_posts_limit ?? patch.summaryPostsLimit;
  return {
    overview: patch.overview === undefined ? current.overview : str(patch.overview),
    gist: patch.gist === undefined ? current.gist : str(patch.gist),
    pain_points: patch.pain_points === undefined ? current.pain_points : toStringArray(patch.pain_points),
    tags: patch.tags === undefined ? current.tags : toStringArray(patch.tags),
    points: patch.points === undefined ? current.points : patch.points,
    decisions: patch.decisions === undefined ? current.decisions : toStringArray(patch.decisions),
    next_steps: patch.next_steps === undefined ? current.next_steps : toStringArray(patch.next_steps),
    owner: patch.owner === undefined ? current.owner : str(patch.owner),
    next_step: patch.next_step === undefined ? current.next_step : str(patch.next_step),
    summary_posts_limit: rawLimit === undefined
      ? clampSummaryPostsLimit(current.summary_posts_limit)
      : clampSummaryPostsLimit(rawLimit, current.summary_posts_limit),
  };
}

export function updatePassport(db, threadId, patch = {}, { now = Date.now(), source = 'manual' } = {}) {
  const current = ensurePassport(db, threadId, { now });
  const { title, locked, titleSource, wantsTitle, maySetTitle, suggestedTitle } = resolveTitlePatch(current, patch, source);
  const status = patch.status === undefined || patch.status === null || patch.status === ''
    ? current.status
    : str(patch.status);
  if (!PASSPORT_STATUSES.includes(status)) {
    throw fail(400, 'BAD_STATUS', `Статусы: ${PASSPORT_STATUSES.join(', ')}`);
  }
  const manualFields = { ...current.manual_fields };
  if (source === 'manual') {
    for (const field of editedFields(patch)) manualFields[field] = true;
  }
  const values = buildPassportValues(current, patch);
  const model = source === 'llm' ? str(patch.llm_model) : current.llm_model;
  const enrichedAt = source === 'llm' ? now : current.enriched_at;

  db.prepare(`UPDATE thread_passports SET title=?,title_locked=?,title_source=?,overview=?,gist=?,
    pain_points_json=?,tags_json=?,points_json=?,manual_fields_json=?,status=?,
    decisions_json=?,next_steps_json=?,owner=?,next_step=?,llm_model=?,enriched_at=?,updated_at=?,
    summary_posts_limit=?
    WHERE thread_id=?`)
    .run(title, locked, titleSource, values.overview, values.gist, jsonText(values.pain_points, []),
      jsonText(values.tags, []), jsonText(values.points, []), jsonText(manualFields, {}),
      status, jsonText(values.decisions, []), jsonText(values.next_steps, []), values.owner,
      values.next_step, model, enrichedAt, now, values.summary_posts_limit, current.thread_id);

  return {
    passport: getPassport(db, current.thread_id),
    suggested_title: suggestedTitle,
    title_applied: maySetTitle,
    title_protected: wantsTitle && !maySetTitle,
  };
}

export function setManualTitle(db, threadId, title, { now = Date.now(), locked = true } = {}) {
  return updatePassport(db, threadId, { title, title_locked: locked ? 1 : 0 }, { now, source: 'manual' });
}

export function setLastEnrichedPostSeq(db, threadId, seq, { now = Date.now() } = {}) {
  ensureColumns(db);
  db.prepare('UPDATE thread_passports SET last_enriched_post_seq=?, updated_at=? WHERE thread_id=?')
    .run(num(seq), now, str(threadId));
  return getPassport(db, threadId);
}

export function applyLlmSuggestion(db, threadId, suggestion = {}, {
  now = Date.now(), model = '', summaryPostsLimit, summary_posts_limit,
} = {}) {
  const current = ensurePassport(db, threadId, { now });
  const protectedField = (field) => !!current.manual_fields[field]
    || (field === 'title' && num(current.title_locked) === 1);
  const patch = { llm_model: model };

  for (const field of EDITABLE_FIELDS) {
    if (suggestion[field] !== undefined && !protectedField(field)) patch[field] = suggestion[field];
  }
  for (const field of ['pain_points', 'decisions', 'next_steps']) {
    if (suggestion[field] !== undefined && !current.manual_fields[field]) patch[field] = suggestion[field];
  }
  const rawLimit = suggestion.summary_posts_limit ?? suggestion.summaryPostsLimit ?? summaryPostsLimit ?? summary_posts_limit;
  if (rawLimit !== undefined) patch.summary_posts_limit = rawLimit;
  const out = updatePassport(db, threadId, patch, { now, source: 'llm' });
  const titleProtected = out.title_protected || (protectedField('title') && Boolean(suggestion.title));
  const suggestedTitle = out.suggested_title || (titleProtected ? str(suggestion.title) : null);
  return { ...out, title_protected: titleProtected, suggested_title: suggestedTitle };
}
