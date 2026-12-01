// これまでに届いた送付状などは、合体した形(A4横に左右2面)で作ってある。
// 「元のまま・A4に1枚」に作り直す(一覧を開いたときに、少しずつ。元のPDFが残っていないものは、そのまま)

import { rebuildItemPdf } from "./fax-layout.js";

export async function migratePlainCovers(redis, items, limit = 4) {
  let done = 0;
  for (const it of items) {
    if (done >= limit) break;
    const kind = it.kind || (it.is_prescription ? "prescription" : "cover");
    if (kind !== "cover" || it.plain_pdf || !it.fax_id) continue;
    done += 1;
    try {
      // 作り直せたとき(rebuildItemPdf が plain_pdf の印・用紙の枚数を更新する)だけ、PDFの更新時刻を新しくする
      if (await rebuildItemPdf(it)) it.pdf_updated_at = new Date().toISOString();
      else it.plain_pdf = true; // 元のPDFが無くて作り直せない。繰り返さないよう、印だけ付ける
    } catch (err) {
      console.error("plain migrate failed:", it.id, err);
      it.plain_pdf = true;
    }
    await redis.set(`fax:item:${it.id}`, JSON.stringify(it), it.demo ? { keepTtl: true } : undefined);
  }
  return done;
}
