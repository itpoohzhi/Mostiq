import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '../../..');

test('scripts/check-invariants.mjs проходит статический префлайт с кодом 0', () => {
  const res = spawnSync(process.execPath, [join(ROOT, 'scripts/check-invariants.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `stderr:\n${res.stderr}\nstdout:\n${res.stdout}`);
  assert.match(res.stdout, /check-invariants: PASS/);
});
