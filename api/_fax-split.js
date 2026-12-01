// 「左に処方箋・右に検査情報」が並んだ横長のページの、切る位置を画像から見つける(画像処理を使う)。
// 切る位置は、まっすぐな向きにしたページの中央付近で、文字の無い縦の空白がいちばん広いところ。
// 計画(部品の並び・重複の見分け)は _fax-split-plan.js

import { renderPage } from "./_pdf-render.js";

const ANALYZE_WIDTH = 700;
const INK_LUMINANCE = 185;
const SIG_W = 48;
const SIG_H = 64;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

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

  // 切る位置を探す。いちばん確かな手がかりは、真ん中の点線(切り取り線)。
  //  1) 点線: 中央付近の列で、短い線の連続が多数ある(長さが短く・数が多く・全体の量が中くらい)
  //  2) なければ、中央付近の、文字の無い縦の空白のうち、いちばん広いもの
  //  3) それも無ければ、文字の量がいちばん少ない列
  let cut;
  let half; // 切る位置の左右で、捨てる幅(点線・空白は、どちらの部品にも入れない)
  let how;
  const span = y1 - y0;
  const isDashed = (x) => {
    let runs = 0;
    let longest = 0;
    let run = 0;
    let ink = 0;
    for (let y = y0; y < y1; y++) {
      if (gray[y * W + x] < INK_LUMINANCE) {
        run++;
        ink++;
      } else if (run) {
        if (run >= 2) runs++;
        longest = Math.max(longest, run);
        run = 0;
      }
    }
    if (run >= 2) runs++;
    longest = Math.max(longest, run);
    const d = ink / span;
    return runs >= 12 && longest <= 0.05 * span && d >= 0.2 && d <= 0.85;
  };
  const dashedFrom = Math.floor(W * 0.38);
  const dashedTo = Math.ceil(W * 0.62);
  const dashed = [];
  for (let x = dashedFrom; x <= dashedTo; x++) if (isDashed(x)) dashed.push(x);
  // 点線は細い(1〜数列)ので、近い列をひとまとまりにして、中央に近いものを選ぶ
  const groups = [];
  for (const x of dashed) {
    const g = groups[groups.length - 1];
    if (g && x - g.end <= 2) g.end = x;
    else groups.push({ start: x, end: x });
  }
  const line = groups.reduce((best, g) => (!best || Math.abs((g.start + g.end) / 2 - W / 2) < Math.abs((best.start + best.end) / 2 - W / 2) ? g : best), null);
  if (line && line.end - line.start <= 0.02 * W) {
    cut = (line.start + line.end) / 2;
    half = (line.end - line.start) / 2 + 0.008 * W;
    how = "line";
  } else {
    const from = Math.floor(W * 0.42);
    const to = Math.ceil(W * 0.58);
    let best = null;
    let run = null;
    for (let x = from; x <= to; x++) {
      if (density[x] <= 0.015) {
        if (!run) run = { start: x, end: x };
        run.end = x;
      } else if (run) {
        if (!best || run.end - run.start > best.end - best.start) best = run;
        run = null;
      }
    }
    if (run && (!best || run.end - run.start > best.end - best.start)) best = run;
    if (best && best.end - best.start >= 3) {
      cut = (best.start + best.end) / 2;
      half = (best.end - best.start) / 2;
      how = "gap";
    } else {
      let min = Infinity;
      cut = W / 2;
      for (let x = from; x <= to; x++) {
        const v = (density[x - 2] + density[x - 1] + density[x] + density[x + 1] + density[x + 2]) / 5;
        if (v < min) {
          min = v;
          cut = x;
        }
      }
      half = 0.004 * W;
      how = "valley";
    }
  }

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

