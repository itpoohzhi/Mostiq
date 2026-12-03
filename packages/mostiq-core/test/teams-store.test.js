import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openMemoryDatabase } from '../src/db.js';
import { computeTeamMonogram, ensureTeamsSchema, listTeamsWithCounts, upsertTeam } from '../src/teams-store.js';

describe('teams-store (REQ-05)', () => {
  it('computes monograms cleanly from display_name or fallback name', () => {
    assert.equal(computeTeamMonogram('SBER DEVICES'), 'SD');
    assert.equal(computeTeamMonogram('GenAI'), 'GE');
    assert.equal(computeTeamMonogram('DevOps_Ops'), 'DO');
  });

  it('upserts teams idempotently and aggregates non-DM unread counts cleanly', () => {
    const db = openMemoryDatabase();
    assert.equal(ensureTeamsSchema(db), true);
    upsertTeam(db, { id: 't1', name: 'genai', display_name: 'GenAI' }, { sortOrder: 1, now: 1000 });
    upsertTeam(db, { id: 't2', name: 'sberdev', display_name: 'SBER DEVICES' }, { sortOrder: 0, now: 1000 });
    upsertTeam(db, { id: 't1', name: 'genai', display_name: 'GenAI Platform' }, { sortOrder: 1, now: 2000 });

    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c1','t1','O','gen','Gen')").run();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c_dm','','D','u1__u2','DM')").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('th1','c1',4,10,100)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('th_dm','c_dm',7,7,200)").run();

    const { teams, total } = listTeamsWithCounts(db);
    assert.equal(total, 2);
    assert.equal(teams[0].id, 't2');
    assert.equal(teams[0].icon_monogram, 'SD');
    assert.equal(teams[0].unread_count, 0);
    assert.equal(teams[1].id, 't1');
    assert.equal(teams[1].display_name, 'GenAI Platform');
    assert.equal(teams[1].channels_count, 1);
    assert.equal(teams[1].unread_count, 4);
    assert.equal(teams[1].unread_threads, 1);
    db.close();
  });

  it('degrades gracefully on readonly legacy db without teams table', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE channels(id TEXT PRIMARY KEY, team_id TEXT, type TEXT, name TEXT, display_name TEXT);');
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, channel_id TEXT, unread_count INTEGER);');
    db.exec("INSERT INTO channels VALUES('c1','t_legacy','O','ops','Ops'); INSERT INTO threads VALUES('th1','c1',2);");
    const res = listTeamsWithCounts(db);
    assert.equal(res.total, 1);
    assert.equal(res.teams[0].id, 't_legacy');
    assert.equal(res.teams[0].unread_count, 2);
    db.close();
  });
});
