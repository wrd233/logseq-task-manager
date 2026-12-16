export function renderCapDots(count: number, limit: number, accent = false): string {
  const safeLimit = Math.max(1, limit);
  const total = Math.max(count, safeLimit);
  let html = "";
  for (let i = 0; i < total; i++) {
    const cls =
      i < count
        ? i >= safeLimit
          ? "tcs-cap-dot over"
          : accent
            ? "tcs-cap-dot filled"
            : "tcs-cap-dot filled soft"
        : "tcs-cap-dot";
    html += `<span class="${cls}"></span>`;
  }
  return `<span class="tcs-cap-dots" title="${count} / ${safeLimit}" aria-label="容量 ${count} / ${safeLimit}">${html}</span>`;
}
