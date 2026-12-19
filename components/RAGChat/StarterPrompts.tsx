const STARTER_PROMPTS = [
  '推荐人工智能入门书籍',
  '给高中生推荐历史阅读书籍',
  '预算 200 元，推荐适合运营学习的书籍',
  '推荐适合书店陈列的畅销科普书籍',
];

export function StarterPrompts({
  isLoading,
  onSelect,
}: {
  isLoading: boolean;
  onSelect: (prompt: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {STARTER_PROMPTS.map((prompt, index) => (
        <button
          key={prompt}
          type="button"
          disabled={isLoading}
          onClick={() => onSelect(prompt)}
          className="prompt-card group"
        >
          <span className="prompt-card-no">{String(index + 1).padStart(2, '0')}</span>
          <span className="prompt-card-text">{prompt}</span>
          <span className="prompt-card-arrow" aria-hidden="true">
            →
          </span>
        </button>
      ))}
    </div>
  );
}