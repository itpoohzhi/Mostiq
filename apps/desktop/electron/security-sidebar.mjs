// Подтверждённые записи presence и бокового меню (HMAC + нативный диалог в Main; секрет не выходит в рендерер).
import { randomBytes } from 'node:crypto';
import { PRESENCE_STATUSES, SEND_CONSENT_HEADER, signStatusConsent } from './security.mjs';

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EMOJI_RE = /^[A-Za-z0-9_+-]{1,64}$/;
const DURATION_RE = /^[A-Za-z0-9_-]{1,32}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const isConfirmed = (d) => d === true || (d && typeof d === 'object' && d.response === 1);

async function runSignedWrite({ dialog, consentStatus, requestPath, method, buildBody, errorCode, client, confirmSendDialog, secret }) {
  const decision = await confirmSendDialog({ type: 'question', defaultId: 0, cancelId: 0, noLink: true, ...dialog });
  if (!isConfirmed(decision)) return { cancelled: true };
  const key = String((typeof secret === 'function' ? secret() : secret) ?? '').trim();
  if (!key) return { ok: false, error_code: 'MM_SEND_IPC_REQUIRED' };
  const fields = { status: consentStatus, ts: Date.now(), nonce: randomBytes(16).toString('hex') };
  const confirmToken = signStatusConsent(key, fields);
  try {
    const res = await client.request(requestPath, {
      method, headers: { [SEND_CONSENT_HEADER]: confirmToken },
      body: { ...buildBody(fields), confirmed: true, confirm_token: confirmToken },
    });
    return { ok: true, res };
  } catch (err) {
    return { ok: false, error_code: err?.code === 'MM_SEND_IPC_REQUIRED' ? 'MM_SEND_IPC_REQUIRED' : errorCode };
  }
}

export async function handleSetStatus({ status, dnd_end_time: dndEndTime, client, confirmSendDialog, secret }) {
  if (typeof status !== 'string' || !PRESENCE_STATUSES.includes(status)) return { ok: false, error_code: 'MM_STATUS_INVALID' };
  let dndEnd = 0;
  if (dndEndTime !== undefined && dndEndTime !== null) {
    const parsed = typeof dndEndTime === 'boolean' || (typeof dndEndTime === 'string' && !dndEndTime.trim()) ? NaN : Number(dndEndTime);
    if (status !== 'dnd' || !Number.isSafeInteger(parsed) || parsed <= 0) return { ok: false, error_code: 'MM_STATUS_INVALID' };
    dndEnd = parsed;
  }
  const out = await runSignedWrite({
    dialog: { buttons: ['Отмена', 'Сменить статус'], title: 'Статус в Mattermost', message: `Сменить ваш статус в Mattermost на «${status}»?` },
    consentStatus: status, requestPath: '/api/presence/me', method: 'PUT',
    buildBody: (f) => ({ ...f, ...(status === 'dnd' && dndEnd > 0 ? { dnd_end_time: dndEnd } : {}) }),
    errorCode: 'MM_STATUS_REQUEST_FAILED', client, confirmSendDialog, secret,
  });
  return out.ok ? { ok: true, status } : out;
}

