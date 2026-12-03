import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openMemoryDatabase } from '../src/db.js';
import { getUiSettingsV2, updateUiSettingsV2 } from '../src/ui-settings.js';
import { sanitizeAndValidateOverrides } from '../src/ui-overrides.js';

test('REQ-10: ui-overrides validates 4 spacing tokens and rejects group-gap > feed-gap - 4', () => {
  const okSanitized = sanitizeAndValidateOverrides({ '--feed-gap': '24px', '--group-gap': '6px' }, 'mattermost-denim');
  assert.equal(okSanitized['--feed-gap'], '24px');
  assert.throws(() => sanitizeAndValidateOverrides({ '--group-gap': '18px' }, 'mattermost-denim'));
  assert.throws(() => sanitizeAndValidateOverrides({ '--bubble-pad-y': '1px' }, 'mattermost-denim'));
  assert.throws(() => sanitizeAndValidateOverrides({ '--bubble-pad-x': '32px' }, 'mattermost-denim'));

  const db = openMemoryDatabase();
  try {
    updateUiSettingsV2(db, {
      schema_version: 2,
      theme: 'mattermost-denim',
      appearance: {
        density: 'cozy',
        overrides: { '--feed-gap': '20px', '--group-gap': '6px', '--bubble-pad-y': '6px', '--bubble-pad-x': '12px' },
      },
    });
    const v2 = getUiSettingsV2(db);
    assert.equal(v2.settings.appearance.overrides['--feed-gap'], '20px');
    assert.equal(v2.settings.appearance.overrides['--group-gap'], '6px');
    assert.equal(v2.capabilities.group_window_ms, 120_000);

    assert.throws(
      () => updateUiSettingsV2(db, {
        schema_version: 2,
        theme: 'mattermost-denim',
        appearance: { density: 'cozy', overrides: { '--feed-gap': '10px', '--group-gap': '8px' } },
      }),
      (err) => err?.status === 400,
    );
  } finally {
    db.close();
  }
});
