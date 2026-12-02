// 処方箋の「薬の行」を読み取り、その行の右側に文字を書き込める位置を求める。
//
//  1) ページを、まっすぐな向きの画像にする(倒れているページは向きを直した状態)
//  2) AIに、薬品名と、その位置(おおよその長方形)を答えさせる
//  3) AIの位置は少しずれるので、画像の文字の行を調べて、いちばん近い行に合わせる(補正)
//  4) 薬品名の終わり〜次の文字(数量の列など)の間の「空き」を求め、そこに書く位置と大きさを決める
// 位置に確信が持てない行は、書き込まない(別の薬の横に書いてしまうことを避ける)。

import { callClaude } from "./_fax-ai.js";
import { openPdf, renderPage } from "./_pdf-render.js";
import { normRot, pageGeometry, uprightSize, uprightToPdf } from "./_annotate.js";

const RENDER_WIDTH = 1100;
const INK_LUMINANCE = 185; // これより暗い点を文字の一部とみなす
const MAX_PAGES = 12;

const RX_MODEL = () => process.env.CLAUDE_MODEL_RX || undefined; // 指定がなければ、ふだんのモデル

const SYSTEM = `あなたは調剤薬局のスタッフです。処方箋の画像(1ページ)が渡されます。
処方内容の「薬品名」の行だけを、すべて読み取ってください。

- 薬品名は、印字されたとおりに、規格(mgなど)・剤形・メーカー名(「」の中)まで含めて書く。
- 用法(「1日1回…」「21日分」など)・数量・「内服薬」「外用薬」などの見出し・備考・患者さんの情報は含めない。
- 手書きの文字は含めない(印字された薬品名だけ)。
- 薬品名が2行にわたるときは、name は1つにつなげ、box は最後の行の位置にする。
- box は、その薬品名の文字全体をぴったり囲む長方形 [左, 上, 右, 下]。画像の左上を(0,0)、右下を(1000,1000)とした相対位置。1つの薬品名につき、1行ぶんの高さだけを囲む。
- 薬の行が無いページ(送付状・広告・処方内容の続きが無いページ)は、drugs を空にする。

出力はJSONオブジェクトのみ(前置き・説明・コードフェンスは不要):
{"drugs":[{"name":"ベンズブロマロン錠25mg「NIG」","box":[130,402,520,424]}]}`;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 薬名の「おおよその幅」(全角=1、半角=0.55)。位置の補正が合っているかの目安に使う
function emWidth(name) {
  let w = 0;
  for (const ch of String(name)) w += ch.charCodeAt(0) > 0xff ? 1 : 0.55;
  return w;
}

// ---- 文字の行を調べて、AIが答えた薬品名を、上から順に、合う行へ割り当てる ----
//  1) 薬名の並ぶ範囲で、画像の文字の行(帯)をすべて見つける
//  2) 各行について、左端から続く文字の長さ(薬名の幅)と、その右の空きを調べる
//  3) 薬の順番と行の順番を保ったまま、「位置が近い」「薬名の長さと行の長さが合う」組み合わせを、まとめて選ぶ
//     (AIの位置が全体に1行ずれていても、薬名の長さが合わない行には割り当てない)
//  4) 割り当てた組み合わせが、まだ怪しいもの(長さが合わない・位置が遠い)は取り消す
// 戻り値: drugs と同じ順番の配列。{ ok:true, h, top, bottom, nameStart, nameEnd, freeStart, freeEnd } | { ok:false, reason }

function findBands(gray, W, H, cx0, cx1, ry0, ry1) {
  const minInk = Math.max(2, Math.round(0.012 * (cx1 - cx0 + 1)));
  const bands = [];
  let cur = null;
  let gap = 0;
  for (let y = ry0; y <= ry1; y++) {
    let n = 0;
    for (let x = cx0; x <= cx1; x++) if (gray[y * W + x] < INK_LUMINANCE) n++;
    if (n >= minInk) {
      if (!cur) cur = { top: y, bottom: y };
      cur.bottom = y;
      gap = 0;
    } else if (cur && ++gap > 2) {
      bands.push(cur);
      cur = null;
      gap = 0;
    }
  }
  if (cur) bands.push(cur);
  return bands.filter((b) => b.bottom - b.top + 1 >= 7 && b.bottom - b.top + 1 <= 0.05 * H);
}

