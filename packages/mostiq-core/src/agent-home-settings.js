// Настройки agent_home_dir и безопасное чтение/запись ~/.mostiq/agents/AGENTS.md.
import { readAgentsFile, saveAgentsFile } from './agents-store.js';
import { resolveEffectiveAgentHome } from './agent-home-defaults.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { validateAgentHomeDir } from './path-containment.js';
import { fail, num, str } from './util.js';

function emptyAgentsMeta() {
  return { exists: false, path: null, sha256: null, size_bytes: 0, truncated: false };
}

function readAgentsMeta(homeDir) {
  if (!homeDir) return emptyAgentsMeta();
  try {
    const doc = readAgentsFile(homeDir);
    return {
      exists: doc.exists,
      path: doc.path,
      sha256: doc.sha256,
      size_bytes: doc.size_bytes,
      truncated: doc.truncated,
    };
  } catch (err) {
    return { ...emptyAgentsMeta(), error: str(err?.code || err?.message) };
  }
}

export function getAgentHomeSettings(db, defaultsOpts) {
  const raw = getAppSetting(db, 'agent_home_settings', {}) || {};
  const homeDir = str(raw.agent_home_dir).trim();
  const revision = Math.max(0, Math.trunc(num(raw.security_revision, 0)));
  let effective = { dir: '', source: 'unset' };
  try {
    effective = resolveEffectiveAgentHome(homeDir, defaultsOpts);
  } catch {
    effective = { dir: '', source: homeDir ? 'explicit' : 'unset' };
  }
  return {
    agent_home_dir: homeDir,
    effective_agent_home_dir: effective.dir,
    agent_home_source: effective.source,
    security_revision: revision,
    agents_meta: readAgentsMeta(effective.dir || homeDir),
  };
}

export function updateAgentHomeSettings(db, patch = {}, { now = Date.now, emit } = {}) {
  const cur = getAgentHomeSettings(db);
  const exp = patch?.expected_revision;
  if (exp !== undefined && exp !== null && Math.trunc(num(exp, -1)) !== cur.security_revision) {
    throw fail(409, 'AGENT_HOME_REVISION_CONFLICT', `Ожидалась ревизия ${exp}, текущая ${cur.security_revision}`);
  }
  const rawDir = str(patch?.agent_home_dir).trim();
  const nextDir = rawDir ? validateAgentHomeDir(rawDir) : '';
  const nextRev = cur.security_revision + 1;
  const ts = typeof now === 'function' ? now() : now;
  setAppSetting(db, 'agent_home_settings', { agent_home_dir: nextDir, security_revision: nextRev }, ts);
  const dto = getAgentHomeSettings(db);
  if (typeof emit === 'function') emit('settings.updated', { scope: 'agent_home', ...dto });
  return dto;
}

export function readConfiguredAgentsFile(db, defaultsOpts) {
  const { effective_agent_home_dir: homeDir } = getAgentHomeSettings(db, defaultsOpts);
  if (!homeDir) throw fail(400, 'AGENT_HOME_NOT_CONFIGURED', 'Каталог агента не настроен');
  return readAgentsFile(homeDir);
}

export function saveConfiguredAgentsFile(db, { content, base_sha256 } = {}, defaultsOpts) {
  const { effective_agent_home_dir: homeDir } = getAgentHomeSettings(db, defaultsOpts);
  if (!homeDir) throw fail(400, 'AGENT_HOME_NOT_CONFIGURED', 'Каталог агента не настроен');
  return saveAgentsFile(homeDir, { content, base_sha256 });
}
