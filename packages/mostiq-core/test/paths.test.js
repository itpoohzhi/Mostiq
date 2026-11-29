import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveDataDir, resolveIndexPath, ensureDataDir, ensureServerToken, assertWritablePath, isDrivePath } from '../src/paths.js';
import { openDatabase } from '../src/db.js';
import { tmpDataDir, cleanup } from './helpers.js';

test('resolveDataDir: env-переопределение и дефолт по треку', () => {
  assert.equal(resolveDataDir({ MM_CLIENT_DATA_DIR: '/tmp/mm-x' }), '/tmp/mm-x');
  assert.equal(resolveDataDir({ MM_TRACK: 'alpha' }), path.join(homedir(), 'work', 'mm-client-data', 'alpha'));
  assert.equal(resolveIndexPath({ MM_INDEX_DIR: '/tmp/idx' }), '/tmp/idx');
});

test('Drive-пути запрещены для записи', () => {
  const dir = tmpDataDir();
  try {
    assert.ok(isDrivePath(path.join(homedir(), 'Мой диск', 'mm.sqlite')));
    assert.throws(() => assertWritablePath(path.join(homedir(), 'Мой диск', 'mm.sqlite'), dir), /DRIVE_WRITE_FORBIDDEN/);
    assert.throws(() => assertWritablePath('/tmp/other-place/mm.sqlite', dir), /DATA_DIR_ESCAPE/);
    assert.throws(() => openDatabase({ dataDir: path.join(homedir(), 'My Drive', 'mm-data') }), /DRIVE_WRITE_FORBIDDEN/);
    assert.equal(assertWritablePath(path.join(dir, 'ok.sqlite'), dir), path.join(dir, 'ok.sqlite'));
  } finally {
    cleanup(dir);
  }
});

test('ensureDataDir + токен 0600, БД внутри каталога данных', () => {
  const dir = path.join(tmpDataDir(), 'nested');
  try {
    const created = ensureDataDir({ MM_CLIENT_DATA_DIR: dir });
    assert.equal(created, dir);
    const first = ensureServerToken(dir, {});
    const second = ensureServerToken(dir, {});
    assert.equal(first.token, second.token);
    assert.equal(statSync(first.file).mode & 0o777, 0o600);
    assert.ok(first.token.length >= 32);
    const { db, file } = openDatabase({ dataDir: dir });
    assert.ok(file.startsWith(dir));
    assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get('schema_version').value, '1');
    db.close();
  } finally {
    cleanup(path.dirname(dir));
  }
});