// 行の中で、左端(薬名の頭)から横につながっている文字の範囲と、そのあとの空きを求める
function measureBand(gray, W, band, nameX, h) {
  const gapMax = Math.max(14, 2.2 * h); // 【般】の後ろや字間が広い印字でも、薬名を1つのかたまりとして測る
  const runs = [];
  let run = null;
  let colGap = 0;
  for (let x = clamp(Math.floor(nameX - 40), 0, W - 1); x < W; x++) {
    let on = false;
    for (let y = band.top; y <= band.bottom; y++) {
      if (gray[y * W + x] < INK_LUMINANCE) {
        on = true;
        break;
      }
    }
    if (on) {
      if (!run) run = { start: x, end: x };
      run.end = x;
      colGap = 0;
    } else if (run && ++colGap > gapMax) {
      runs.push(run);
      run = null;
      colGap = 0;
    }
  }
  if (run) runs.push(run);
  if (runs.length === 0) return null;
  const name = runs.reduce((a, b) => (Math.abs(b.start - nameX) < Math.abs(a.start - nameX) ? b : a));
  const next = runs[runs.indexOf(name) + 1];
  return { start: name.start, end: name.end, nextStart: next ? next.start : null };
}

const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
};

// 横に長く続く点線・実線の行(左端から右端近くまで、すき間が小さい)を、白に置き換えた複製を返す
function stripRules(gray, W, H, cx0, cx1, ry0, ry1) {
  const out = new Uint8Array(gray);
  cx1 = Math.max(cx1, Math.floor(0.95 * W)); // 薬名の幅だけでなく、表の右端まで見る(薬名の行そのものを罫線と間違えないため)
  const span = cx1 - cx0 + 1;
  const maxGap = Math.max(8, Math.round(0.03 * W));
  for (let y = ry0; y <= ry1; y++) {
    let first = -1;
    let last = -1;
    let prev = -1;
    let worst = 0;
    let n = 0;
    for (let x = cx0; x <= cx1; x++) {
      if (gray[y * W + x] < INK_LUMINANCE) {
        if (first < 0) first = x;
        else worst = Math.max(worst, x - prev - 1);
        prev = x;
        last = x;
        n++;
      }
    }
    if (first >= 0 && last - first + 1 >= 0.85 * span && worst <= maxGap && n >= 0.2 * span) for (let x = cx0; x <= cx1; x++) out[y * W + x] = 255;
  }
  return out;
}

