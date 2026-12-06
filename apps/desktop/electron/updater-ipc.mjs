export function registerUpdaterIpc({ ipcMain, updater, isTrustedSender }) {
  for (const [channel, run] of Object.entries({
    'update:check': () => updater.check(true), 'update:download': () => updater.download(),
    'update:install': () => updater.install(), 'update:set-token': (payload) => updater.setToken(payload),
  })) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!event.senderFrame || !isTrustedSender(event) || event.senderFrame !== event.sender.mainFrame) return { status: 'error' };
      if (channel === 'update:set-token') {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
          || Object.keys(payload).some((key) => !['token', 'fromGlab'].includes(key))
          || !((typeof payload.token === 'string' && payload.token.length <= 4096 && !payload.fromGlab)
            || (payload.fromGlab === true && payload.token === undefined))) return { status: 'error' };
      } else if (payload !== undefined && payload !== null) return { status: 'error' };
      try { return await run(payload); } catch { return { status: 'error' }; }
    });
  }
}
