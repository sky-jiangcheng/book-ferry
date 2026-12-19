export function RAGChatHeader() {
  return (
    <div className="lib-hero mb-6">
      <span className="lib-hero-watermark" aria-hidden="true">
        書渡
      </span>
      <div className="lib-hero-eyebrow">Book Ferry · 典藏检索</div>
      <h1 className="lib-hero-title">执卷寻书，问渡书海</h1>
      <div className="lib-hero-rule" />
      <p className="lib-hero-sub">
        描述主题、读者、数量、预算或不想出现的内容。系统会先生成查询草稿，确认后再检索。
      </p>
    </div>
  );
}