function assignLinesCore(gray, W, H, drugs, dbg, wide = false) {
  const fail = (reason) => drugs.map(() => ({ ok: false, reason }));
  if (drugs.length === 0) return [];
  const boxes = drugs.map((d) => d.box.map((v, i) => (i % 2 === 0 ? (v * W) / 1000 : (v * H) / 1000)));
  const tol = 0.06 * H; // 薬の行を探す範囲(AIの位置の前後)
  const cx0 = clamp(Math.floor(Math.min(...boxes.map((b) => b[0])) - 6), 0, W - 1);
  const cx1 = clamp(Math.ceil(Math.max(...boxes.map((b) => b[2])) + 6), 0, W - 1);
  // wide: AIの縦の位置が大きくずれているときのために、ページ全体から探す(縦の位置は使わず、順番と薬名の長さで決める)
  const ry0 = wide ? 0 : clamp(Math.floor(Math.min(...boxes.map((b) => b[1])) - tol), 0, H - 1);
  const ry1 = wide ? H - 1 : clamp(Math.ceil(Math.max(...boxes.map((b) => b[3])) + tol), 0, H - 1);
  if (cx1 - cx0 < 8) return fail("位置が小さすぎます");

  const nameX = median(boxes.map((b) => b[0])); // 薬名の頭がそろっている位置
  dbg.nameX = Math.round((nameX / W) * 1000);
  gray = stripRules(gray, W, H, cx0, cx1, ry0, ry1); // 表の点線・罫線は、文字の行とくっついて行の幅を狂わせるので、除く
  const allBands = findBands(gray, W, H, cx0, cx1, ry0, ry1)
    .map((b) => ({ ...b, h: b.bottom - b.top + 1, center: (b.top + b.bottom) / 2 }))
    .map((b) => ({ ...b, m: measureBand(gray, W, b, nameX, b.bottom - b.top + 1) }))
    ;
  dbg.all = allBands.filter((b) => b.m).map((b) => [Math.round((b.center / H) * 1000), Math.round((b.m.start / W) * 1000), Math.round((b.m.end / W) * 1000)]);
  const bands = allBands.filter((b) => b.m && Math.abs(b.m.start - nameX) <= 0.05 * W);
  if (bands.length === 0) return fail("その位置に文字の行が見つかりません");

  const ems = drugs.map((d) => emWidth(d.name));
  const nch = drugs.map((d) => [...String(d.name)].length);
  let kk = 0; // 字間(0=つめて印字、大きいほど字の間が広い)
  const expW = (i) => (ems[i] + kk * nch[i]) * em;
  const N = drugs.length;
  const M = bands.length;
  const posRange = (wide ? 0.03 : 0.06) * H; // AIの位置はおおまかなので、広く見る(主な手がかりは、順番と薬名の長さ)
  const SKIP = 2.5; // 割り当てない薬の罰
  let em = median(bands.map((b) => b.h)) * 1.1; // 文字の大きさの初期値(行の高さから)

  // 薬の順番と行の順番を保ったまま、全体でいちばん良い割り当てを選ぶ(ban: 禁止する組み合わせ)
  // wide のとき: AIの縦の位置は、「実際の位置 = a + s × AIの位置」のように、倍率と平行移動でずれていると考え、a と s も一緒に探す
  let mapA = 0;
  let mapS = 1;
  const solve = (ban) => {
    const cost = (i, j) => {
      if (ban && ban[0] === i && ban[1] === j) return Infinity;
      const dist = Math.abs(bands[j].center - (mapA + mapS * ((boxes[i][1] + boxes[i][3]) / 2)));
      const wErr = Math.abs(bands[j].m.end - bands[j].m.start + 1 - expW(i)) / expW(i);
      if (dist > 1.5 * posRange || wErr > (wide ? 0.22 : 0.45)) return Infinity;
      return (3 * dist) / posRange + 4 * wErr; // AIの位置は、行をまたぐほどはずれないので、近さを重く見る
    };
    const dp = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(Infinity));
    const how = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(null));
    for (let j = 0; j <= M; j++) dp[0][j] = 0;
    for (let i = 1; i <= N; i++) {
      for (let j = 0; j <= M; j++) {
        if (dp[i - 1][j] + SKIP < dp[i][j]) {
          dp[i][j] = dp[i - 1][j] + SKIP;
          how[i][j] = "skip";
        }
        if (j > 0) {
          if (dp[i][j - 1] < dp[i][j]) {
            dp[i][j] = dp[i][j - 1];
            how[i][j] = "band";
          }
          const c = cost(i - 1, j - 1);
          if (c !== Infinity && dp[i - 1][j - 1] + c < dp[i][j]) {
            dp[i][j] = dp[i - 1][j - 1] + c;
            how[i][j] = "match";
          }
        }
      }
    }
    const assign = new Array(N).fill(-1);
    for (let i = N, j = M; i > 0 && j >= 0; ) {
      const h = how[i][j];
      if (h === "match") {
        assign[i - 1] = j - 1;
        i--;
        j--;
      } else if (h === "band") j--;
      else i--;
    }
    return { total: dp[N][M], assign };
  };

  // 文字の大きさ(薬名1文字ぶんの幅)の初期値が合っていないと、全部の行が候補から外れてしまう(字間が広い・文字が横長/縦長の印字など)。
  // そこで、「AIの囲んだ幅」と「各行の長さ」から、いろいろな大きさを試して、いちばん良く当てはまるものを選ぶ
  let best = null;
  const models = [];
  if (wide) {
    if (N < 2) return fail("ページ全体からの探索には、薬が2つ以上必要です");
    const yc0 = (boxes[0][1] + boxes[0][3]) / 2;
    const seen = new Set();
    for (let sv = 0.5; sv <= 1.61; sv += 0.05) {
      for (let j0 = 0; j0 < M; j0++) {
        const a = bands[j0].center - sv * yc0;
        const key = `${sv.toFixed(2)}:${Math.round(a / 8)}`;
        if (!seen.has(key)) {
          seen.add(key);
          models.push([a, sv]);
        }
      }
    }
  } else models.push([0, 1]);
  for (const [ma, ms] of models) {
    mapA = ma;
    mapS = ms;
    for (const k of [0, 0.1, 0.2, 0.3, 0.45, 0.6]) {
      const cands = new Set([Math.round(em)]);
      for (let i = 0; i < N; i++) {
        cands.add(Math.round((boxes[i][2] - boxes[i][0]) / (ems[i] + k * nch[i])));
        for (let j = 0; j < M; j++) {
          if (Math.abs(bands[j].center - (mapA + mapS * ((boxes[i][1] + boxes[i][3]) / 2))) <= posRange) cands.add(Math.round((bands[j].m.end - bands[j].m.start + 1) / (ems[i] + k * nch[i])));
        }
      }
      for (const c of cands) {
        if (!(c >= 6)) continue;
        em = c;
        kk = k;
        const r = solve(null);
        if (!best || r.total < best.total - 1e-9) best = { ...r, em: c, k, a: ma, s: ms };
      }
    }
  }
  mapA = best.a;
  mapS = best.s;
  em = best.em;
  kk = best.k;
  for (let round = 0; round < 2; round++) {
    // 割り当てた組み合わせから、実際の文字の大きさを求め直して、もう一度
    const sizes = best.assign.map((j, i) => (j >= 0 ? (bands[j].m.end - bands[j].m.start + 1) / (ems[i] + kk * nch[i]) : null)).filter((v) => v);
    if (sizes.length < 2) break;
    em = median(sizes);
    best = solve(null);
  }

  // 「唯一の答えか」の確認: その組み合わせを禁止して計算し直し、ほぼ同じ良さの別の割り当てがあるなら、曖昧なので書かない
  const AMBIGUOUS = 1.2;
  const used = new Set(best.assign.filter((j) => j >= 0));
  // 「薬の行に書き込める位置」を求める。右に空きが無いときは、すぐ下の行(用法の行など)の、空いているところを探す
  const place = (j, i) => {
    const b = bands[j];
    const freeStart = b.m.end + 0.9 * b.h;
    const freeEnd = (b.m.nextStart ?? 0.96 * W) - 0.5 * b.h;
    if (freeEnd - freeStart >= 3 * b.h) return { ok: true, h: b.h, em, top: b.top, bottom: b.bottom, nameStart: b.m.start, nameEnd: b.m.end, freeStart, freeEnd };
    const nb = bands[j + 1];
    if (nb && !used.has(j + 1) && nb.top - b.bottom <= 2 * b.h && (i + 1 >= N || Math.abs(nb.center - (boxes[Math.min(i + 1, N - 1)][1] + boxes[Math.min(i + 1, N - 1)][3]) / 2) > 0.5 * b.h)) {
      const fs2 = nb.m.end + 0.9 * nb.h;
      const fe2 = (nb.m.nextStart ?? 0.96 * W) - 0.5 * nb.h;
      if (fe2 - fs2 >= 3 * b.h) return { ok: true, below: true, h: b.h, em, top: nb.top, bottom: nb.bottom, nameStart: b.m.start, nameEnd: b.m.end, freeStart: fs2, freeEnd: fe2 };
    }
    return { ok: false, reason: "右にも、すぐ下の行にも、書き込む空きがありません" };
  };
  return drugs.map((d, i) => {
    let j = best.assign[i];
    let fallback = false;
    if (j < 0) {
      // 順番・長さでは決まらないとき: AIが示した位置の真ん中が、ただ1つの文字の行の中に入っているなら、その行とする
      const cy = wide ? -1e9 : (boxes[i][1] + boxes[i][3]) / 2;
      const hit = bands.map((b, k) => k).filter((k) => !used.has(k) && cy >= bands[k].top - 0.4 * bands[k].h && cy <= bands[k].bottom + 0.4 * bands[k].h);
      if (hit.length !== 1) return { ok: false, reason: "薬名の長さと合う文字の行が見つかりません" };
      j = hit[0];
      fallback = true;
      used.add(j);
    }
    const b = bands[j];
    const width = b.m.end - b.m.start + 1;
    if (!fallback && Math.abs(width - expW(i)) / expW(i) > 0.3) return { ok: false, reason: "薬名の長さと文字の行の長さが合いません" };
    if (!fallback) {
      // その行を禁止して計算し直し、「別の行に割り当てる」ほぼ同じ良さの答えがあるなら曖昧。
      // (その薬を割り当てない、という答えは比べない。短い薬名だと、それだけで必ず曖昧になってしまうため)
      const alt = solve([i, j]);
      if (alt.assign[i] >= 0 && alt.total - best.total < AMBIGUOUS) return { ok: false, reason: "近い行と見分けがつきません" };
    }
    return place(j, i);
  });
}

