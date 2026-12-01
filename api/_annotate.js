// 処方箋のPDFに、文字(薬変換表で変換した薬名)を書き込む。
//
// 位置は「ページの本来の向き(PDFの座標)」を 0〜1 に割った値(px, py。左下が原点)で持つ。
// ページの向き(回転指定・「向き」ボタンで回した角度)に関係なく、あとから向きを変えても、
// 書き込んだ文字は薬の行の右に付いたまま、文字は常にまっすぐ読める向きになる。

import { readFile } from "fs/promises";
import { join } from "path";
import { fileURLToPath } from "url";
import fontkit from "@pdf-lib/fontkit";
import { degrees, rgb } from "pdf-lib";

// 日本語の書体(IPAゴシック。使用許諾は _fonts/IPA-Font-License-v1.0.txt)
// このファイルからの位置で探し、なければ、プロジェクトの作業場所(Vercelでは /var/task)の api/_fonts から探す
const FONT_PATHS = [
  fileURLToPath(new URL("./_fonts/ipag.ttf", import.meta.url)),
  join(process.cwd(), "api", "_fonts", "ipag.ttf"),
];

let fontBytesPromise = null;
let measureFontPromise = null;

export function loadFontBytes() {
  fontBytesPromise ||= (async () => {
    let lastErr;
    for (const path of FONT_PATHS) {
      try {
        return await readFile(path);
      } catch (err) {
        lastErr = err;
      }
    }
    fontBytesPromise = null; // 次回やり直せるように
    throw lastErr;
  })();
  return fontBytesPromise;
}

// 文字の幅(ポイント)を測る。PDFに埋め込まずに、書体だけで計算する
export async function textWidth(text, sizePt) {
  measureFontPromise ||= loadFontBytes().then((b) => fontkit.create(Buffer.from(b)));
  const font = await measureFontPromise;
  return (font.layout(String(text)).advanceWidth * sizePt) / font.unitsPerEm;
}

export const normRot = (a) => ((Math.round((Number(a) || 0) / 90) * 90) % 360 + 360) % 360;

export function pageGeometry(page) {
  const cb = page.getCropBox();
  return { x: cb.x, y: cb.y, w: cb.width, h: cb.height, rotate: normRot(page.getRotation().angle) };
}

// 表示した画面(まっすぐに回した状態)の位置 (u, v: 左上が原点の0〜1) → PDFの座標の割合 (px, py: 左下が原点の0〜1)
// rot: 表示のために時計回りに回している角度(ページの回転指定 + 「向き」で回した角度)
export function uprightToPdf(u, v, rot) {
  switch (normRot(rot)) {
    case 90:
      return { px: v, py: u };
    case 180:
      return { px: 1 - u, py: v };
    case 270:
      return { px: 1 - v, py: 1 - u };
    default:
      return { px: u, py: 1 - v };
  }
}

export function pdfToUpright(px, py, rot) {
  switch (normRot(rot)) {
    case 90:
      return { u: py, v: px };
    case 180:
      return { u: 1 - px, v: py };
    case 270:
      return { u: 1 - py, v: 1 - px };
    default:
      return { u: px, v: 1 - py };
  }
}

// まっすぐに表示したときのページの大きさ(ポイント)
export function uprightSize(geo, rot) {
  return normRot(rot) % 180 === 0 ? { w: geo.w, h: geo.h } : { w: geo.h, h: geo.w };
}

const COLORS = { black: rgb(0, 0, 0), red: rgb(0.8, 0, 0) };

const fontCache = new WeakMap();
async function embedFont(doc) {
  if (!fontCache.has(doc)) {
    doc.registerFontkit(fontkit);
    fontCache.set(doc, doc.embedFont(await loadFontBytes(), { subset: true }));
  }
  return fontCache.get(doc);
}

// srcDoc の各ページに、文字を書き込む。
//   annotations: { "1": [{ text, px, py, size_pt, line, turn }] }  ← ページ番号(1始まり)ごと。line は「何行ぶん下に下げるか」、turn は読み取ったときの向き
//   turns      : { "1": 90 }  ← 「向き」で回した角度(時計回り)
// 同じ srcDoc に同じページを2回書き込まないこと(重ね書きになる)
export async function applyAnnotations(srcDoc, annotations, turns = {}, color = "black") {
  const pages = Object.keys(annotations || {}).filter((n) => (annotations[n] || []).length > 0);
  if (pages.length === 0) return 0;
  const font = await embedFont(srcDoc);
  let count = 0;
  for (const n of pages) {
    const index = Number(n) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= srcDoc.getPageCount()) continue;
    const page = srcDoc.getPage(index);
    const geo = pageGeometry(page);
    for (const seg of annotations[n]) {
      // 文字の向きは、読み取ったときの向き(seg.turn)に合わせる。あとから「向き」を変えても、文字は内容と一緒に回る。
      // 読み取ったときの向きが無い古い記録は、いまの向きに合わせる
      const rot = normRot(geo.rotate + (seg.turn ?? (turns[n] || 0)));
      const theta = (rot * Math.PI) / 180;
      // 「下に○行」は、まっすぐに表示した状態での下向き。PDFの座標では、書き込む向きに合わせて回した向きになる
      const down = (seg.line || 0) * seg.size_pt * 1.15;
      const x = geo.x + seg.px * geo.w + down * Math.sin(theta);
      const y = geo.y + seg.py * geo.h - down * Math.cos(theta);
      page.drawText(seg.text, { x, y, size: seg.size_pt, font, color: COLORS[color] || COLORS.black, rotate: degrees(rot) });
      count += 1;
    }
  }
  return count;
}
