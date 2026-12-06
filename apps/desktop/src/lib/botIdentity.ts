// Определение бот-поста и его имени/иконки (REQ-05, ux-contracts §6.1, AD-004).
import type { ThreadMessage } from '../api/types';

export interface BotIdentity {
  isBot: boolean;
  name: string;
  iconUrl: string | null;
  isEmptyAttachment: boolean;
}

export const BOT_FALLBACK_NAME = 'Бот';

type BotSource = Pick<ThreadMessage, 'webhook' | 'props'> & { is_empty_attachment?: boolean };

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Для бот-поста имя и аватар user_id (владельца вебхука) не используются. */
export function resolveBotIdentity(message: BotSource): BotIdentity {
  const webhook = (message.webhook ?? null) as (Record<string, unknown> | null);
  const props = (message.props ?? null) as (Record<string, unknown> | null);
  const webhookName = str(webhook?.override_username);
  const webhookIcon = str(webhook?.override_icon_url);
  const isBot = Boolean(
    webhook?.is_bot || webhookName || webhookIcon
    || props?.from_webhook === true || props?.from_webhook === 'true' || props?.from_bot === true || props?.from_bot === 'true'
    || typeof props?.override_username === 'string',
  );
  if (!isBot) return { isBot: false, name: '', iconUrl: null, isEmptyAttachment: false };
  // Три формы DTO: webhook.*, верхнеуровневый флаг (authorFields.ts), props.*.
  const isEmptyAttachment = webhook?.is_empty_attachment === true
    || message.is_empty_attachment === true
    || props?.is_empty_attachment === true;
  return {
    isBot,
    name: webhookName || str(props?.override_username) || str(props?.bot_display_name) || BOT_FALLBACK_NAME,
    iconUrl: webhookIcon || str(props?.override_icon_url) || null,
    isEmptyAttachment,
  };
}
