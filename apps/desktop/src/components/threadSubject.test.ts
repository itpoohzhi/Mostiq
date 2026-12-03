import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clampSubject,
  formatThreadSubject,
  normalizeThreadSubject,
  stripLeadingGreeting,
} from './threadSubject';

interface SubjectCase {
  name: string;
  raw: string;
  subject: string;
  full: string;
  truncated: boolean;
}

interface ClampCase {
  name: string;
  raw: string;
  maxLen: number;
  text: string;
  full: string;
  truncated: boolean;
}

const fixtures = JSON.parse(readFileSync(
  resolve(import.meta.dirname, '../../../../packages/mostiq-core/test/fixtures/thread-subject.cases.json'),
  'utf8',
)) as { subjects: SubjectCase[]; clamps: ClampCase[] };

describe('threadSubject core parity fixtures', () => {
  for (const fixture of fixtures.subjects) {
    it(`normalizes ${fixture.name}`, () => {
      expect(normalizeThreadSubject(fixture.raw)).toEqual({
        subject: fixture.subject,
        full: fixture.full,
        truncated: fixture.truncated,
      });
      expect(formatThreadSubject(fixture.raw)).toBe(fixture.subject);
    });
  }

  for (const fixture of fixtures.clamps) {
    it(`clamps ${fixture.name}`, () => {
      expect(clampSubject(fixture.raw, fixture.maxLen)).toEqual({
        text: fixture.text,
        full: fixture.full,
        truncated: fixture.truncated,
      });
    });
  }
});

it('supports minimum remainder and fallback options', () => {
  expect(stripLeadingGreeting('Привет, как дела?')).toBe('Привет, как дела?');
  expect(formatThreadSubject('Привет, Лёха, коротко', { minRemaining: 2 })).toBe('Коротко');
  expect(normalizeThreadSubject(null, { fallback: 'Без темы' })).toEqual({
    subject: 'Без темы',
    full: '',
    truncated: false,
  });
});
