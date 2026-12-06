// REQ-08/REQ-06: заголовок алерт-треда с пустым message из props.attachments. Чистая функция, без записи.
import { sanitizeAttachments } from './reply-meta.js';
import { parseJson, str } from './util.js';

const oneLine = (v) => str(v).replace(/\s+/g, ' ').trim();

// '' если message непустой или это не алерт; иначе att[0].title → pretext → fallback → 'Алерт · <канал>'.
export function alertThreadTitle(first, channelLabel = '') {
  if (!first || str(first.message).trim()) return '';
  const props = parseJson(first.props_json, {});
  const atts = sanitizeAttachments(props && typeof props === 'object' ? props : {});
  if (str(first.type) !== 'slack_attachment' && atts.length === 0) return '';
  const att = atts[0];
  const text = att ? (oneLine(att.title) || oneLine(att.pretext) || oneLine(att.fallback)) : '';
  if (text) return text;
  const label = oneLine(channelLabel);
  return label ? `Алерт · ${label}` : 'Алерт';
}
