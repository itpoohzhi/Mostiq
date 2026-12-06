// AD-001: prepare у core -> нативный диалог по доверенным полям -> HMAC только после «Отправить» -> send.
import { SEND_CONSENT_HEADER, signSendConsent } from './security.mjs';

const PREVIEW_STRING_KEYS = [
  'confirm_token', 'channel_id', 'root_id', 'reply_to_post_id',
  'channel_name', 'recipient_label', 'text_preview', 'text_sha256',
];

// Только доверенные поля из prepare (SQLite ядра) — метки рендерера не показываются (AD-001).
function sendPreviewDialogOptions(preview) {
  const shaShort = preview.text_sha256 ? preview.text_sha256.slice(0, 12) : '—';
  const lenLine = preview.text_truncated
    ? `Показаны первые ${preview.text_preview.length} из ${preview.text_length} символов`
    : `Длина: ${preview.text_length || preview.text_preview.length} символов`;
  return {
    type: 'question',
    buttons: ['Отмена', 'Отправить'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Отправка в Mattermost',
    message: `Отправить сообщение в «${preview.channel_name}»?`,
    detail: `Получатель: ${preview.recipient_label}\n${lenLine} · sha256: ${shaShort}\n\n${preview.text_preview}`,
  };
}

function previewOf(raw) {
  const fields = {};
  for (const key of PREVIEW_STRING_KEYS) {
    fields[key] = typeof raw?.[key] === 'string' ? raw[key] : '';
  }
  fields.text_length = Number.isFinite(Number(raw?.text_length)) ? Number(raw.text_length) : fields.text_preview.length;
  fields.text_truncated = Boolean(raw?.text_truncated);
  return fields;
}

// confirmSendDialog инъектируется юнит-тестами; по умолчанию Electron dialog.showMessageBox.
export async function confirmSendViaCore({ client, confirmSendDialog, sendIpcSecret, env }, payload) {
  const threadId = String(payload.thread_id ?? '').trim();
  const channelId = String(payload.channel_id ?? '').trim();
  const rootId = String(payload.root_id ?? '').trim();
  const replyToPostId = String(payload.reply_to_post_id ?? '').trim();
  const text = String(payload.text ?? '');
  if ((!threadId && !channelId) || !text.trim()) return { ok: false, error_code: 'MM_SEND_INVALID_PAYLOAD' };
  const prepBody = {
    ...(threadId ? { thread_id: threadId } : {}),
    ...(channelId ? { channel_id: channelId } : {}),
    ...(rootId ? { root_id: rootId } : {}),
    ...(replyToPostId ? { reply_to_post_id: replyToPostId } : {}),
    text,
  };
  const preview = previewOf(await client.request('/mm/send/prepare', { method: 'POST', body: prepBody }));
  const decision = await confirmSendDialog(sendPreviewDialogOptions(preview));
  const response = decision && typeof decision === 'object' ? decision.response : decision;
  if (response !== 1) return { cancelled: true };
  const secret = String((typeof sendIpcSecret === 'string' && sendIpcSecret.trim()) || env.MM_SEND_IPC_SECRET || '').trim();
  if (!secret) return { ok: false, error_code: 'MM_SEND_IPC_REQUIRED' };
  const consent = signSendConsent(secret, preview);
  const sendPath = threadId ? `/threads/${encodeURIComponent(threadId)}/send` : `/channels/${encodeURIComponent(channelId)}/send`;
  const sendBody = {
    confirm_token: preview.confirm_token,
    confirmed: true,
    text,
    root_id: preview.root_id,
    ...(preview.reply_to_post_id ? { reply_to_post_id: preview.reply_to_post_id } : {}),
  };
  const sent = await client.request(sendPath, {
    method: 'POST',
    headers: { [SEND_CONSENT_HEADER]: consent },
    body: sendBody,
  });
  return { ok: true, ...(sent && typeof sent === 'object' ? sent : {}) };
}
