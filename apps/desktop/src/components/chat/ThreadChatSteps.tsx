import { useState } from 'react';
import type { ChatTurnStep } from '../../api/chatTypes';

const LABELS = { thinking: 'Размышление', tool_call: 'Вызов инструмента', tool_result: 'Результат инструмента', done: 'Ответ сохранён', error: 'Ошибка' };
function stepKey(step: ChatTurnStep, index: number): string {
  return step.id != null ? String(step.id) : `${step.step ?? index}-${step.type ?? (typeof step.kind === 'string' ? step.kind : '')}`;
}
function detail(value: unknown): string {
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}
export default function ThreadChatSteps({ steps, running }: { steps: ChatTurnStep[]; running: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return <section className="chat-steps" data-testid="chat-steps" aria-label="Ходы модели" aria-busy={running}>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? 'Скрыть ходы' : 'Показать ходы'} ({steps.length})</button>
    {expanded && <ol>{steps.map((step, index) => <li key={stepKey(step, index)} data-step-type={step.type}>
      <strong>{LABELS[step.type]}</strong>{step.tool && <span> · {step.tool}</span>}
      {step.args !== undefined && <pre>{detail(step.args)}</pre>}
      {step.result !== undefined && <pre>{detail(step.result)}</pre>}
      {step.error && <p role="alert">{step.error.message || step.error.code || 'Не удалось получить ответ'}</p>}
    </li>)}</ol>}
  </section>;
}
