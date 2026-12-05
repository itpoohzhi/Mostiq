// REQ-06 / ux-contracts §7.3: сворачивание длинных алертов (clamp 6 строк) и чип ведущего тега.
// Кнопка-переключатель живёт в футере MessageBubble (Corner Anchoring); здесь только тело.
import { useLayoutEffect, useRef } from 'react';
import { splitLeadingTag } from '../../lib/alertText';
import { MessageBody, type MessageBodyProps } from './MessageBody';

const CLAMP_LINES = 6;
const CLAMP_CHARS = CLAMP_LINES * 60;

/** Фолбэк для среды без layout (jsdom): порог 6 строк × 60 знаков. */
export function isLongAlertFallback(text: string): boolean {
  return text.split('\n').length - 1 >= CLAMP_LINES || text.length > CLAMP_CHARS;
}

export interface ExpandableBodyProps extends MessageBodyProps {
  alertLike?: boolean;
  expanded: boolean;
  clamped: boolean;
  onOverflowChange?: (overflowing: boolean) => void;
}

/** Только представление: текст передаётся в MessageBody без изменений (кроме отделения тега в чип). */
export function ExpandableBody({
  text, alertLike = false, expanded, clamped, onOverflowChange, ...bodyProps
}: ExpandableBodyProps) {
  const clampRef = useRef<HTMLDivElement>(null);
  const lastRef = useRef<boolean | undefined>(undefined);
  const { tag, rest } = alertLike ? splitLeadingTag(text) : { tag: null, rest: text };

  // Новый текст — прежний замер недействителен (родитель мог сбросить своё состояние).
  useLayoutEffect(() => {
    lastRef.current = undefined;
  }, [text]);

  useLayoutEffect(() => {
    const el = clampRef.current;
    if (!el) return undefined;
    const measure = () => {
      // Обычные сообщения людей не сворачиваются: ни замера, ни clamp (F-019).
      if (!alertLike) {
        if (lastRef.current === true) onOverflowChange?.(false);
        lastRef.current = false;
        return;
      }
      // В развёрнутом виде clamp снят и замер невозможен — кнопка «Свернуть» остаётся.
      if (expanded) return;
      // Без clamp-класса переполнения не бывает — временно навешиваем его на время замера.
      const hadClamp = el.classList.contains('message-body--clamped');
      if (!hadClamp) el.classList.add('message-body--clamped');
      const hasLayout = el.clientHeight > 0 || el.scrollHeight > 0;
      const overflow = el.scrollHeight > el.clientHeight;
      if (!hadClamp) el.classList.remove('message-body--clamped');
      const next = hasLayout ? overflow : isLongAlertFallback(rest);
      if (lastRef.current === next) return;
      lastRef.current = next;
      onOverflowChange?.(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, rest, alertLike, expanded, onOverflowChange]);

  return (
    <div className="message-body-expandable">
      <div ref={clampRef} className={alertLike && clamped ? 'message-body--clamped' : 'message-body--expanded'}>
        {tag ? <span className="msg-tag">{`[${tag}]`}</span> : null}
        <MessageBody text={rest} {...bodyProps} />
      </div>
    </div>
  );
}
