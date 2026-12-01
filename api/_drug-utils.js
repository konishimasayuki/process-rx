// 薬の名前の照合(薬変換表で使う)

// 全角・半角、空白、カッコの種類、ハイフンと長音などの違いをそろえて、同じ薬名なら同じ文字列にする
export function normalizeDrug(s) {
  return String(s ?? "")
    .normalize("NFKC") // 全角英数→半角、㎎→mg など
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[『』]/g, (c) => (c === "『" ? "「" : "」"))
    .replace(/[()[\]{}]/g, "")
    .replace(/[・･·•]/g, "")
    .replace(/[‐‑–—―−－ー]/g, "-"); // 長音(ー)とハイフン類は同じものとして扱う
}

// 変換表(entries)から、薬名に合うものを1つ返す。なければ null
//   match: "exact"(既定)  … 正規化したあとの全文が同じとき
//          "contains"     … 変換前の文字が、薬名のどこかに含まれるとき(3文字以上)
// 複数合うときは、全文一致 > 長い変換前 の順で優先する
export function matchDrug(entries, name) {
  const n = normalizeDrug(name);
  if (!n) return null;
  let best = null;
  for (const e of entries || []) {
    const b = normalizeDrug(e.before);
    if (!b) continue;
    const exact = n === b;
    const contains = e.match === "contains" && b.length >= 3 && n.includes(b);
    if (!exact && !contains) continue;
    const score = (exact ? 1_000_000 : 0) + b.length;
    if (!best || score > best.score) best = { entry: e, score };
  }
  return best ? best.entry : null;
}

// 貼り付けた文章を「変換前」「変換後」の組にする。
//   1行に1組。区切りは タブ・→・=>・->・カンマ のどれか
export function parseImportText(text) {
  const rows = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let parts = null;
    for (const sep of ["\t", "→", "=>", "->", ",", "，"]) {
      if (line.includes(sep)) {
        const i = line.indexOf(sep);
        parts = [line.slice(0, i), line.slice(i + sep.length)];
        break;
      }
    }
    if (!parts) continue;
    const before = parts[0].trim();
    const after = parts[1].trim();
    if (!before || !after) continue;
    if (before === "変換前" && after === "変換後") continue; // 見出し行
    rows.push({ before, after });
  }
  return rows;
}
