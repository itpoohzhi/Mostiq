// Изолированное окно авторизации Mattermost (SSO + OTP):
// использует persist:mm-auth и передаёт MMAUTHTOKEN только в локальный mostiq-core.
import { enableEditShortcuts } from './windows.mjs';

export function normalizeMmLoginUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('Некорректный URL Mattermost');
  const url = new URL(text.startsWith('http') ? text : `https://${text}`);
  if (url.username || url.password || !url.hostname) {
    throw new Error('Некорректный URL Mattermost');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Разрешён только HTTPS (или loopback HTTP для тестов)');
  }
  return { origin: url.origin, startUrl: url.toString() };
}

export async function extractMmTokenFromPartition(ses, mmOrigin) {
  if (!ses?.cookies) return '';
  const host = new URL(mmOrigin).hostname.toLowerCase();
  const list = await ses.cookies.get({ name: 'MMAUTHTOKEN' });
  const hit = Array.isArray(list) ? list.find((c) => {
    if (!c || !c.value) return false;
    const dom = String(c.domain || '').replace(/^\./, '').toLowerCase();
    return !dom || host === dom || host.endsWith(`.${dom}`);
  }) : null;
  if (hit) return String(hit.value);
  const byUrl = await ses.cookies.get({ url: mmOrigin, name: 'MMAUTHTOKEN' });
  const hit2 = Array.isArray(byUrl) ? byUrl.find((c) => c && c.value) : null;
  return hit2 ? String(hit2.value) : '';
}

export async function syncPartitionTokenToCore(ses, mmOrigin, client, explicitToken = '') {
  const token = explicitToken || await extractMmTokenFromPartition(ses, mmOrigin);
  if (!token || !client) return null;
  return client.request('/mm/session', {
    method: 'POST',
    body: { mm_url: mmOrigin, token },
  });
}

export async function clearMmPartitionSession(session, rawUrl) {
  const ses = session?.fromPartition?.('persist:mm-auth');
  if (!ses) return false;
  try {
    if (rawUrl) {
      const { origin } = normalizeMmLoginUrl(rawUrl);
      await ses.cookies?.remove?.(origin, 'MMAUTHTOKEN');
    }
  } catch { /* ignore invalid url during full cleanup */ }
  await ses.clearStorageData?.({ storages: ['cookies', 'localstorage', 'indexdb'] });
  return true;
}

let activeAuthWin = null;

export function openMmAuthWindow({ mmUrl, BrowserWindow, session, client, onUpdated, onSynced, onCancelled }) {
  const { origin, startUrl } = normalizeMmLoginUrl(mmUrl);
  if (activeAuthWin && !activeAuthWin.isDestroyed()) {
    activeAuthWin.focus();
    return activeAuthWin;
  }
  const ses = session.fromPartition('persist:mm-auth');
  const authWin = new BrowserWindow({
    width: 980,
    height: 740,
    title: `Вход в Mattermost — ${origin}`,
    webPreferences: {
      partition: 'persist:mm-auth',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  activeAuthWin = authWin;

  let completed = false;
  let capturing = false;
  const tryCapture = async (explicitToken = '') => {
    if (completed || capturing || authWin.isDestroyed()) return;
    capturing = true;
    try {
      const saved = await syncPartitionTokenToCore(ses, origin, client, explicitToken);
      if (saved && saved.has_session) {
        completed = true;
        onUpdated?.(saved);
        if (!authWin.isDestroyed()) authWin.close();
        try {
          const synced = await client.request('/mm/sync', { method: 'POST', body: { maxChannels: 20, perPage: 30 } });
          onSynced?.(synced);
        } catch { /* пользователь сможет досинхронизировать вручную */ }
      }
    } catch {
      // пользователь ещё проходит OTP/SSO — ждём завершения входа
    } finally {
      capturing = false;
    }
  };

  const onCookieChanged = (_e, cookie) => {
    if (cookie?.name === 'MMAUTHTOKEN' && cookie?.value) void tryCapture(String(cookie.value));
  };
  ses.cookies?.on?.('changed', onCookieChanged);
  ses.webRequest?.onBeforeSendHeaders?.({ urls: [`${origin}/api/v4/*`] }, (details, callback) => {
    const authHdr = details?.requestHeaders?.Authorization || details?.requestHeaders?.authorization || '';
    const match = /^Bearer\s+([^\s]+)$/i.exec(String(authHdr));
    if (match?.[1]) void tryCapture(match[1]);
    callback({ cancel: false });
  });
  const poll = setInterval(() => { void tryCapture(); }, 1000);
  authWin.on('closed', () => {
    clearInterval(poll);
    ses.cookies?.removeListener?.('changed', onCookieChanged);
    ses.webRequest?.onBeforeSendHeaders?.(null);
    if (activeAuthWin === authWin) activeAuthWin = null;
    if (!completed) onCancelled?.();
  });

  const isAllowedNav = (raw) => {
    try { normalizeMmLoginUrl(raw); return true; } catch { return false; }
  };
  enableEditShortcuts(authWin.webContents);
  authWin.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNav(url)) event.preventDefault();
  });
  authWin.webContents.on('did-finish-load', () => { void tryCapture(); });
  authWin.webContents.on('did-navigate', () => { void tryCapture(); });
  authWin.webContents.on('did-navigate-in-page', () => { void tryCapture(); });
  authWin.webContents.on('did-frame-finish-load', () => { void tryCapture(); });
  authWin.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNav(url)) authWin.loadURL(url);
    return { action: 'deny' };
  });

  authWin.loadURL(startUrl);
  return authWin;
}
