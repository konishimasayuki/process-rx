import { Redis } from "@upstash/redis";
import { PDFDocument } from "pdf-lib";
import { getSession } from "./_session.js";
import { rebuildItemPdf } from "./fax-layout.js";
import { loadEntries, loadSettings } from "./_drug-store.js";
import { planAnnotations } from "./_rx-annotation.js";
import { readAndPlan } from "./_rx-flow.js";
import { readRxPages } from "./_fax-rx.js";

const redis = Redis.fromEnv();
const ID_RE = /^[A-Za-z0-9_-]+$/;

// 確認・修正の画面から、薬変換表の追記を操作する
//   { id, action: "read" }                … 処方箋の薬をAIで読み取り、変換表と照らして追記する(受信済みのFAXにも使える)
//   { id, action: "reapply" }             … 読み取りずみの薬を、いまの変換表と照らし直す(AIは呼ばない。変換表を追加・修正したあとに使う)
//   { id, action: "toggle", annotate }    … 追記する/しない
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POSTのみ対応しています" });
  if (!(await getSession(req))) return res.status(401).json({ error: "ログインが必要です" });

  const { id, action, annotate } = req.body || {};
  if (!id || !ID_RE.test(id)) return res.status(400).json({ error: "idが不正です" });
  const raw = await redis.get(`fax:item:${id}`);
  if (!raw) return res.status(404).json({ error: "見つかりません" });
  const record = typeof raw === "string" ? JSON.parse(raw) : raw;
  if ((record.kind || (record.is_prescription ? "prescription" : "")) !== "prescription") {
    return res.status(400).json({ error: "処方箋のみ対応しています" });
  }

  // 薬名だけ読み取って返す(記録は変えない)。薬変換表への取り込みに使う
  if (action === "names") {
    const src = record.fax_id ? await redis.get(`fax:src:${record.fax_id}`) : null;
    if (!src) return res.status(410).json({ error: "元のPDFが残っていません" });
    const pdfBuffer = Buffer.from(String(src), "base64");
    const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    const pages = (record.source_pages || []).map((n) => ({ n, turn: record.turns?.[String(n)] || 0 }));
    const read = await readRxPages({ srcDoc, pdfBuffer, pages, timeoutMs: 45_000 });
    const names = [];
    for (const r of Object.values(read)) for (const l of r.lines || []) names.push(l.name);
    if (names.length === 0 && Object.values(read).some((r) => r.error)) return res.status(502).json({ error: "薬の読み取りに失敗しました" });
    return res.status(200).json({ status: "ok", names });
  }

  const settings = await loadSettings(redis);
  const entries = await loadEntries(redis);

  if (action === "read") {
    const src = record.fax_id ? await redis.get(`fax:src:${record.fax_id}`) : null;
    if (!src) return res.status(410).json({ error: "元のPDFが残っていないため、読み取れません(保存期間切れ)" });
    const pdfBuffer = Buffer.from(String(src), "base64");
    const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    const pages = (record.source_pages || []).map((n) => ({ n, turn: record.turns?.[String(n)] || 0 }));
    let result;
    try {
      result = await readAndPlan({ srcDoc, pdfBuffer, pages, entries, settings, timeoutMs: 45_000 });
    } catch (err) {
      console.error("rx read failed:", err);
      return res.status(502).json({ error: "薬の読み取りに失敗しました" });
    }
    if (Object.keys(result.rx_lines).length === 0) {
      return res.status(502).json({ error: `薬の読み取りに失敗しました(${Object.values(result.errors)[0] || "原因不明"})` });
    }
    record.rx_lines = result.rx_lines;
    record.annotations = Object.keys(result.annotations).length ? result.annotations : undefined;
    record.annot_color = settings.color;
    record.annotate = record.annotate !== false;
    record.rx_error = undefined;
  } else if (action === "reapply") {
    if (!record.rx_lines) return res.status(400).json({ error: "まだ薬を読み取っていません" });
    const plan = await planAnnotations(record.rx_lines, entries);
    record.rx_lines = plan.lines;
    record.annotations = Object.keys(plan.annotations).length ? plan.annotations : undefined;
    record.annot_color = settings.color;
  } else if (action === "toggle") {
    record.annotate = !!annotate;
  } else {
    return res.status(400).json({ error: "操作が不正です" });
  }

  record.annot_updated_at = new Date().toISOString();
  record.pdf_updated_at = record.annot_updated_at;
  let rebuilt = false;
  try {
    rebuilt = await rebuildItemPdf(record);
  } catch (err) {
    console.error("rebuild failed:", err);
  }
  if (!rebuilt) return res.status(410).json({ error: "元のPDFが残っていないため、作り直せません(保存期間切れ・古い取込)" });

  await redis.set(`fax:item:${id}`, JSON.stringify(record), record.demo ? { keepTtl: true } : undefined);
  res.status(200).json({ status: "ok", item: record });
}
