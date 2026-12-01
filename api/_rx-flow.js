// 薬変換表の追記の流れ(取込・あとから読み取り・やり直しで共通)

import { loadEntries, loadSettings } from "./_drug-store.js";
import { readRxPages } from "./_fax-rx.js";
import { planAnnotations } from "./_rx-annotation.js";

const pickPages = (obj, pages) => Object.fromEntries(pages.filter((n) => obj?.[String(n)] !== undefined).map((n) => [String(n), obj[String(n)]]));
export { pickPages };

// 取込のとき: 変換表があり、追記がオンなら、処方箋のページの薬を読み取り、書き込む文字を決める(変換表が空なら、AIは呼ばない)
export async function prepareAnnotations({ redis, srcDoc, pdfBuffer, groups, turns, remaining }) {
  const settings = await loadSettings(redis);
  if (!settings.enabled) return null;
  const entries = await loadEntries(redis);
  if (entries.length === 0) return null;
  const pages = groups
    .filter((g) => g.kind === "prescription")
    .flatMap((g) => g.pages)
    .map((n) => ({ n, turn: turns[String(n)] || 0 }));
  if (pages.length === 0) return null;
  return readAndPlan({ srcDoc, pdfBuffer, pages, entries, settings, timeoutMs: Math.max(5_000, Math.min(30_000, remaining() - 6_000)) });
}

// 指定ページの薬を読み取り、変換表と照らして、書き込みを決める
//   戻り値: { settings, rx_lines:{ページ:[...]}, annotations:{ページ:[...]}, errors:{ページ:"…"} }
export async function readAndPlan({ srcDoc, pdfBuffer, pages, entries, settings, timeoutMs }) {
  const read = await readRxPages({ srcDoc, pdfBuffer, pages, timeoutMs });
  const rxLines = {};
  const errors = {};
  for (const [n, r] of Object.entries(read)) {
    if (r.lines) rxLines[n] = r.lines;
    else errors[n] = r.error || "読み取りに失敗しました";
  }
  const plan = await planAnnotations(rxLines, entries);
  return { settings, rx_lines: plan.lines, annotations: plan.annotations, errors };
}
