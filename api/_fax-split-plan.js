// 「左に処方箋・右に検査情報」が並んだ横長のページを、左右に切って印刷するための計画(画像処理は使わない)。
// 位置は「まっすぐな向きにしたページ」を左上から 0〜1 に割った割合(u: 横, v: 縦)で持つ。

const SIG_W = 48;
const SIG_H = 64;
const SAME_LAB_CORRELATION = 0.92; // 厳しめ: 迷ったら「別の内容」として、両方印刷する

// まっすぐな向きの長方形 → 回転前(ページ本来の向き)の長方形。turn: まっすぐにするために時計回りに回した角度
//   (切り抜きの指定は、回転前の向きで持つため)
export function uprightRectToBase(r, turn) {
  const pt = (u, v) => {
    switch (((turn % 360) + 360) % 360) {
      case 90:
        return { x: v, y: 1 - u };
      case 180:
        return { x: 1 - u, y: 1 - v };
      case 270:
        return { x: 1 - v, y: u };
      default:
        return { x: u, y: v };
    }
  };
  const a = pt(r.x0, r.y0);
  const b = pt(r.x1, r.y1);
  return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}

// 2つの長方形の重なり(なければ a のまま)
export function intersectRects(a, b) {
  if (!b) return a;
  const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
  return r.x1 - r.x0 > 0.02 && r.y1 - r.y0 > 0.02 ? r : a;
}

// ページが、まっすぐな向きにしたとき横長か(横/縦 が比率より大きい)
export function isWideAfterTurn(width, height, rotate, turn, ratio) {
  const rot = (((rotate + turn) % 360) + 360) % 360;
  const [w, h] = rot === 90 || rot === 270 ? [height, width] : [width, height];
  return w / h > ratio;
}

const decode = (b64) => Uint8Array.from(Buffer.from(String(b64 || ""), "base64"));

// 2つの検査情報が、同じ内容か。画像の特徴の相関(スキャンの位置のずれを考えて、縦横に±2マスずらした中でいちばん合うもの)
export function labSimilarity(sigA, sigB) {
  const a = decode(sigA);
  const b = decode(sigB);
  if (a.length !== SIG_W * SIG_H || a.length !== b.length) return 0;
  let best = -1;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = Math.max(0, dy); y < Math.min(SIG_H, SIG_H + dy); y++) {
        for (let x = Math.max(0, dx); x < Math.min(SIG_W, SIG_W + dx); x++) {
          const va = a[y * SIG_W + x];
          const vb = b[(y - dy) * SIG_W + (x - dx)];
          n++; sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const cov = sab - (sa * sb) / n;
      const va = saa - (sa * sa) / n;
      const vb = sbb - (sb * sb) / n;
      if (va > 0 && vb > 0) best = Math.max(best, cov / Math.sqrt(va * vb));
    }
  }
  return best;
}

export const sameLab = (sigA, sigB) => labSimilarity(sigA, sigB) >= SAME_LAB_CORRELATION;

// 1件(患者さん)のページから、印刷する部品の並びを決める。
//   1枚目以降: 各ページの処方箋(左側) → そのあとに、検査情報(右側)。同じ内容の検査情報は、最初の1つだけ
//   戻り値: { indexes, crops, turns } か、分けるページが無いとき null
//     crops の force: 画面の「ページ全体」にしていても、切る位置の指定は守る
//   shift: 画面で、切る位置を左右に動かした量(0〜1の割合。右が+)
export function planSplitParts({ pageIndexes, sourcePages, crops, turns, splits, shift = 0 }) {
  if (!splits || !sourcePages.some((n) => splits[String(n)])) return null;
  const rx = [];
  const lab = [];
  const keptSigs = [];
  sourcePages.forEach((n, k) => {
    const turn = turns?.[String(n)] || 0;
    const ink = crops?.[String(n)] || null; // 文字のある範囲(回転前の向き)
    const sp = splits[String(n)];
    if (!sp) {
      rx.push({ index: pageIndexes[k], crop: ink, turn });
      return;
    }
    const m = sp.m || 0; // 切る位置の左右で捨てる幅(点線・空白)
    const x = Math.min(0.9, Math.max(0.1, sp.x + (Number(shift) || 0)));
    const leftBase = uprightRectToBase({ x0: 0, y0: 0, x1: Math.max(0.05, x - m), y1: 1 }, turn);
    const rightBase = uprightRectToBase({ x0: Math.min(0.95, x + m), y0: 0, x1: 1, y1: 1 }, turn);
    rx.push({ index: pageIndexes[k], crop: { ...intersectRects(leftBase, ink), force: true }, turn });
    if (!keptSigs.some((s) => sameLab(s, sp.sig))) {
      keptSigs.push(sp.sig);
      lab.push({ index: pageIndexes[k], crop: { ...intersectRects(rightBase, ink), force: true }, turn });
    }
  });
  const all = [...rx, ...lab];
  return { indexes: all.map((p) => p.index), crops: all.map((p) => p.crop), turns: all.map((p) => p.turn) };
}
