import { memo } from 'react';

export const ATTACHMENT_PLACEHOLDER_TEXT = 'Вложение алерта (данные не сохранены в архиве)';

/** Компактная muted-строка вместо пустой карточки вложения (ux-contracts §7.2, AD-010). Стили — attachments.css. */
export const AttachmentPlaceholder = memo(function AttachmentPlaceholder() {
  return (
    <div className="msg-attachment--placeholder" data-testid="attachment-placeholder">
      {ATTACHMENT_PLACEHOLDER_TEXT}
    </div>
  );
});

export default AttachmentPlaceholder;
