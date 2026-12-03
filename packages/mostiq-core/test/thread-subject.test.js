import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSubject,
  formatThreadSubject,
  normalizeThreadSubject,
  stripLeadingGreeting,
} from '../src/thread-subject.js';

const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures/thread-subject.cases.json', import.meta.url), 'utf8'),
);

for (const fixture of fixtures.subjects) {
  test(`normalizeThreadSubject: ${fixture.name}`, () => {
    assert.deepEqual(normalizeThreadSubject(fixture.raw), {
      subject: fixture.subject,
      full: fixture.full,
      truncated: fixture.truncated,
    });
    assert.equal(formatThreadSubject(fixture.raw), fixture.subject);
  });
}

for (const fixture of fixtures.clamps) {
  test(`clampSubject: ${fixture.name}`, () => {
    assert.deepEqual(clampSubject(fixture.raw, fixture.maxLen), {
      text: fixture.text,
      full: fixture.full,
      truncated: fixture.truncated,
    });
  });
}

test('greeting stripping honors minimum remainder and fallback', () => {
  assert.equal(stripLeadingGreeting('Привет, как дела?'), 'Привет, как дела?');
  assert.equal(formatThreadSubject('Привет, Лёха, коротко', { minRemaining: 2 }), 'Коротко');
  assert.deepEqual(normalizeThreadSubject('  ', { fallback: 'Без темы' }), {
    subject: 'Без темы',
    full: '',
    truncated: false,
  });
});

test('DM slug guard preserves uppercase dunder identifiers', () => {
  for (const raw of ['TOKEN__EXPIRED', 'MY__CONST']) {
    assert.equal(formatThreadSubject(raw), raw);
  }
  for (const raw of [
    'user-one__user-two', 'u_alpha123__u_beta456', `${'a'.repeat(26)}__${'b'.repeat(26)}`,
  ]) {
    assert.equal(formatThreadSubject(raw, { fallback: 'Без темы' }), 'Без темы');
  }
});

test('truncation uses one ellipsis and respects tiny limits', () => {
  assert.equal(clampSubject('alpha beta gamma', 12).text, 'alpha beta…');
  assert.equal(clampSubject('abcdef', 1).text, '…');
  assert.equal(clampSubject('abcdef', 0).text, '');
});
