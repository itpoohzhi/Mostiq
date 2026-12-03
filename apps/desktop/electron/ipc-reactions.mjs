import { createHmac } from 'node:crypto';

const SAFE_EMOJI_RE = /^[a-z0-9_+-]{1,64}$/i;
const SAFE_ID_RE = /^[a-z0-9_:-]{1,64}$/i;
const MAX_REACTIONS_PER_SEC = 5;

export function buildReactionDialogOptions({ action, emojiName, preview }) {
  const isRemove = action === 'remove';
  const verb = isRemove ? 'Убрать реакцию' : 'Добавить реакцию';
  const chLabel = preview?.channel_name ? `#${preview.channel_name}` : (preview?.channel_id || 'канал');
  const excerpt = String(preview?.post_excerpt || '').trim().slice(0, 140);
  const detailLines = [
    `Канал: ${chLabel}`,
    `Реакция: :${emojiName}:`,
    excerpt ? `Сообщение: ${excerpt}` : '',
    'Подтверждение запрашивается для каждого действия в Mattermost.',
  ].filter(Boolean);
  return {
    type: 'question',
    buttons: ['Отмена', verb],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Подтверждение действия в Mattermost',
    message: `${verb} :${emojiName}:?`,
    detail: detailLines.join('\n'),
  };
}

export function signReactionConsent(secret, { confirm_token, channel_id, root_id = '', text_sha256 }) {
  const key = String(secret || '').trim();
  if (!key) throw Object.assign(new Error('MM_SEND_IPC_SECRET не настроен'), { code: 'MM_SEND_IPC_REQUIRED' });
  const payload = `${confirm_token}:${channel_id}:${root_id}:${text_sha256}`;
  return createHmac('sha256', key).update(payload).digest('hex');
}

export function createReactionIpcHandler({ callCore, getSecret, showConfirm, now = () => Date.now() }) {
  const recentTimestamps = [];

  return async function handleMmReaction(rawPayload) {
    const postId = String(rawPayload?.postId ?? rawPayload?.post_id ?? '').trim();
    const rawEmoji = String(rawPayload?.emojiName ?? rawPayload?.emoji_name ?? '').trim().replace(/^:|:$/g, '');
    const action = rawPayload?.action === 'remove' ? 'remove' : (rawPayload?.action === 'add' ? 'add' : '');

    if (!SAFE_ID_RE.test(postId) || !SAFE_EMOJI_RE.test(rawEmoji) || !action) {
      return { ok: false, code: 'INVALID_REACTION_PAYLOAD', error: 'Некорректные параметры реакции' };
    }

    const tNow = now();
    while (recentTimestamps.length > 0 && tNow - recentTimestamps[0] >= 1000) {
      recentTimestamps.shift();
    }
    if (recentTimestamps.length >= MAX_REACTIONS_PER_SEC) {
      return { ok: false, code: 'RATE_LIMITED', error: 'Слишком много реакций подряд (лимит 5/сек)' };
    }
    recentTimestamps.push(tNow);

    const prepRes = await callCore('POST', '/api/v1/mm/reactions/prepare', {
      post_id: postId,
      emoji_name: rawEmoji.toLowerCase(),
      action,
    });
    if (!prepRes?.ok || !prepRes.data?.confirm_token) {
      return {
        ok: false,
        code: prepRes?.data?.error || 'REACTION_PREPARE_FAILED',
        error: prepRes?.data?.message || prepRes?.error || 'Не удалось подготовить реакцию',
      };
    }

    const preview = prepRes.data;
    const confirmed = await showConfirm(buildReactionDialogOptions({
      action,
      emojiName: preview.emoji_name || rawEmoji.toLowerCase(),
      preview,
    }));
    if (!confirmed) {
      return { ok: false, cancelled: true };
    }

    const signature = signReactionConsent(getSecret(), preview);
    const execRes = await callCore(
      'POST',
      '/api/v1/mm/reactions/execute',
      {
        post_id: postId,
        emoji_name: preview.emoji_name || rawEmoji.toLowerCase(),
        action,
        confirm_token: preview.confirm_token,
        confirmed: true,
      },
      { 'x-mostiq-send-consent': signature },
    );

    if (!execRes?.ok) {
      return {
        ok: false,
        code: execRes?.data?.error || 'REACTION_EXECUTE_FAILED',
        error: execRes?.data?.message || execRes?.error || 'Не удалось записать реакцию в Mattermost',
      };
    }

    return {
      ok: true,
      reactions: Array.isArray(execRes.data?.reactions) ? execRes.data.reactions : [],
    };
  };
}

export function registerReactionIpc(ipcMain, deps) {
  const { isTrustedSender } = deps || {};
  if (typeof isTrustedSender !== 'function') {
    throw new TypeError('registerReactionIpc требует функцию isTrustedSender (fail-closed)');
  }
  const handler = createReactionIpcHandler(deps);
  ipcMain.handle('mm:reaction', async (event, payload) => {
    if (!isTrustedSender(event)) {
      throw new Error('Недоверенный отправитель IPC');
    }
    return handler(payload);
  });
}
