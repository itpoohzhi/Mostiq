// IPC-обработчики пользовательских меню: доверенный mainFrame + живая перестройка строки меню macOS.
import { readCustomMenus, writeCustomMenus } from './custom-menus-store.mjs';

export const CUSTOM_MENUS_CHANNELS = Object.freeze({
  get: 'customMenus:get',
  save: 'customMenus:save',
});

export function registerCustomMenusIpc({ ipcMain, dataDir, isTrustedSender, onMenusUpdated }) {
  const isAuthorized = (event) => Boolean(
    event && event.senderFrame && isTrustedSender(event) && event.senderFrame === event.sender.mainFrame,
  );
  const untrusted = () => ({
    ok: false,
    errorCode: 'IPC_UNTRUSTED',
    errorMessage: 'Недоверенный отправитель IPC',
  });

  ipcMain.handle(CUSTOM_MENUS_CHANNELS.get, async (event) => {
    if (!isAuthorized(event)) return untrusted();
    return readCustomMenus(dataDir);
  });

  ipcMain.handle(CUSTOM_MENUS_CHANNELS.save, async (event, payload) => {
    if (!isAuthorized(event)) return untrusted();
    const result = await writeCustomMenus(dataDir, payload);
    if (result.ok && typeof onMenusUpdated === 'function') {
      await onMenusUpdated(result.config);
    }
    return result;
  });
}
