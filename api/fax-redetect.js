import { Redis } from "@upstash/redis";
import { PDFDocument } from "pdf-lib";
import { getSession } from "./_session.js";
import { rebuildItemPdf } from "./fax-layout.js";
import { detectOrientations } from "./_fax-orient.js";
import { analyzeSplit } from "./_fax-split.js";
import { isWideAfterTurn } from "./_fax-split-plan.js";
import { WIDE_RATIO } from "./_pdf-utils.js";
import { openPdf } from "./_pdf-render.js";

const redis = Redis.fromEnv();
const ID_RE = /^[A-Za-z0-9_-]+$/;

// 確認・修正の画面から: 処方箋の「向き」と「処方箋 + 検査情報の切り分け」を、もう一度自動で判定する
//   ふだんの大きなモデルで、大きな画像で、向きを見分け直す。向きを直して横長になったページは、半分に切る位置を探す
//   (受信済みのFAXや、向きが直らなかったFAXに使う)
//   { id }
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POSTのみ対応しています" });
  if (!(await getSession(req))) return res.status(401).json({ error: "ログインが必要です" });

  const { id } = req.body || {};
  if (!id || !ID_RE.test(id)) return res.status(400).json({ error: "idが不正です" });
  const raw = await redis.get(`fax:item:${id}`);
  if (!raw) return res.status(404).json({ error: "見つかりません" });
  const record = typeof raw === "string" ? JSON.parse(raw) : raw;
  if ((record.kind || (record.is_prescription ? "prescription" : "")) !== "prescription") {
    return res.status(400).json({ error: "処方箋のみ対応しています" });
  }
  const src = record.fax_id ? await redis.get(`fax:src:${record.fax_id}`) : null;
  if (!src) return res.status(410).json({ error: "元のPDFが残っていないため、判定し直せません(保存期間切れ)" });

  const pdfBuffer = Buffer.from(String(src), "base64");
  const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const pages = record.source_pages || [];

  // 向きを見分け直す(大きなモデル・大きな画像)
  const detected = await detectOrientations(pdfBuffer, srcDoc.getPageCount(), 40_000, { pages, strong: true });
  if (Object.keys(detected).length === 0) {
    return res.status(502).json({ error: "向きを判定できませんでした(AIが混み合っているかもしれません。少し待ってやり直してください)" });
  }
  const turns = { ...(record.turns || {}) };
  for (const [n, t] of Object.entries(detected)) {
    if (t) turns[n] = t;
    else delete turns[n];
  }

  // 向きを直して横長になったページは、半分に切る位置を探す(横長でないページは、切らない)
  const splits = {};
  const doc = await openPdf(pdfBuffer);
  try {
    for (const n of pages) {
      const page = srcDoc.getPage(n - 1);
      const rotate = ((page.getRotation().angle % 360) + 360) % 360;
      const box = page.getCropBox();
      if (isWideAfterTurn(box.width, box.height, rotate, turns[String(n)] || 0, WIDE_RATIO)) {
        const sp = await analyzeSplit(doc, n, turns[String(n)] || 0);
        if (sp) splits[String(n)] = sp; // 安全に切れないページは、切らない
      }
    }
  } finally {
    await doc.destroy().catch(() => {});
  }

  record.turns = turns;
  record.splits = Object.keys(splits).length ? splits : undefined;
  record.split_enabled = Object.keys(splits).length ? true : undefined;
  record.split_shift = undefined; // 判定し直したので、手動のずれは消す
  record.pdf_updated_at = new Date().toISOString();

  let rebuilt = false;
  try {
    rebuilt = await rebuildItemPdf(record);
  } catch (err) {
    console.error("rebuild failed:", err);
  }
  if (!rebuilt) return res.status(410).json({ error: "元のPDFが残っていないため、作り直せません" });

  await redis.set(`fax:item:${id}`, JSON.stringify(record), record.demo ? { keepTtl: true } : undefined);
  res.status(200).json({ status: "ok", item: record, detected });
}
