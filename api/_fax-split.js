// 「左に処方箋・右に検査情報」が並んだ横長のページの、切る位置を画像から見つける(画像処理を使う)。
// 切る位置は、まっすぐな向きにしたページの中央付近で、文字の無い縦の空白がいちばん広いところ。
// 計画(部品の並び・重複の見分け)は _fax-split-plan.js

import { renderPage } from "./_pdf-render.js";

const ANALYZE_WIDTH = 700;
const INK_LUMINANCE = 185;
const SIG_W = 48;
const SIG_H = 64;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 中央付近で、処方箋と検査情報のあいだの「文字の無い縦の帯」を見つけて、切る位置を決める。
//  文字の無い帯(ページの上から下まで、文字が1つも無い縦の空白)で切れば、処方箋の文字を切り落とすことがない。
//  切り取り線(点線)は捨てない(処方箋の文字が線の位置まで張り出していることがあるため)。
//  1) 中央にいちばん近い「文字の無い縦の帯」(+ 隣の切り取り線)
//  2) 帯が無ければ、文字の量がいちばん少ない列
export function findCut(gray, W, H, density, y0, y1) {
  const span = y1 - y0;
  const from = Math.floor(W * 0.38);
  const to = Math.ceil(W * 0.62);
  const mid = W / 2;

  // 文字の無い縦の帯(中央付近。細すぎる帯は除く)
  const bands = [];
  let run = null;
  for (let x = from; x <= to; x++) {
    if (density[x] <= 0.04) {
      if (!run) run = { start: x, end: x };
      run.end = x;
    } else if (run) {
      bands.push(run);
      run = null;
    }
  }
  if (run) bands.push(run);
  const wide = bands.filter((b) => b.end - b.start + 1 >= Math.max(4, 0.01 * W));

  if (wide.length) {
    // 中央にいちばん近い帯(帯の中に中央があれば距離0)。同じなら、狭いほう(ブロックの間の隙間らしい)
    const dist = (b) => (mid < b.start ? b.start - mid : mid > b.end ? mid - b.end : 0);
    const band = wide.reduce((a, c) => (dist(c) < dist(a) || (dist(c) === dist(a) && c.end - c.start < a.end - a.start) ? c : a));

    // 切る位置は、帯の真ん中(どちらの文字からも遠い)。帯の端は、文字の左端のまばらな列を含むことがあるので使わない。
    // 切り取り線は、捨てない: 処方箋の見出しの文字が、線の位置まで張り出していることがあり、線ごと捨てると文字を削ってしまうため。
    // (線は、帯のどちら側にあっても、そちらの部品に細く残るだけ)
    const center = Math.round((band.start + band.end) / 2);
    const small = Math.min(0.006 * W, (band.end - band.start) / 4);
    return { cut: center, half: small, how: "gap" };
  }

  // 帯が無いとき: 文字の量がいちばん少ない列
  let min = Infinity;
  let cut = mid;
  for (let x = Math.floor(W * 0.42); x <= Math.ceil(W * 0.58); x++) {
    const v = (density[x - 2] + density[x - 1] + density[x] + density[x + 1] + density[x + 2]) / 5;
    if (v < min) {
      min = v;
      cut = x;
    }
  }
  return { cut, half: 0.004 * W, how: "valley" };
}

// 切る位置と、右側(検査情報)の「画像の特徴」を求める
//   戻り値: { x: 切る位置(0〜1), sig: 右側の特徴(base64), how: "gap"|"valley" }
export async function analyzeSplit(doc, pageNumber, turn) {
  const { context, width: W, height: H } = await renderPage(doc, pageNumber, ANALYZE_WIDTH, turn);
  const data = context.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;

  // 列ごとの文字の量(上下の端の3%は除く)
  const y0 = Math.floor(H * 0.03);
  const y1 = Math.ceil(H * 0.97);
  const density = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) if (gray[y * W + x] < INK_LUMINANCE) n++;
    density[x] = n / (y1 - y0);
  }

  const { cut, half, how } = findCut(gray, W, H, density, y0, y1);

  // 右側(検査情報)を縮めた「文字の濃さ」の並び(重複の見分けに使う)
  const sig = new Uint8Array(SIG_W * SIG_H);
  const left = Math.round(cut + half);
  const regionW = W - left;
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
    m: Math.round((half / W) * 1000) / 1000, // 切る位置の左右で捨てる幅
    sig: Buffer.from(sig).toString("base64"),
    how,
  };
}

