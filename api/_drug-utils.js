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

// 規格・量(5mg・10mg・0.25mg・100単位・20% など)を取りのぞく。
// 「ベンズブロマロン錠25mg「NIG」」も「…50mg「NIG」」も、同じ薬の名前(ベンズブロマロン錠「NIG」)として扱うため
const STRENGTH = /\d+(?:\.\d+)?(?:mcg|μg|µg|ug|mg|kg|ml|iu|単位|mm|cm|g|l|%)/g;
export function normalizeDrugLoose(s) {
  return normalizeDrug(s).replace(STRENGTH, "");
}

// 変換表の「重複」の判定に使う印。規格を無視する登録は、規格違いも同じ薬として扱う
export function drugKey(entry) {
  return entry.match === "strict" ? `s|${normalizeDrug(entry.before)}` : `l|${normalizeDrugLoose(entry.before)}`;
}

// 変換表(entries)から、薬名に合うものを1つ返す。なければ null
//   match: "exact"(既定)  … 規格(mg など)をのぞいた薬名の全文が同じとき(5mgでも10mgでも同じ変換)
//          "strict"       … 規格まで含めて、全文が同じとき
//          "contains"     … 変換前の文字が、薬名のどこかに含まれるとき(規格はのぞく・3文字以上)
// 複数合うときは、規格まで一致 > 全文一致 > 一部一致(長い変換前が優先) の順で優先する
export function matchDrug(entries, name) {
  const full = normalizeDrug(name);
  const loose = normalizeDrugLoose(name);
  if (!loose) return null;
  let best = null;
  for (const e of entries || []) {
    let score = 0;
    if (e.match === "strict") {
      const b = normalizeDrug(e.before);
      if (b && b === full) score = 2_000_000 + b.length;
    } else {
      const b = normalizeDrugLoose(e.before);
      if (!b) continue;
      if (b === loose) score = 1_000_000 + b.length;
      else if (e.match === "contains" && b.length >= 3 && loose.includes(b)) score = b.length;
    }
    if (score && (!best || score > best.score)) best = { entry: e, score };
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
