// Retry на SQLITE_BUSY / SQLITE_LOCKED для записей main-потока (пока Worker держит writer-lock).
const BUSY_RE = /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i;
const sleepSync = (ms) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
const sleepAsync = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isBusyError(err) {
  const code = String(err?.code ?? err?.errcode ?? '');
  return BUSY_RE.test(code) || BUSY_RE.test(String(err?.message ?? '')) || err?.errcode === 5 || err?.errcode === 6;
}

// Синхронный вариант: до `attempts` попыток с шагом `stepMs` (по умолчанию 5 × 200 мс).
export function withBusyRetry(fn, { attempts = 5, stepMs = 200, sleep = sleepSync } = {}) {
  for (let i = 1; ; i += 1) {
    try { return fn(); } catch (err) {
      if (!isBusyError(err) || i >= attempts) throw err;
      sleep(stepMs);
    }
  }
}

export async function withBusyRetryAsync(fn, { attempts = 5, stepMs = 200, sleep = sleepAsync } = {}) {
  for (let i = 1; ; i += 1) {
    try { return await fn(); } catch (err) {
      if (!isBusyError(err) || i >= attempts) throw err;
      await sleep(stepMs);
    }
  }
}
