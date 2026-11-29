// Паспорт треда. Ручной заголовок (title_locked=1 / title_source='manual') защищён от LLM.
import { str, num, boolInt, jsonText, parseJson, toStringArray, fail } from './util.js';

export const PASSPORT_STATUSES = ['new', 'triaged', 'in_progress', 'waiting', 'done', 'archived'];

export function mapPassport(row) {
  if (!row) return null;
  return {
    thread_id: row.thread_id, title: str(row.title), title_locked: num(row.title_locked),
    title_source: str(row.title_source, 'auto'), gist: str(row.gist),
    pain_points: parseJson(row.pain_points_json, []), status: str(row.status, 'new'),
    decisions: parseJson(row.decisions_json, []), next_steps: parseJson(row.next_steps_json, []),
    llm_model: str(row.llm_model), enriched_at: num(row.enriched_at), updated_at: num(row.updated_at),
  };
}

export function getPassport(db, threadId) {
  return mapPassport(db.prepare('SELECT * FROM thread_passports WHERE thread_id = ?').get(str(threadId)));
}

export function ensurePassport(db, threadId, { now = Date.now() } = {}) {
  const id = str(threadId);
  const existing = getPassport(db, id);
  if (existing) return existing;
  const t = db.prepare('SELECT title FROM threads WHERE id = ?').get(id);
  db.prepare(`INSERT INTO thread_passports(thread_id,title,title_locked,title_source,gist,pain_points_json,
      status,decisions_json,next_steps_json,llm_model,enriched_at,updated_at)
    VALUES(?,?,0,'auto','','[]','new','[]','[]','',0,?) ON CONFLICT(thread_id) DO NOTHING`)
    .run(id, str(t && t.title), now);
  return getPassport(db, id);
}

export function isManual(passport) {
  return !!passport && (num(passport.title_locked) === 1 || passport.title_source === 'manual');
}

export function updatePassport(db, threadId, patch = {}, { now = Date.now(), source = 'manual' } = {}) {
  const current = ensurePassport(db, threadId, { now });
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
  const status = patch.status === undefined ? current.status : str(patch.status);
  if (!PASSPORT_STATUSES.includes(status)) throw fail(400, 'BAD_STATUS', `Статусы: ${PASSPORT_STATUSES.join(', ')}`);
  const gist = patch.gist === undefined ? current.gist : str(patch.gist);
  const pains = patch.pain_points === undefined ? current.pain_points : toStringArray(patch.pain_points);
  const decisions = patch.decisions === undefined ? current.decisions : toStringArray(patch.decisions);
  const steps = patch.next_steps === undefined ? current.next_steps : toStringArray(patch.next_steps);
  const model = source === 'llm' ? str(patch.llm_model) : current.llm_model;
  const enrichedAt = source === 'llm' ? now : current.enriched_at;
  db.prepare(`UPDATE thread_passports SET title=?, title_locked=?, title_source=?, gist=?, pain_points_json=?,
      status=?, decisions_json=?, next_steps_json=?, llm_model=?, enriched_at=?, updated_at=? WHERE thread_id=?`)
    .run(title, locked, titleSource, gist, jsonText(pains, []), status, jsonText(decisions, []),
      jsonText(steps, []), model, enrichedAt, now, current.thread_id);
  return {
    passport: getPassport(db, current.thread_id), suggested_title: suggestedTitle,
    title_applied: maySetTitle, title_protected: wantsTitle && !maySetTitle,
  };
}

export function setManualTitle(db, threadId, title, { now = Date.now(), locked = true } = {}) {
  return updatePassport(db, threadId, { title, title_locked: locked ? 1 : 0 }, { now, source: 'manual' });
}

export function applyLlmSuggestion(db, threadId, suggestion = {}, { now = Date.now(), model = '' } = {}) {
  const patch = {
    title: suggestion.title, gist: suggestion.gist, pain_points: suggestion.pain_points,
    decisions: suggestion.decisions, next_steps: suggestion.next_steps, llm_model: model,
  };
  if (suggestion.status !== undefined && PASSPORT_STATUSES.includes(str(suggestion.status))) patch.status = str(suggestion.status);
  return updatePassport(db, threadId, patch, { now, source: 'llm' });
}
