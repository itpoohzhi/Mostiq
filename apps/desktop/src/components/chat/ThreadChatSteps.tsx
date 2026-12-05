import { useState } from 'react';
import type { ChatTurnStep } from '../../api/chatTypes';

const LABELS: Record<string, string> = {
  thinking: 'Размышление',
  tool_call: 'Вызов инструмента',
  tool_result: 'Результат инструмента',
  done: 'Ответ сохранён',
  error: 'Ошибка',
};

function stepKey(step: ChatTurnStep, index: number): string {
  return step.id != null ? String(step.id) : `${step.step ?? index}-${step.type ?? (typeof step.kind === 'string' ? step.kind : '')}`;
}

function detail(value: unknown): string {
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function stepToolName(step: ChatTurnStep): string {
  const raw = step.name ?? step.tool;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Индикатор размышления модели и сворачиваемая трассировка шагов. */
export default function ThreadChatSteps({ steps, running }: { steps: ChatTurnStep[]; running: boolean }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="chat-steps" data-testid="chat-steps" aria-label="Ходы модели" aria-busy={running}>
      <div className="chat-steps__head">
        {running && (
          <span className="chat-thinking" role="status" data-testid="chat-thinking">
            <span className="chat-thinking__dot" aria-hidden="true" />
            <span>Думает…</span>
          </span>
        )}
        <button type="button" className="chat-steps__toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Скрыть ходы' : 'Показать ходы'} ({steps.length})
        </button>
      </div>
      {expanded && (
        <ol className="chat-steps__list">
          {steps.map((step, index) => {
            const toolName = stepToolName(step);
            const output = step.content !== undefined ? step.content : step.result;
            return (
              <li key={stepKey(step, index)} className="chat-steps__item" data-step-type={step.type}>
                <div className="chat-steps__title">
                  <strong>{LABELS[step.type] ?? step.type}</strong>
                  {toolName && <span className="chat-steps__tool">{toolName}</span>}
                </div>
                {step.args !== undefined && <pre className="chat-steps__pre">{detail(step.args)}</pre>}
                {output !== undefined && <pre className="chat-steps__pre">{detail(output)}</pre>}
                {step.error && (
                  <p className="chat-steps__error" role="alert">
                    {step.error.message || step.error.code || 'Не удалось получить ответ'}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
