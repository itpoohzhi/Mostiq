import test from 'node:test';
import assert from 'node:assert/strict';
import {
  linkSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  assertNotDrivePath,
  assertWritablePathStrict,
  expandHome,
  isDrivePathCanonical,
  isDrivePathString,
  resolveAgentsFileInHome,
  resolveCanonicalExisting,
  resolveCanonicalNearestParent,
  validateAgentHomeDir,
} from '../src/path-containment.js';
import {
  clipUtf8Bytes,
  MAX_AGENTS_BYTES,
  MAX_AGENTS_EXCERPT_BYTES,
  readAgentsFile,
  saveAgentsFile,
} from '../src/agents-store.js';
import { cleanup, tmpDataDir } from './helpers.js';

test('expandHome и isDrivePathString распознают маркеры Google Drive', () => {
  assert.equal(expandHome('~'), homedir());
  assert.equal(expandHome('~/sub/file'), path.join(homedir(), 'sub', 'file'));
  assert.equal(isDrivePathString('~/Мой диск/notes'), true);
  assert.equal(isDrivePathString('/Users/x/My Drive/work'), true);
  assert.equal(isDrivePathString('/Users/x/Library/CloudStorage/GoogleDrive-a@b.c/My Drive'), true);
  assert.equal(isDrivePathString('/Users/x/GoogleDrive/folder'), true);
  assert.equal(isDrivePathString('/tmp/normal-workspace/file.txt'), false);
});

test('isDrivePathCanonical и assertNotDrivePath ловят symlink внутри tmp, ведущий в Drive', () => {
  const root = tmpDataDir();
  try {
    const fakeDrive = path.join(root, 'Library', 'CloudStorage', 'GoogleDrive-test@example.com', 'Мой диск');
    mkdirSync(fakeDrive, { recursive: true });
    const linkInTmp = path.join(root, 'harmless-alias');
    symlinkSync(fakeDrive, linkInTmp);

    assert.equal(isDrivePathString(linkInTmp), false);
    assert.equal(isDrivePathCanonical(linkInTmp), true);
    assert.equal(isDrivePathCanonical(path.join(linkInTmp, 'nested', 'AGENTS.md')), true);
    assert.throws(
      () => assertNotDrivePath(path.join(linkInTmp, 'nested', 'AGENTS.md')),
      (err) => err.status === 400 && err.code === 'DRIVE_WRITE_FORBIDDEN',
    );
  } finally {
    cleanup(root);
  }
});

