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
  const list = await ses.cookies.get({ url: mmOrigin, name: 'MMAUTHTOKEN' });
  const hit = Array.isArray(list) ? list.find((c) => c && c.value) : null;
  return hit ? String(hit.value) : '';
}

export async function syncPartitionTokenToCore(ses, mmOrigin, client) {
  const token = await extractMmTokenFromPartition(ses, mmOrigin);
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

export function openMmAuthWindow({ mmUrl, BrowserWindow, session, client, onUpdated }) {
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
  authWin.on('closed', () => { if (activeAuthWin === authWin) activeAuthWin = null; });

  let completed = false;
  const tryCapture = async () => {
    if (completed || authWin.isDestroyed()) return;
    try {
      const saved = await syncPartitionTokenToCore(ses, origin, client);
      if (saved && saved.has_session) {
        completed = true;
        onUpdated?.(saved);
        if (!authWin.isDestroyed()) authWin.close();
      }
    } catch {
      // пользователь ещё проходит OTP/SSO — ждём завершения входа
    }
  };

  const isAllowedNav = (raw) => {
    try { normalizeMmLoginUrl(raw); return true; } catch { return false; }
  };
  enableEditShortcuts(authWin.webContents);
  authWin.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNav(url)) event.preventDefault();
  });
  authWin.webContents.on('did-finish-load', tryCapture);
  authWin.webContents.on('did-navigate', tryCapture);
  authWin.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNav(url)) authWin.loadURL(url);
    return { action: 'deny' };
  });

  authWin.loadURL(startUrl);
  return authWin;
}
