import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { upsertIngestChannels } from '../src/ingest-channel-upsert.js';

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE channels(
    id TEXT PRIMARY KEY,
    team_id TEXT,
    type TEXT,
    name TEXT,
    display_name TEXT,
    resolved_display_name TEXT,
    peer_user_id TEXT,
    is_muted INTEGER,
    raw_json TEXT,
    updated_at INTEGER
  )`);
  return db;
}

function upsert(db, raw, usersMap = new Map()) {
  return upsertIngestChannels(db, {
    chSeen: new Map([[raw.channel_id, raw]]),
    usersMap,
    resolvedMe: 'me',
    now: 100,
  });
}

test('empty incoming team_id preserves an existing team and a non-empty value updates it', () => {
  const db = createDb();
  const base = {
    channel_id: 'channel-1',
    channel_name: 'general',
    channel_display_name: 'General',
    channel_type: 'O',
    team_id: 'team-a',
  };
  assert.equal(upsert(db, base), 1);
  assert.equal(db.prepare('SELECT team_id FROM channels WHERE id = ?').get(base.channel_id).team_id, 'team-a');

  upsert(db, { ...base, channel_name: 'renamed', team_id: '' });
  const preserved = db.prepare('SELECT team_id, name FROM channels WHERE id = ?').get(base.channel_id);
  assert.equal(preserved.team_id, 'team-a');
  assert.equal(preserved.name, 'renamed');

  upsert(db, { ...base, team_id: 'team-b' });
  assert.equal(db.prepare('SELECT team_id FROM channels WHERE id = ?').get(base.channel_id).team_id, 'team-b');
  db.close();
});

test('direct and group channels never retain a team_id', () => {
  const db = createDb();
  const users = new Map([['peer', { username: 'ivan', first_name: 'Иван', last_name: 'Петров' }]]);
  const dm = {
    channel_id: 'dm-1',
    channel_name: 'me__peer',
    channel_display_name: '',
    channel_type: 'D',
    team_id: 'team-a',
  };
  upsert(db, dm, users);
  upsert(db, dm, users);
  const dmRow = db.prepare('SELECT team_id, peer_user_id, resolved_display_name FROM channels WHERE id = ?').get(dm.channel_id);
  assert.equal(dmRow.team_id, '');
  assert.equal(dmRow.peer_user_id, 'peer');
  assert.equal(dmRow.resolved_display_name, 'Иван Петров');

  upsert(db, {
    channel_id: 'group-1',
    channel_name: 'group',
    channel_display_name: 'Group',
    channel_type: 'G',
    team_id: 'team-a',
  });
  assert.equal(db.prepare('SELECT team_id FROM channels WHERE id = ?').get('group-1').team_id, '');
  db.close();
});
