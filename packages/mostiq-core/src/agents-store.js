// Безопасное чтение и атомарная запись AGENTS.md в каталоге агента.
import { createHash } from 'node:crypto';
import {
  closeSync, constants as fsConstants, fstatSync, fsyncSync,
  lstatSync, openSync, readSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import path from 'node:path';
import { resolveAgentsFileInHome } from './path-containment.js';
import { fail, str } from './util.js';

export const MAX_AGENTS_BYTES = 256 * 1024;
export const MAX_AGENTS_EXCERPT_BYTES = 32 * 1024;

function requireNoFollowFlag() {
  if (typeof fsConstants.O_NOFOLLOW !== 'number' || fsConstants.O_NOFOLLOW === 0) {
    throw fail(500, 'NOFOLLOW_UNSUPPORTED', 'ОС/рантайм не поддерживает O_NOFOLLOW');
  }
  return fsConstants.O_NOFOLLOW;
}

export function clipUtf8Bytes(text, maxBytes = MAX_AGENTS_EXCERPT_BYTES) {
  const s = str(text);
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) {
    return { text: s, truncated: false };
  }
  const buf = Buffer.from(s, 'utf8');
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

function readAllFromFd(fd, size) {
  const buf = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, buf, offset, size - offset, offset);
    if (n === 0) break;
    offset += n;
  }
  return offset === size ? buf : buf.subarray(0, offset);
}

function writeAllToFd(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const n = writeSync(fd, buf, offset, buf.length - offset);
    offset += n;
  }
}

function fsyncDirectory(dirPath) {
  const dirFd = openSync(dirPath, fsConstants.O_RDONLY);
  try {
    fsyncSync(dirFd);
  } finally {
    closeSync(dirFd);
  }
}

function emptyAgentsDto(canonicalHome, filePath) {
  return {
    exists: false,
    home_dir: canonicalHome,
    path: filePath,
    sha256: null,
    content: '',
    excerpt: '',
    size_bytes: 0,
    truncated: false,
  };
}

export function readAgentsFile(homeDir) {
  const filePath = resolveAgentsFileInHome(homeDir);
  const canonicalHome = path.dirname(filePath);
  const noFollow = requireNoFollowFlag();
  let fd;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | noFollow);
  } catch (err) {
    if (err?.code === 'ENOENT') return emptyAgentsDto(canonicalHome, filePath);
    if (err?.code === 'ELOOP') {
      throw fail(403, 'AGENTS_LINK_FORBIDDEN', `AGENTS.md не может быть симлинком: ${filePath}`);
    }
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw fail(403, 'AGENTS_NOT_FILE', 'AGENTS.md не является обычным файлом');
    if (st.nlink > 1) throw fail(403, 'AGENTS_LINK_FORBIDDEN', 'AGENTS.md не может иметь hardlink');
    if (st.size > MAX_AGENTS_BYTES) {
      throw fail(413, 'AGENTS_TOO_LARGE', `AGENTS.md превышает ${MAX_AGENTS_BYTES} байт`);
    }
    const buf = readAllFromFd(fd, st.size);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const content = buf.toString('utf8');
    const { text: excerpt, truncated } = clipUtf8Bytes(content, MAX_AGENTS_EXCERPT_BYTES);
    return {
      exists: true,
      home_dir: canonicalHome,
      path: filePath,
      sha256,
      content,
      excerpt,
      size_bytes: buf.length,
      truncated,
    };
  } finally {
    closeSync(fd);
  }
}

function assertBaseShaMatches(canonicalHome, baseSha256) {
  const current = readAgentsFile(canonicalHome);
  if (current.exists) {
    if (!baseSha256 || baseSha256 !== current.sha256) {
      throw fail(409, 'AGENTS_CONFLICT', 'Конфликт версии AGENTS.md: base_sha256 не совпадает');
    }
    return;
  }
  if (baseSha256 !== null && baseSha256 !== undefined && baseSha256 !== '') {
    throw fail(409, 'AGENTS_CONFLICT', 'AGENTS.md ещё не существует, но передан base_sha256');
  }
}

function assertTargetNotLinkBeforeRename(filePath) {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || st.nlink > 1) {
      throw fail(403, 'AGENTS_LINK_FORBIDDEN', `AGENTS.md стал симлинком/hardlink: ${filePath}`);
    }
    if (!st.isFile()) {
      throw fail(403, 'AGENTS_NOT_FILE', `AGENTS.md не является обычным файлом: ${filePath}`);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export function saveAgentsFile(homeDir, { content, base_sha256 } = {}) {
  const buf = Buffer.from(str(content), 'utf8');
  if (buf.length > MAX_AGENTS_BYTES) {
    throw fail(413, 'AGENTS_TOO_LARGE', `AGENTS.md превышает ${MAX_AGENTS_BYTES} байт`);
  }
  const filePath = resolveAgentsFileInHome(homeDir);
  const canonicalHome = path.dirname(filePath);
  assertBaseShaMatches(canonicalHome, base_sha256);
  const noFollow = requireNoFollowFlag();
  const rand = Math.random().toString(16).slice(2);
  const tmpPath = path.join(canonicalHome, `.AGENTS.md.tmp-${process.pid}-${Date.now()}-${rand}`);
  const fd = openSync(
    tmpPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
    0o600,
  );
  try {
    try {
      writeAllToFd(fd, buf);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    assertTargetNotLinkBeforeRename(filePath);
    renameSync(tmpPath, filePath);
    fsyncDirectory(canonicalHome);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
    throw err;
  }
  return readAgentsFile(canonicalHome);
}
