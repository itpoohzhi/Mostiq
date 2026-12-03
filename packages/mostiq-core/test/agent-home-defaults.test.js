import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemoryDatabase } from '../src/db.js';
import { resolveEffectiveAgentHome } from '../src/agent-home-defaults.js';
import { getAgentHomeSettings, readConfiguredAgentsFile } from '../src/agent-home-settings.js';
import { ensureAgentHome } from '../../../scripts/ensure-agent-home.mjs';

describe('agent-home-defaults & ensure-agent-home (REQ-08)', () => {
  it('resolves default ~/.mostiq/agents without changing stored agent_home_dir or security_revision', (t) => {
    const tmpHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-home-')));
    const db = openMemoryDatabase();
    t.after(() => { db.close(); fs.rmSync(tmpHome, { recursive: true, force: true }); });

    const beforeMissing = getAgentHomeSettings(db, { homedir: tmpHome });
    assert.equal(beforeMissing.agent_home_dir, '');
    assert.equal(beforeMissing.effective_agent_home_dir, '');
    assert.equal(beforeMissing.agent_home_source, 'unset');
    assert.equal(beforeMissing.security_revision, 0);

    const info = ensureAgentHome({ homedir: tmpHome });
    assert.equal(info.dirMode, 0o700);
    assert.equal(info.fileMode, 0o600);
    assert.equal(ensureAgentHome({ homedir: tmpHome, verifyOnly: true }).file, info.file);

    const eff = resolveEffectiveAgentHome('', { homedir: tmpHome });
    assert.equal(eff.source, 'default');
    assert.equal(eff.dir, path.join(tmpHome, '.mostiq', 'agents'));

    const settings = getAgentHomeSettings(db, { homedir: tmpHome });
    assert.equal(settings.agent_home_dir, '');
    assert.equal(settings.security_revision, 0);
    assert.equal(settings.agent_home_source, 'default');
    assert.equal(settings.agents_meta.exists, true);

    const doc = readConfiguredAgentsFile(db, { homedir: tmpHome });
    assert.match(doc.content, /Без явного одобрения человека ты не можешь ничего удалять/);
  });

  it('prefers explicit path over default and rejects Drive paths', (t) => {
    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-custom-home-'));
    t.after(() => fs.rmSync(customDir, { recursive: true, force: true }));
    const explicit = resolveEffectiveAgentHome(customDir);
    assert.equal(explicit.source, 'explicit');
    assert.throws(() => resolveEffectiveAgentHome('/Users/me/Мой диск/agents'));
  });

  it('rejects symlinked home or dangling/valid AGENTS.md symlink BEFORE mutating FS', (t) => {
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-sym-')));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    const driveTarget = path.join(tmpRoot, 'Mobile Documents');
    fs.mkdirSync(driveTarget, { recursive: true });
    const fakeHome = path.join(tmpRoot, 'home-sym');
    fs.symlinkSync(driveTarget, fakeHome);
    assert.throws(() => ensureAgentHome({ homedir: fakeHome }));
    assert.equal(fs.existsSync(path.join(driveTarget, '.mostiq')), false);

    const safeHome = path.join(tmpRoot, 'safe-home');
    const safeAgentsDir = path.join(safeHome, '.mostiq', 'agents');
    fs.mkdirSync(safeAgentsDir, { recursive: true, mode: 0o700 });
    const outsideTarget = path.join(tmpRoot, 'outside-agents.md');
    fs.symlinkSync(outsideTarget, path.join(safeAgentsDir, 'AGENTS.md'));
    assert.throws(() => ensureAgentHome({ homedir: safeHome }));
    assert.equal(fs.existsSync(outsideTarget), false);
  });
});
