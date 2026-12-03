import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemoryDatabase } from '../src/db.js';
import { saveMmSession, syncMmReadOnly } from '../src/mm-session.js';
import { listTeamsWithCounts } from '../src/teams-store.js';

describe('mm-session multi-workspace RO sync (REQ-05)', () => {
  for (const [team_id, status, code] of [
    ['bad/team', 400, 'INVALID_TEAM_ID'],
    ['unknown-team', 404, 'TEAM_NOT_FOUND'],
  ]) {
    it(`rejects explicit team ${team_id} without syncing other teams`, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-team-validation-'));
      const db = openMemoryDatabase();
      t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
      const seen = [];
      const fetchImpl = async (url) => {
        seen.push(String(url));
        const payload = String(url).endsWith('/teams')
          ? [{ id: 'known-team', name: 'known' }] : { id: 'u-me', username: 'me' };
        return { ok: true, status: 200, json: async () => payload };
      };
      await saveMmSession(db, dir, { token: 'tok-ro', verify: false }, { fetchImpl });
      await assert.rejects(
        syncMmReadOnly(db, dir, { fetchImpl, team_id }),
        (error) => error.status === status && error.code === code,
      );
      assert.equal(seen.length, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 0);
    });
  }

  it('syncs >2 teams with GET-only requests, populates channels.team_id, keeps DMs team_id=""', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-sync-teams-'));
    const db = openMemoryDatabase();
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const seenMethods = [];
    const fetchImpl = async (url, opts = {}) => {
      seenMethods.push(opts.method || 'GET');
      const u = String(url);
      const json = async (d) => d;
      if (u.endsWith('/api/v4/users/me')) return { ok: true, status: 200, json: () => json({ id: 'u-me', username: 'me' }) };
      if (u.endsWith('/api/v4/users/me/teams')) {
        return {
          ok: true, status: 200,
          json: () => json([
            { id: 't1', name: 'genai', display_name: 'GenAI' },
            { id: 't2', name: 'sberdev', display_name: 'SBER DEVICES' },
            { id: 't3', name: 'infra', display_name: 'Infra' },
          ]),
        };
      }
      if (u.includes('/teams/t1/channels')) return { ok: true, status: 200, json: () => json([{ id: 'c1', team_id: 't1', type: 'O', name: 'general', display_name: 'General' }, { id: 'c_dm', team_id: 't1', type: 'D', name: 'u-me__u-2', display_name: 'Bob' }]) };
      if (u.includes('/teams/t2/channels')) return { ok: true, status: 200, json: () => json([{ id: 'c2', team_id: 't2', type: 'O', name: 'dev', display_name: 'Dev' }]) };
      if (u.includes('/teams/t3/channels')) return { ok: true, status: 200, json: () => json([{ id: 'c3', team_id: 't3', type: 'P', name: 'ops', display_name: 'Ops' }]) };
      if (u.includes('/posts')) return { ok: true, status: 200, json: () => json({ order: [], posts: {} }) };
      if (u.includes('/categories')) return { ok: true, status: 200, json: () => json({ categories: [] }) };
      return { ok: true, status: 200, json: () => json({}) };
    };

    await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-ro' }, { fetchImpl });
    const res = await syncMmReadOnly(db, dir, { fetchImpl });
    assert.equal(res.ok, true);
    assert.equal(res.teams_synced, 3);
    assert.ok(seenMethods.every((m) => m === 'GET'));

    const teamsRes = listTeamsWithCounts(db);
    assert.equal(teamsRes.total, 3);
    assert.equal(db.prepare('SELECT team_id FROM channels WHERE id=?').get('c1').team_id, 't1');
    assert.equal(db.prepare('SELECT team_id FROM channels WHERE id=?').get('c2').team_id, 't2');
    assert.equal(db.prepare('SELECT team_id FROM channels WHERE id=?').get('c3').team_id, 't3');
    assert.equal(db.prepare('SELECT team_id FROM channels WHERE id=?').get('c_dm').team_id, '');
  });
});
