// 薬の名前の照合(薬変換表で使う)
//   変換前と薬名が「完全一致」のときだけ、変換する(一部一致・あいまい一致はしない)。
//   ただし、次の違いは無視して、同じ薬として扱う:
//     ・【般】[般]などの印(一般名処方・先発・後発などの目印。カッコの中が4文字までのもの)
//     ・規格・量(5mg・10mg・0.3%・100単位 など)
//     ・全角・半角、空白、カッコの種類、ハイフンと長音の違い
//   メーカー名(「NIG」「サワイ」など)は無視しない(違うメーカーの薬には書き込まない)

// 【般】[般]のような、四角いカッコの短い印(NFKCのあと)
const TAG = /[[【][^[\]【】]{0,4}[\]】]/g;

// 規格・量(5mg・10mg・0.25mg・100単位・20% など)
const STRENGTH = /\d+(?:\.\d+)?(?:mcg|μg|µg|ug|mg|kg|ml|iu|単位|mm|cm|g|l|%)/g;

// 同じ薬名なら、同じ文字列になるようにそろえる(印・規格・全角半角・空白などを無視)
export function normalizeDrug(s) {
  return String(s ?? "")
    .normalize("NFKC") // 全角英数→半角、㎎→mg など
    .toLowerCase()
    .replace(TAG, "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[『』]/g, (c) => (c === "『" ? "「" : "」"))
    .replace(/[()[\]{}]/g, "")
    .replace(/[・･·•]/g, "")
    .replace(/[‐‑–—―−－ー]/g, "-") // 長音(ー)とハイフン類は同じものとして扱う
    .replace(STRENGTH, "");
}

// 変換表の「重複」の判定に使う印
export function drugKey(entry) {
  return normalizeDrug(entry.before);
}

// 変換表(entries)から、薬名と完全に一致する(正規化したあとで同じ)ものを1つ返す。なければ null
export function matchDrug(entries, name) {
  const n = normalizeDrug(name);
  if (!n) return null;
  for (const e of entries || []) {
    if (e.after && normalizeDrug(e.before) === n) return e; // 変換後が未入力の行は、使わない
  }
  return null;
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

// 処方箋の薬名を、変換表の「変換前」として登録する形にする: 【般】などの印・規格(5mgなど)・空白を省く
export function cleanForRegister(name) {
  return String(name ?? "")
    .normalize("NFKC")
    .replace(TAG, "")
    .replace(/[\s\u3000]+/g, "")
    .replace(STRENGTH, "")
    .trim();
}
