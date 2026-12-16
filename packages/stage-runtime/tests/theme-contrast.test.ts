import assert from "node:assert/strict";
import test from "node:test";
import { PAPERS } from "../src/theme-tokens.ts";

function luminance(hex: string) {
  const digits = hex.length === 4 ? hex.slice(1).split("").map((x) => x + x).join("") : hex.slice(1);
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const byte = parseInt(digits.slice(2 * i, 2 * i + 2), 16) / 255;
    return sum + weight * (byte <= 0.04045 ? byte / 12.92 : ((byte + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function contrast(a: string, b: string) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light! + 0.05) / (dark! + 0.05);
}
for (const paper of Object.values(PAPERS)) {
  test("body, date, action, hover and keyword contrast ≥4.5 on " + paper.bg, () => {
    for (const key of ["heading", "fg", "muted", "faint", "primary", "success", "sky", "error", "dusk"] as const) {
      for (const bg of [paper.bg, paper.card, paper.subtle, paper.sidebar]) {
        assert.ok(contrast(paper[key], bg) >= 4.5, key + " on " + bg);
      }
    }
    assert.ok(contrast(paper.primary, paper["primary-fg"]) >= 4.5);
  });
}
