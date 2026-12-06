// UX-v19 REQ-05 (RC-5): паритет SSE_EVENT_TYPES между Core (server.js) и desktop-клиентом (api/client.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SSE_EVENT_TYPES } from '../api/client';
import { READ_STATE_EVENTS } from '../hooks/useMarkViewed';

const SERVER_JS = resolve(__dirname, '../../../../packages/mostiq-core/src/server.js');

function parseCoreTypes(): string[] {
  const source = readFileSync(SERVER_JS, 'utf8');
  const body = /export const SSE_EVENT_TYPES = \[([\s\S]*?)\];/.exec(source)?.[1] ?? '';
  return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

describe('SSE_EVENT_TYPES parity (Core ↔ desktop)', () => {
  it('набор событий Core и клиента совпадает (порядок не важен), без дублей', () => {
    const core = parseCoreTypes();
    expect(core.length).toBeGreaterThan(10);
    expect(new Set(core).size).toBe(core.length);
    expect(new Set(SSE_EVENT_TYPES).size).toBe(SSE_EVENT_TYPES.length);
    expect([...core].sort()).toEqual([...SSE_EVENT_TYPES].sort());
  });

  it('содержит события прочтения и CRT: channels.updated, threads.updated, crt.updated, crt.refreshed', () => {
    for (const type of ['channels.updated', 'threads.updated', 'crt.updated', 'crt.refreshed', 'thread_updated', 'channel_viewed']) {
      expect(SSE_EVENT_TYPES as readonly string[]).toContain(type);
      expect(parseCoreTypes()).toContain(type);
    }
  });

  it('все события, на которые подписан UI прочтения, доставляются клиентским EventSource', () => {
    for (const type of READ_STATE_EVENTS) expect(SSE_EVENT_TYPES as readonly string[]).toContain(type);
  });
});
