// 「左に処方箋・右に検査情報」が並んだ横長のページの、切る位置を画像から見つける(画像処理を使う)。
// 計画(部品の並び・重複の見分け)は _fax-split-plan.js
//
// 切る位置の決め方(まっすぐな向きにしたページで、中央付近を調べる):
//   0) 画像のノイズ(小さな点)を消す。文字の細い横線は、つながっているので残る
//   1) ページの上から下まで、文字がほとんど無い(3画素以下の)縦の「空白」を探す。文字を切らないよう、一定の幅(約0.7%)以上のものだけ
//   2) 切り取り線(点線・長い線の切れ目・細い縦線)が見つかれば、その右の空白 → 左の空白 の順に探して、その真ん中で切る。
//      処方箋の見出しが、点線を越えて張り出していても、見出しの終わりの先の空白で切れる
//   3) 切り取り線が見つからなければ、中央にいちばん近い空白の真ん中(幅は1.5%以上)
//   4) 安全な空白が無いときは、切らない(null)。文字を切って情報を欠けさせるより、今までどおり、ページ全体を印刷するほうが安全
// 位置は、まっすぐな向きにしたページを左上から 0〜1 に割った割合。

import { renderPage } from "./_pdf-render.js";

const ANALYZE_WIDTH = 900;
const INK_LUMINANCE = 185;
const SPECK_AREA = 12; // これより小さい(面積の)黒い点は、ノイズとして消す
const BLANK_INK = 3; // 列ごとの文字の画素数が、これ以下なら「空白」(画像の細かいノイズの残りを許す)
const SIG_W = 48;
const SIG_H = 64;

// 小さな黒い点(ノイズ)を消した、文字の画像(1=文字)を作る。つながった黒い部分の面積が小さいものを消す
function denoise(gray, W, H) {
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = gray[i] < INK_LUMINANCE ? 1 : 0;
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    // 8方向につながった黒い部分を集める
    let top = 0;
    let count = 0;
    stack[top++] = start;
    seen[start] = 1;
    const members = [];
    while (top > 0) {
      const p = stack[--top];
      count++;
      if (count <= SPECK_AREA) members.push(p);
      const x = p % W;
      const y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const q = ny * W + nx;
          if (ink[q] && !seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        }
      }
    }
    if (count < SPECK_AREA) for (const p of members) ink[p] = 0;
  }
  return ink;
}

// 列ごとの「縦線らしさ」(元の画像で調べる): 長く続く(最長の連続が全高の8%以上)か、短い線が全高にわたって規則的に並ぶ(点線)
function makeLineTest(gray, W, y0, y1) {
  const span = y1 - y0;
  return (x) => {
    let runs = 0;
    let longest = 0;
    let r = 0;
    let ink = 0;
    const seg = new Array(10).fill(0);
    for (let y = y0; y < y1; y++) {
      if (gray[y * W + x] < INK_LUMINANCE) {
        r++;
        ink++;
        seg[Math.min(9, Math.floor(((y - y0) * 10) / span))]++;
      } else if (r) {
        if (r >= 2) runs++;
        longest = Math.max(longest, r);
        r = 0;
      }
    }
    if (r >= 2) runs++;
    longest = Math.max(longest, r);
    const coverage = seg.filter((n) => n >= 0.2 * (span / 10)).length / 10;
    return ink / span >= 0.1 && (longest >= 0.08 * span || (runs >= 12 && coverage >= 0.9));
  };
}