export async function handleSetCustomStatus({ text, emoji, duration, expires_at: expiresAt, clear, client, confirmSendDialog, secret }) {
  const isClear = Boolean(clear);
  if ((text !== undefined && text !== null && typeof text !== 'string')
    || (emoji !== undefined && emoji !== null && typeof emoji !== 'string')) {
    return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  }
  const cleanText = typeof text === 'string' ? text.trim() : '';
  const cleanEmoji = typeof emoji === 'string' ? emoji.trim().replace(/^:+|:+$/g, '') : '';
  if (cleanText.length > 100 || CONTROL_CHAR_RE.test(cleanText)) return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  if (cleanEmoji && !EMOJI_RE.test(cleanEmoji)) return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  if (duration !== undefined && duration !== null && (typeof duration !== 'string' || !DURATION_RE.test(duration))) {
    return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  }
  const validExpiresAt = expiresAt === undefined || expiresAt === null
    || (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > 0)
    || (typeof expiresAt === 'string' && expiresAt.trim().length > 0 && expiresAt.length <= 64 && !CONTROL_CHAR_RE.test(expiresAt));
  if (!validExpiresAt) return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  if (!isClear && !cleanText && !cleanEmoji) return { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' };
  const out = await runSignedWrite({
    dialog: {
      buttons: ['Отмена', isClear ? 'Сбросить' : 'Установить'],
      title: 'Пользовательский статус в Mattermost',
      message: isClear ? 'Сбросить пользовательский статус в Mattermost?' : `Установить статус «${cleanText || cleanEmoji}» в Mattermost?`,
    },
    consentStatus: isClear ? 'custom_delete' : 'custom', requestPath: '/presence/me/custom', method: isClear ? 'DELETE' : 'PUT',
    buildBody: (f) => ({
      ...f,
      ...(isClear ? {} : {
        text: cleanText,
        emoji: cleanEmoji,
        ...(duration !== undefined && duration !== null ? { duration } : {}),
        ...(expiresAt !== undefined && expiresAt !== null ? { expires_at: expiresAt } : {}),
      }),
    }),
    errorCode: 'MM_CUSTOM_STATUS_REQUEST_FAILED', client, confirmSendDialog, secret,
  });
  return out.ok ? { ok: true, cleared: isClear, custom_status: isClear ? null : { text: cleanText, emoji: cleanEmoji } } : out;
}

export async function handleToggleFavorite({ channelId, teamId, favorite, client, confirmSendDialog, secret }) {
  if (teamId !== undefined && teamId !== null && typeof teamId !== 'string') return { ok: false, error_code: 'MM_SIDEBAR_INVALID' };
  const cleanId = typeof channelId === 'string' ? channelId.trim() : '';
  const cleanTeam = typeof teamId === 'string' ? teamId.trim() : '';
  if (!SAFE_ID_RE.test(cleanId) || (cleanTeam && !SAFE_ID_RE.test(cleanTeam))) {
    return { ok: false, error_code: 'MM_SIDEBAR_INVALID' };
  }
  const nextFav = Boolean(favorite);
  const out = await runSignedWrite({
    dialog: {
      buttons: ['Отмена', nextFav ? 'В избранное' : 'Убрать'], title: 'Избранное в Mattermost',
      message: nextFav ? 'Добавить канал в избранное Mattermost?' : 'Убрать канал из избранного Mattermost?',
    },
    consentStatus: 'sidebar:preferences', requestPath: `/channels/${encodeURIComponent(cleanId)}/favorite`, method: 'POST',
    buildBody: ({ ts, nonce }) => ({ ...(cleanTeam ? { team_id: cleanTeam } : {}), favorite: nextFav, ts, nonce }),
    errorCode: 'MM_SIDEBAR_REQUEST_FAILED', client, confirmSendDialog, secret,
  });
  return out.ok ? { ok: true, channel_id: cleanId, favorite: nextFav } : out;
}

export async function handleMoveChannelCategory({ channelId, teamId, categoryId, displayName, client, confirmSendDialog, secret }) {
  if ((teamId !== undefined && teamId !== null && typeof teamId !== 'string')
    || (displayName !== undefined && displayName !== null && typeof displayName !== 'string')) {
    return { ok: false, error_code: 'MM_SIDEBAR_INVALID' };
  }
  const cleanId = typeof channelId === 'string' ? channelId.trim() : '';
  const cleanCat = typeof categoryId === 'string' ? categoryId.trim() : '';
  const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
  const cleanTeam = typeof teamId === 'string' ? teamId.trim() : '';
  if (!SAFE_ID_RE.test(cleanId)
    || (cleanTeam && !SAFE_ID_RE.test(cleanTeam))
    || (!cleanCat && !cleanName)
    || (cleanCat && !SAFE_ID_RE.test(cleanCat))
    || (cleanName && (cleanName.length > 64 || CONTROL_CHAR_RE.test(cleanName)))) {
    return { ok: false, error_code: 'MM_SIDEBAR_INVALID' };
  }
  const action = cleanName ? 'create' : 'move';
  const out = await runSignedWrite({
    dialog: {
      buttons: ['Отмена', 'Переместить'], title: 'Категория в Mattermost',
      message: cleanName ? `Создать категорию «${cleanName}» и переместить диалог?` : 'Переместить диалог в выбранную категорию Mattermost?',
    },
    consentStatus: `sidebar:${action}`, requestPath: `/channels/${encodeURIComponent(cleanId)}/category`, method: 'POST',
    buildBody: ({ ts, nonce }) => ({
      ...(cleanTeam ? { team_id: cleanTeam } : {}), ...(cleanCat ? { category_id: cleanCat } : {}),
      ...(cleanName ? { display_name: cleanName } : {}), action, ts, nonce,
    }),
    errorCode: 'MM_SIDEBAR_REQUEST_FAILED', client, confirmSendDialog, secret,
  });
  return out.ok ? { ok: true, channel_id: cleanId, ...(out.res?.category_id ? { category_id: out.res.category_id } : {}) } : out;
}