test('resolveCanonicalExisting и resolveCanonicalNearestParent блокируют symlink-сегменты', () => {
  const root = tmpDataDir();
  try {
    const realDir = path.join(root, 'real');
    const outside = path.join(root, 'outside');
    mkdirSync(realDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const escapeLink = path.join(realDir, 'escape');
    symlinkSync(outside, escapeLink);

    assert.equal(resolveCanonicalExisting(realDir), realpathSync(realDir));
    assert.equal(
      resolveCanonicalNearestParent(path.join(realDir, 'new-sub', 'AGENTS.md')),
      path.join(realpathSync(realDir), 'new-sub', 'AGENTS.md'),
    );
    assert.throws(
      () => resolveCanonicalNearestParent(path.join(escapeLink, 'new-sub', 'AGENTS.md')),
      (err) => err.status === 403 && err.code === 'SYMLINK_FORBIDDEN',
    );
  } finally {
    cleanup(root);
  }
});

test('assertWritablePathStrict запрещает symlink escape и выход за пределы baseDir', () => {
  const root = tmpDataDir();
  try {
    const baseDir = path.join(root, 'data');
    const outsideDir = path.join(root, 'outside');
    mkdirSync(baseDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const dirLink = path.join(baseDir, 'link-out');
    symlinkSync(outsideDir, dirLink);
    const fileLink = path.join(baseDir, 'file-link.txt');
    writeFileSync(path.join(outsideDir, 'secret.txt'), 'x');
    symlinkSync(path.join(outsideDir, 'secret.txt'), fileLink);

    assert.throws(
      () => assertWritablePathStrict(path.join(dirLink, 'a.txt'), baseDir),
      (err) => err.status === 403 && err.code === 'SYMLINK_FORBIDDEN',
    );
    assert.throws(
      () => assertWritablePathStrict(fileLink, baseDir),
      (err) => err.status === 403 && err.code === 'SYMLINK_FORBIDDEN',
    );
    assert.throws(
      () => assertWritablePathStrict(path.join(outsideDir, 'a.txt'), baseDir),
      (err) => err.status === 403 && err.code === 'DATA_DIR_ESCAPE',
    );
    assert.equal(
      assertWritablePathStrict(path.join(baseDir, 'sub', 'ok.txt'), baseDir),
      path.join(realpathSync(baseDir), 'sub', 'ok.txt'),
    );
  } finally {
    cleanup(root);
  }
});

test('assertWritablePathStrict запрещает hardlink (nlink > 1)', () => {
  const root = tmpDataDir();
  try {
    const baseDir = path.join(root, 'data');
    const outsideFile = path.join(root, 'outside.txt');
    const hardLink = path.join(baseDir, 'hard.txt');
    mkdirSync(baseDir, { recursive: true });
    writeFileSync(outsideFile, 'secret');
    linkSync(outsideFile, hardLink);

    assert.throws(
      () => assertWritablePathStrict(hardLink, baseDir),
      (err) => err.status === 403 && err.code === 'SYMLINK_FORBIDDEN',
    );
  } finally {
    cleanup(root);
  }
});

test('validateAgentHomeDir отклоняет пустой путь, не-каталог, symlink и Drive', () => {
  const root = tmpDataDir();
  try {
    const realHome = path.join(root, 'agent-home');
    const fileAsHome = path.join(root, 'not-a-dir');
    const linkHome = path.join(root, 'link-home');
    const driveHome = path.join(root, 'My Drive', 'agent');
    mkdirSync(realHome, { recursive: true });
    mkdirSync(driveHome, { recursive: true });
    writeFileSync(fileAsHome, 'hi');
    symlinkSync(realHome, linkHome);

    assert.throws(() => validateAgentHomeDir(''), (err) => err.status === 400 && err.code === 'AGENT_HOME_EMPTY');
    assert.throws(() => validateAgentHomeDir(path.join(root, 'missing')), (err) => err.status === 400 && err.code === 'AGENT_HOME_NOT_DIR');
    assert.throws(() => validateAgentHomeDir(fileAsHome), (err) => err.status === 400 && err.code === 'AGENT_HOME_NOT_DIR');
    assert.throws(() => validateAgentHomeDir(linkHome), (err) => err.status === 400 && err.code === 'AGENT_HOME_SYMLINK_FORBIDDEN');
    assert.throws(() => validateAgentHomeDir(driveHome), (err) => err.status === 400 && err.code === 'AGENT_HOME_DRIVE_FORBIDDEN');
    assert.equal(validateAgentHomeDir(realHome), realpathSync(realHome));
  } finally {
    cleanup(root);
  }
});

test('AGENTS.md symlink и hardlink запрещены (403 AGENTS_LINK_FORBIDDEN)', () => {
  const root = tmpDataDir();
  try {
    const homeA = path.join(root, 'home-sym');
    const homeB = path.join(root, 'home-hard');
    const outside = path.join(root, 'outside.md');
    mkdirSync(homeA, { recursive: true });
    mkdirSync(homeB, { recursive: true });
    writeFileSync(outside, 'secret');

    symlinkSync(outside, path.join(homeA, 'AGENTS.md'));
    linkSync(outside, path.join(homeB, 'AGENTS.md'));

    for (const h of [homeA, homeB]) {
      assert.throws(() => resolveAgentsFileInHome(h), (err) => err.status === 403 && err.code === 'AGENTS_LINK_FORBIDDEN');
      assert.throws(() => readAgentsFile(h), (err) => err.status === 403 && err.code === 'AGENTS_LINK_FORBIDDEN');
      assert.throws(() => saveAgentsFile(h, { content: 'new' }), (err) => err.status === 403 && err.code === 'AGENTS_LINK_FORBIDDEN');
    }
  } finally {
    cleanup(root);
  }
});

test('agents-store: create, mode 0600, readback, optimistic lock 409, >256KiB 413, 32KiB surrogate-safe excerpt', () => {
  const root = tmpDataDir();
  try {
    const home = path.join(root, 'agent');
    mkdirSync(home, { recursive: true });

    const initial = readAgentsFile(home);
    assert.equal(initial.exists, false);
    assert.equal(initial.sha256, null);
    assert.equal(initial.content, '');

    assert.throws(
      () => saveAgentsFile(home, { content: 'x', base_sha256: 'deadbeef' }),
      (err) => err.status === 409 && err.code === 'AGENTS_CONFLICT',
    );

    const created = saveAgentsFile(home, { content: '# Agent\nПривет!' });
    assert.equal(created.exists, true);
    assert.equal(created.content, '# Agent\nПривет!');
    assert.equal(created.truncated, false);
    assert.equal(statSync(created.path).mode & 0o777, 0o600);

    assert.throws(
      () => saveAgentsFile(home, { content: 'overwrite', base_sha256: 'wrong-sha' }),
      (err) => err.status === 409 && err.code === 'AGENTS_CONFLICT',
    );
    assert.throws(
      () => saveAgentsFile(home, { content: 'overwrite' }),
      (err) => err.status === 409 && err.code === 'AGENTS_CONFLICT',
    );

    const emoji = '😀'; // 4 UTF-8 bytes, 2 UTF-16 code units
    const bigEmojiText = 'x'.repeat(MAX_AGENTS_EXCERPT_BYTES - 2) + emoji.repeat(100);
    const updated = saveAgentsFile(home, { content: bigEmojiText, base_sha256: created.sha256 });
    assert.equal(updated.truncated, true);
    assert.ok(Buffer.byteLength(updated.excerpt, 'utf8') <= MAX_AGENTS_EXCERPT_BYTES);
    // Verify no lone surrogates in excerpt
    assert.equal(updated.excerpt.isWellFormed(), true);
    assert.equal(clipUtf8Bytes('a😀', 4).text, 'a');

    const tmpFiles = readdirSync(home).filter((n) => n.startsWith('.AGENTS.md.tmp-'));
    assert.deepEqual(tmpFiles, []);

    const oversized = 'a'.repeat(MAX_AGENTS_BYTES + 1);
    assert.throws(
      () => saveAgentsFile(home, { content: oversized, base_sha256: updated.sha256 }),
      (err) => err.status === 413 && err.code === 'AGENTS_TOO_LARGE',
    );

    writeFileSync(updated.path, oversized);
    assert.throws(
      () => readAgentsFile(home),
      (err) => err.status === 413 && err.code === 'AGENTS_TOO_LARGE',
    );
  } finally {
    cleanup(root);
  }
});
