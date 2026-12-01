// 読み取った薬の行(位置つき)を薬変換表と照らし合わせ、処方箋に書き込む文字を決める

import { matchDrug } from "./_drug-utils.js";
import { textWidth } from "./_annotate.js";

// 書く場所の幅に収まるよう、小さくする。それでも入らなければ2行に分ける
//   戻り値: 書き込みの部品の配列(line: 0=その行と同じ高さ / 1=1行下) か、収まらないとき null
async function fit(text, line) {
  const size0 = line.size_pt;
  const avail = line.free_w_pt;
  const base = { px: line.px, py: line.py, turn: line.turn };
  const w0 = await textWidth(text, size0);
  if (w0 <= avail) return [{ ...base, text, size_pt: size0, line: 0 }];
  const s1 = (size0 * avail) / w0;
  if (s1 >= size0 * 0.62) return [{ ...base, text, size_pt: round(s1), line: 0 }];

  // 2行に分ける: 「 や ( の前で分けるのを優先し、なければほぼ真ん中で
  const chars = [...text];
  let cut = chars.findIndex((c, i) => i >= chars.length * 0.3 && i <= chars.length * 0.7 && (c === "「" || c === "(" || c === "（"));
  if (cut < 0) cut = Math.ceil(chars.length / 2);
  const parts = [chars.slice(0, cut).join(""), chars.slice(cut).join("")].filter(Boolean);
  const sizeTwo = size0 * 0.85;
  const widest = Math.max(...(await Promise.all(parts.map((p) => textWidth(p, sizeTwo)))));
  const s2 = widest <= avail ? sizeTwo : (sizeTwo * avail) / widest;
  if (s2 < size0 * 0.5) return null;
  return parts.map((p, i) => ({ ...base, text: p, size_pt: round(s2), line: i }));
}

const round = (v) => Math.round(v * 100) / 100;

// rxLines: { "1": [{ name, ok, px, py, size_pt, free_w_pt, reason? }] }  ← ページ番号ごと
// 戻り値:
//   lines       … 各行に、変換の結果(status・match_id・after)を付けたもの(画面に表示する・やり直しに使う)
//   annotations … ページ番号ごとの書き込み(PDFに書く)
//   status: "annotated"(追記する) / "no_match"(変換表に無い) / "no_position"(位置が不確か) / "too_long"(長すぎて入らない)
export async function planAnnotations(rxLines, entries) {
  const lines = {};
  const annotations = {};
  for (const [page, list] of Object.entries(rxLines || {})) {
    lines[page] = [];
    for (const line of list || []) {
      const entry = matchDrug(entries, line.name);
      const out = { ...line, match_id: entry?.id, after: entry?.after };
      if (!entry) out.status = "no_match";
      else if (!line.ok) out.status = "no_position";
      else {
        const segments = await fit(entry.after, line);
        if (segments) {
          out.status = "annotated";
          (annotations[page] ||= []).push(...segments);
        } else {
          out.status = "too_long";
        }
      }
      lines[page].push(out);
    }
  }
  return { lines, annotations };
}
