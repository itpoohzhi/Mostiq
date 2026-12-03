import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openMemoryDatabase } from '../src/db.js';
import { createHandlers } from '../src/api.js';
import { getUiSettingsV2, updateUiSettingsV2 } from '../src/ui-settings.js';
import { sanitizeAndValidateOverrides } from '../src/ui-overrides.js';

test('UX v4: GET /api/v1/posts/:id/context resolves thread_id/root_id/channel metadata cleanly', () => {
  const db = openMemoryDatabase();
  try {
    db.prepare(`INSERT INTO channels(id, type, name, display_name, resolved_display_name) VALUES (?, ?, ?, ?, ?)`)
      .run('ch-infra', 'O', 'cloud-infra-support', 'Cloud Infra Support', 'Cloud Infra Support');
    db.prepare(`INSERT INTO threads(id, channel_id, root_post_id, title, reply_count, first_post_at, last_post_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('th-root-1', 'ch-infra', 'th-root-1', 'PgBouncer alert', 2, 1000, 2000);
    db.prepare(`INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message, props_json) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('post-reply-99', 'th-root-1', 'ch-infra', 'u-1', 2000, 'Нашли причину', JSON.stringify({ root_id: 'th-root-1' }));

    const handlers = createHandlers({ db, dataDir: '/tmp/mostiq-test' });
    const res = handlers.postContext({ params: ['post-reply-99'] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      ok: true,
      post_id: 'post-reply-99',
      thread_id: 'th-root-1',
      root_id: 'th-root-1',
      channel_id: 'ch-infra',
      channel_type: 'O',
      channel_name: 'Cloud Infra Support',
    });

    assert.throws(
      () => handlers.postContext({ params: ['missing-post'] }),
      (err) => err?.status === 404,
    );
  } finally {
    db.close();
  }
});

test('UX v4: --message-font-size override validates 12..22px and persists across density changes', () => {
  const clean = sanitizeAndValidateOverrides({ '--message-font-size': '17px' }, 'mattermost-denim');
  assert.equal(clean['--message-font-size'], '17px');
  assert.throws(() => sanitizeAndValidateOverrides({ '--message-font-size': '11px' }, 'mattermost-denim'));
  assert.throws(() => sanitizeAndValidateOverrides({ '--message-font-size': '23px' }, 'mattermost-denim'));

  const db = openMemoryDatabase();
  try {
    updateUiSettingsV2(db, {
      schema_version: 2,
      theme: 'mattermost-denim',
      appearance: { density: 'cozy', overrides: { '--message-font-size': '18px' } },
    });
    assert.equal(getUiSettingsV2(db).settings.appearance.overrides['--message-font-size'], '18px');

    updateUiSettingsV2(db, { schema_version: 2, appearance: { density: 'compact' } });
    assert.equal(getUiSettingsV2(db).settings.appearance.overrides['--message-font-size'], '18px');
  } finally {
    db.close();
  }
});