// 診断用の情報(位置が決まらなかった理由を調べるため): AIの位置(‰)と、画像から見つけた文字の行(縦位置‰・左端‰・右端‰)
export function assignLines(gray, W, H, drugs) {
  const dbg = {};
  const res = assignLinesCore(gray, W, H, drugs, dbg);
  // AIの縦の位置は、倍率や平行移動でずれていることがある。ページ全体から、ずれ方も一緒に探した結果を優先し、
  // それで決まらなかった薬だけ、AIの位置のまわりを探した結果を使う
  const res2 = assignLinesCore(gray, W, H, drugs, {}, true);
  const merged = res.map((r, i) => (res2[i].ok ? { ...res2[i], wide: true } : r));
  // 同じ行に2つの薬を割り当てるのはおかしいので、そのような薬は書かない
  const seen = new Map();
  merged.forEach((r, i) => {
    if (!r.ok) return;
    const key = Math.round(r.top);
    seen.set(key, [...(seen.get(key) || []), i]);
  });
  for (const idx of seen.values()) if (idx.length > 1) for (const i of idx) merged[i] = { ok: false, reason: "同じ行に複数の薬が当てはまりました" };
  return merged.map((r, i) => (r.ok ? r : { ...r, dbg: { box: drugs[i].box.map(Math.round), nameX: dbg.nameX, bands: (dbg.all || []).slice(0, 14) } }));
}

