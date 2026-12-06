export function registerUpdaterIpc({ ipcMain, updater, isTrustedSender }) {
  const err = (errorCode, errorMessage) => ({ status: 'error', errorCode, errorMessage });
  for (const [channel, run] of Object.entries({
    'update:check': (payload) => updater.check(payload && typeof payload.manual === 'boolean' ? payload.manual : true),
    'update:download': () => updater.download(),
    'update:install': () => updater.install(),
    'update:set-token': (payload) => updater.setToken(payload),
  })) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!event.senderFrame || !isTrustedSender(event) || event.senderFrame !== event.sender.mainFrame) {
        return err('ipc_untrusted', 'Недоверенный отправитель IPC');
      }
      if (channel === 'update:set-token') {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
          || Object.keys(payload).some((key) => !['token', 'fromGlab'].includes(key))
          || !((typeof payload.token === 'string' && payload.token.length <= 4096 && !payload.fromGlab)
            || (payload.fromGlab === true && payload.token === undefined))) {
          return err('invalid_payload', 'Некорректные параметры токена');
        }
      } else if (channel === 'update:check') {
        if (payload !== undefined && payload !== null) {
          if (typeof payload !== 'object' || Array.isArray(payload)
            || Object.keys(payload).some((key) => key !== 'manual')
            || ('manual' in payload && typeof payload.manual !== 'boolean')) {
            return err('invalid_payload', 'Некорректные параметры проверки обновлений');
          }
        }
      } else if (payload !== undefined && payload !== null) {
        return err('invalid_payload', 'Некорректный запрос обновления');
      }
      try {
        return await run(payload);
      } catch (error) {
        if (error?.message === 'Некорректный токен') {
          return { status: 'needs_token', manual: true, errorCode: 'invalid_token', errorMessage: 'Некорректный токен GitLab' };
        }
        return err('updater_failed', 'Ошибка операции обновления');
      }
    });
  }
}
