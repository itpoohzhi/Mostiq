// Вычисляемый безопасный дефолт каталога агента (~/.mostiq/agents) без записи app_settings/security_revision.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateAgentHomeDir } from './path-containment.js';
import { str } from './util.js';

export const DEFAULT_AGENT_HOME_SUBDIR = path.join('.mostiq', 'agents');

export function defaultAgentHomePath(homedir = os.homedir()) {
  const base = str(homedir).trim() || os.homedir();
  return path.join(base, DEFAULT_AGENT_HOME_SUBDIR);
}

export function resolveEffectiveAgentHome(
  storedDir,
  {
    homedir = os.homedir(),
    existsSync = fs.existsSync,
    statSync = fs.statSync,
    validate = validateAgentHomeDir,
  } = {},
) {
  const explicit = str(storedDir).trim();
  if (explicit) {
    return { dir: validate(explicit), source: 'explicit' };
  }
  const candidate = defaultAgentHomePath(homedir);
  try {
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      const checked = validate(candidate);
      return { dir: checked, source: 'default' };
    }
  } catch {
    return { dir: '', source: 'unset' };
  }
  return { dir: '', source: 'unset' };
}