function sanitize(drugs) {
  const out = [];
  for (const d of Array.isArray(drugs) ? drugs : []) {
    const name = String(d?.name ?? "").trim();
    const box = Array.isArray(d?.box) ? d.box.map(Number) : [];
    if (!name || name.length > 120 || box.length !== 4 || box.some((v) => !Number.isFinite(v))) continue;
    out.push({ name, box: box.map((v) => clamp(v, 0, 1000)) });
  }
  return out;
}

// 1ページ分: 画像にして、AIに読ませ、位置を補正する
//   戻り値: { lines: [{ name, ok, reason?, px, py, size_pt, free_w_pt }], error? }
async function readOnePage({ doc, srcPage, pageNumber, turn, timeoutMs }) {
  const { canvas, context, width: W, height: H } = await renderPage(doc, pageNumber, RENDER_WIDTH, turn);
  const data = context.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
  const png = canvas.toBuffer("image/png").toString("base64");

  const result = await callClaude({
    system: SYSTEM,
    content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
      { type: "text", text: "この処方箋のページの、薬品名の行をすべて読み取ってください。" },
    ],
    maxTokens: 6_000,
    timeoutMs,
    model: RX_MODEL(),
  });

  const geo = pageGeometry(srcPage);
  const rot = normRot(geo.rotate + turn);
  const up = uprightSize(geo, rot);
  const pxToPt = up.w / W;
  const drugs = sanitize(result.drugs);
  const snaps = assignLines(gray, W, H, drugs);
  const lines = drugs.map((d, i) => {
    const snap = snaps[i];
    if (!snap.ok) {
      // 最後の手段: 文字の行が見つからないときは、AIが答えた位置のまま、薬名のすぐ右に書く(重なってもよい)
      const bh = ((d.box[3] - d.box[1]) * H) / 1000;
      const bx1 = (d.box[2] * W) / 1000;
      if (bh >= 8 && bh <= 0.05 * H && bx1 < 0.9 * W) {
        const fs = bx1 + 0.9 * bh;
        const fe = 0.96 * W;
        const baselineB = (d.box[3] * H) / 1000 - 0.12 * bh;
        const { px, py } = uprightToPdf(fs / W, baselineB / H, rot);
        return { name: d.name, ok: true, guess: true, turn, px, py, size_pt: Math.round(bh * 0.6 * pxToPt * 100) / 100, free_w_pt: Math.round((fe - fs) * pxToPt * 100) / 100, reason: snap.reason, dbg: snap.dbg };
      }
      return { name: d.name, ok: false, reason: snap.reason, dbg: snap.dbg };
    }
    const baseline = snap.bottom - 0.12 * snap.h; // 文字の下端から、字の下がり分を引いた基準線
    const { px, py } = uprightToPdf(snap.freeStart / W, baseline / H, rot);
    return {
      name: d.name,
      ok: true,
      turn, // 読み取ったときの向き(追記の文字は、この向きで内容とそろえて書く。あとで向きを変えても、内容と一緒に回る)
      px,
      py,
      // 文字の大きさは、ページ全体の薬名の文字の大きさ(そろえる)。行の高さだけでは、かなだけの行で小さくなる
      size_pt: Math.round(snap.em * 0.67 * pxToPt * 100) / 100,
      free_w_pt: Math.round((snap.freeEnd - snap.freeStart) * pxToPt * 100) / 100,
    };
  });
  return { lines };
}

// 複数のページを同時に読む。ページごとの失敗は、そのページだけの失敗にする
//   pages: [{ n(ページ番号), turn(「向き」で回した角度) }]
//   戻り値: { "1": { lines:[...] } | { error:"…" } }
export async function readRxPages({ srcDoc, pdfBuffer, pages, timeoutMs = 30_000 }) {
  const result = {};
  const targets = pages.slice(0, MAX_PAGES);
  let doc;
  try {
    doc = await openPdf(pdfBuffer);
    await Promise.all(
      targets.map(async ({ n, turn }) => {
        try {
          result[String(n)] = await readOnePage({ doc, srcPage: srcDoc.getPage(n - 1), pageNumber: n, turn: turn || 0, timeoutMs });
        } catch (err) {
          console.error("rx read failed:", n, err?.kind, String(err));
          result[String(n)] = { error: String(err?.message || err).slice(0, 200) };
        }
      })
    );
  } finally {
    if (doc) await doc.destroy().catch(() => {});
  }
  return result;
}