// 戻り値: { cut, how } か、安全な位置が見つからないとき null
//   inkCol: ノイズを消したあとの、列ごとの文字の画素数
export function findCut(gray, W, inkCol, y0, y1) {
  const from = Math.floor(W * 0.38);
  const to = Math.ceil(W * 0.62);
  const mid = W / 2;
  const isLine = makeLineTest(gray, W, y0, y1);
  const blank = (x) => x >= 0 && x < W && inkCol[x] <= BLANK_INK;

  // 文字が1画素も無い縦の空白(連続した列)。一定の幅(約1%)以上のもの。見出しなどの単語のすき間(数画素)は除く
  const minLen = Math.max(6, Math.round(0.0067 * W));
  const runs = [];
  let run = null;
  for (let x = Math.floor(W * 0.30); x <= Math.ceil(W * 0.70); x++) {
    if (blank(x)) {
      if (!run) run = { start: x, end: x };
      run.end = x;
    } else if (run) {
      runs.push(run);
      run = null;
    }
  }
  if (run) runs.push(run);
  const blanks = runs.filter((r) => r.end - r.start + 1 >= minLen);
  const center = (r) => Math.round((r.start + r.end) / 2);

  // 1) 切り取り線(中央に近い順)。線の右の空白(6%以内)→ 左の空白(4%以内)
  const groups = [];
  for (let x = from; x <= to; x++) {
    if (!isLine(x)) continue;
    const g = groups[groups.length - 1];
    if (g && x - g.end <= 2) g.end = x;
    else groups.push({ start: x, end: x });
  }
  const lines = groups.filter((g) => g.end - g.start <= 0.02 * W).sort((a, b) => Math.abs((a.start + a.end) / 2 - mid) - Math.abs((b.start + b.end) / 2 - mid));
  for (const g of lines) {
    const right = blanks.filter((r) => r.start > g.end && r.start - g.end <= 0.06 * W).sort((a, b) => a.start - b.start)[0];
    if (right) return { cut: center(right), how: "line-after" };
    const left = blanks.filter((r) => r.end < g.start && g.start - r.end <= 0.04 * W).sort((a, b) => b.end - a.end)[0];
    if (left) return { cut: center(left), how: "line-before" };
  }

  // 2) 切り取り線が見つからなかったときだけ: 中央にいちばん近い空白(幅1.5%以上)。
  //    線があるのに安全な位置が無いページでは、空白だけで探すと、文字の途中を切るおそれがあるので、切らない
  if (lines.length > 0) return null;
  const wide = blanks.filter((r) => r.end - r.start + 1 >= Math.round(0.015 * W) && r.end >= from && r.start <= to);
  if (!wide.length) return null;
  const dist = (r) => (mid < r.start ? r.start - mid : mid > r.end ? mid - r.end : 0);
  const best = wide.reduce((a, c) => (dist(c) < dist(a) ? c : a));
  return { cut: center(best), how: "gap" };
}

// 切る位置と、右側(検査情報)の「画像の特徴」を求める
//   戻り値: { x: 切る位置(0〜1), m: 左右で捨てる幅(いまは0), sig: 右側の特徴(base64), how } か、安全に切れないとき null
export async function analyzeSplit(doc, pageNumber, turn) {
  const { context, width: W, height: H } = await renderPage(doc, pageNumber, ANALYZE_WIDTH, turn);
  const data = context.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;

  // ノイズを消して、列ごとの文字の画素数を数える(上下の端の3%は除く)
  const ink = denoise(gray, W, H);
  const y0 = Math.floor(H * 0.03);
  const y1 = Math.ceil(H * 0.97);
  const inkCol = new Int32Array(W);
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) n += ink[y * W + x];
    inkCol[x] = n;
  }

  const found = findCut(gray, W, inkCol, y0, y1);
  if (!found) return null;
  const cut = found.cut;

  // 右側(検査情報)を縮めた「文字の濃さ」の並び(重複の見分けに使う)
  const sig = new Uint8Array(SIG_W * SIG_H);
  const left = cut;
  const regionW = Math.max(1, W - left);
  for (let sy = 0; sy < SIG_H; sy++) {
    for (let sx = 0; sx < SIG_W; sx++) {
      const xa = left + Math.floor((sx * regionW) / SIG_W);
      const xb = left + Math.max(xa - left + 1, Math.floor(((sx + 1) * regionW) / SIG_W));
      const ya = Math.floor((sy * H) / SIG_H);
      const yb = Math.max(ya + 1, Math.floor(((sy + 1) * H) / SIG_H));
      let sum = 0;
      let cnt = 0;
      for (let y = ya; y < yb; y++) for (let x = xa; x < Math.min(xb, W); x++) (sum += 255 - gray[y * W + x]), cnt++;
      sig[sy * SIG_W + sx] = cnt ? Math.round(sum / cnt) : 0;
    }
  }
  return {
    x: Math.round((cut / W) * 1000) / 1000,
    m: 0,
    sig: Buffer.from(sig).toString("base64"),
    how: found.how,
  };
}
