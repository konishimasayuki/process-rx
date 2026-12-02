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

  // 入らないときは、2行・3行・4行…と、下の行に分ける(「入りませんでした」にはしない)。
  // 「 や ( の前で分けるのを優先し、なければ均等に
  const chars = [...text];
  let last = null;
  for (let n = 2; n <= 4; n++) {
    let parts;
    const cut = chars.findIndex((c, i) => n === 2 && i >= chars.length * 0.3 && i <= chars.length * 0.7 && (c === "「" || c === "(" || c === "（"));
    if (cut > 0) parts = [chars.slice(0, cut).join(""), chars.slice(cut).join("")];
    else {
      const per = Math.ceil(chars.length / n);
      parts = Array.from({ length: n }, (_, k) => chars.slice(k * per, (k + 1) * per).join("")).filter(Boolean);
    }
    const sizeN = size0 * 0.85;
    const widest = Math.max(...(await Promise.all(parts.map((p) => textWidth(p, sizeN)))));
    const sN = widest <= avail ? sizeN : (sizeN * avail) / widest;
    last = parts.map((p, i) => ({ ...base, text: p, size_pt: round(sN), line: i }));
    if (sN >= size0 * 0.5) return last;
  }
  return last; // 小さくなっても、必ず書き込む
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
