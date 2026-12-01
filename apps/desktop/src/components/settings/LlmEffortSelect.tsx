import type { ReasoningMode } from '../../api';

const GLOBAL_OPTIONS: { value: ReasoningMode; label: string }[] = [
  { value: 'off', label: 'Без размышлений (быстро)' },
  { value: 'minimal', label: 'Минимум (по умолчанию)' },
  { value: 'low', label: 'Низкий' },
  { value: 'auto', label: 'Авто' },
];

const SEARCH_OPTIONS: { value: '' | ReasoningMode; label: string }[] = [
  { value: '', label: 'Как глобальный' },
  { value: 'off', label: 'Без размышлений (макс. скорость)' },
  { value: 'minimal', label: 'Минимум' },
  { value: 'low', label: 'Низкий' },
  { value: 'auto', label: 'Авто' },
];

interface Props {
  reasoningEffort: ReasoningMode;
  searchReasoningEffort: ReasoningMode | null;
  onChangeReasoning: (value: ReasoningMode) => void;
  onChangeSearchReasoning: (value: ReasoningMode | null) => void;
}

export default function LlmEffortSelect({
  reasoningEffort, searchReasoningEffort, onChangeReasoning, onChangeSearchReasoning,
}: Props) {
  return (
    <div className="llm-effort-fields" data-testid="llm-effort-select">
      <label className="field">
        Уровень размышлений (глобально)
        <select
          aria-label="Уровень размышлений LLM"
          data-testid="llm-reasoning-select"
          value={reasoningEffort}
          onChange={(e) => onChangeReasoning(e.target.value as ReasoningMode)}
        >
          {GLOBAL_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
      <label className="field">
        Размышления для поиска
        <select
          aria-label="Размышления для поиска LLM"
          data-testid="llm-search-reasoning-select"
          value={searchReasoningEffort ?? ''}
          onChange={(e) => onChangeSearchReasoning(e.target.value ? (e.target.value as ReasoningMode) : null)}
        >
          {SEARCH_OPTIONS.map((opt) => <option key={opt.value || 'inherit'} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
    </div>
  );
}
