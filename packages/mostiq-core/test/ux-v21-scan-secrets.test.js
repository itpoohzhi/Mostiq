import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanBlob, scanRepository } from '../../../scripts/scan-secrets.mjs';

test('scanner detects secrets and never returns matched values', () => {
  const secret = ['glpat', 'abcdefghijklmnopqrstuv'].join('-');
  const reports = scanBlob('config', Buffer.from(`safe\n${secret}\n`));
  assert.equal(reports.length, 1);
  assert.match(reports[0], /config:2: secret \[REDACTED\]/);
  assert.ok(!reports.join().includes(secret));
  for (const prefix of ['ghp_', 'sk-']) assert.equal(scanBlob('x', Buffer.from(prefix + 'a'.repeat(30))).length, 1);
  for (const name of ['MMAUTHTOKEN', 'MM_SEND_IPC_SECRET']) assert.equal(scanBlob('x', Buffer.from(`${name}=${'a'.repeat(32)}`)).length, 1);
  assert.equal(scanBlob('x', Buffer.from('Authorization: Bearer ' + 'x'.repeat(32))).length, 1);
  assert.equal(scanBlob('x', Buffer.from(['-----BEGIN', 'PRIVATE KEY-----'].join(' '))).length, 1);
});
test('scanner rejects blobs exceeding 2 MiB', () => {
  assert.match(scanBlob('large', Buffer.alloc(2 * 1024 * 1024 + 1))[0], /oversized/);
});
test('scanner checks worktree, index, history and clean repositories', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-scan-'));
  const git = (...args) => execFileSync('git', args, { cwd, shell: false, stdio: 'pipe' });
  try {
    git('init');
    fs.writeFileSync(path.join(cwd, 'file'), 'clean'); git('add', 'file');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'clean');
    assert.deepEqual(scanRepository({ cwd, history: true }), []);
    fs.writeFileSync(path.join(cwd, 'file'), ['glpat', 'z'.repeat(32)].join('-'));
    git('add', 'file'); fs.writeFileSync(path.join(cwd, 'file'), 'clean');
    assert.ok(scanRepository({ cwd }).some((r) => r.startsWith('staged/file')));
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture');
    git('add', 'file'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'remove');
    assert.deepEqual(scanRepository({ cwd }), []);
    assert.ok(scanRepository({ cwd, history: true }).some((r) => r.startsWith('history/')));
    fs.writeFileSync(path.join(cwd, 'large'), Buffer.alloc(2 * 1024 * 1024 + 1));
    assert.ok(scanRepository({ cwd }).some((r) => r.includes('oversized')));
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});
