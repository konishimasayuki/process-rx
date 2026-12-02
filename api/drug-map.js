import { Redis } from "@upstash/redis";
import { getSession } from "./_session.js";
import { cleanForRegister, drugKey, parseImportText } from "./_drug-utils.js";
import {
  DRUGMAP_HASH,
  DRUGMAP_SETTINGS_KEY,
  loadEntries as loadEntriesFrom,
  loadSettings as loadSettingsFrom,
} from "./_drug-store.js";

const redis = Redis.fromEnv();
const MAX_ENTRIES = 3000;
const HASH = DRUGMAP_HASH;
const SETTINGS_KEY = DRUGMAP_SETTINGS_KEY;
const parse = (raw) => (raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null);
const loadEntries = () => loadEntriesFrom(redis);
const loadSettings = () => loadSettingsFrom(redis);

function clean(body, allowEmptyAfter = false) {
  const before = String(body.before ?? "").trim();
  const after = String(body.after ?? "").trim();
  if (!before) return { error: "変換前を入力してください" };
  if (!after && !allowEmptyAfter) return { error: "変換後を入力してください" };
  if (before.length > 120 || after.length > 120) return { error: "長すぎます(120文字まで)" };
  return {
    value: {
      before,
      after,
      note: String(body.note ?? "").trim().slice(0, 200),
    },
  };
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// 薬変換表(変換前の薬名 → 処方箋に追記する文字)。ログインしていれば誰でも追加・修正できる
//   GET                                  … 一覧と設定
//   POST { before, after, note? } … 追加
//   POST { action:"import", text }        … まとめて追加(1行に「変換前 → 変換後」)
//   POST { action:"settings", enabled, color } … 追記する/しない・文字の色
//   PUT  { id, before, after, note? } … 修正
//   DELETE { id }                         … 削除
export default async function handler(req, res) {
  const session = await getSession(req);
  if (!session) return res.status(401).json({ error: "ログインが必要です" });
  const body = req.body || {};
  const now = new Date().toISOString();

  if (req.method === "GET") {
    res.status(200).json({ entries: await loadEntries(), settings: await loadSettings() });
    return;
  }

  if (req.method === "POST" && body.action === "settings") {
    const current = await loadSettings();
    const next = {
      enabled: body.enabled !== undefined ? !!body.enabled : current.enabled,
      color: body.color === "red" ? "red" : body.color === "black" ? "black" : current.color,
    };
    await redis.set(SETTINGS_KEY, JSON.stringify(next));
    res.status(200).json({ status: "ok", settings: next });
    return;
  }

  // 薬名のリストを、変換前として登録する(変換後は空。表で入力する)
  async function addNames(names) {
    const entries = await loadEntries();
    const have = new Set(entries.map((e) => drugKey(e)));
    const toWrite = {};
    let added = 0;
    let dup = 0;
    let bad = 0;
    for (const raw of names) {
      const before = cleanForRegister(raw);
      const c = clean({ before, after: "" }, true);
      if (c.error || before.length < 2) {
        bad += 1;
        continue;
      }
      const key = drugKey({ before });
      if (have.has(key)) {
        dup += 1;
        continue;
      }
      if (entries.length + added >= MAX_ENTRIES) break;
      have.add(key);
      const id = newId();
      toWrite[id] = JSON.stringify({ id, ...c.value, created_at: now, created_by: session.name, updated_at: now, updated_by: session.name });
      added += 1;
    }
    if (added) await redis.hset(HASH, toWrite);
    return { added, duplicated: dup, invalid: bad };
  }

  // 受信済みの処方箋にある薬名を、変換前として取り込む。薬名がまだ読めていない処方箋のidも返す(画面が1通ずつ読み取る)
  if (req.method === "POST" && body.action === "import_fax") {
    const ids = await redis.lrange("fax:queue", 0, -1);
    let scanned = 0;
    const names = [];
    const unread = [];
    for (let i = 0; i < ids.length; i += 100) {
      const raw = await redis.mget(...ids.slice(i, i + 100).map((id) => `fax:item:${id}`));
      for (const rec of raw.map(parse).filter(Boolean)) {
        const isRx = rec.kind ? rec.kind === "prescription" : rec.is_prescription;
        if (!isRx) continue; // 処方箋だけ(送付状・広告などは見ない)
        const before = names.length;
        for (const lines of Object.values(rec.rx_lines || {})) for (const l of lines || []) if (l?.name) names.push(l.name);
        for (const rp of rec.extracted?.rps || []) for (const d of rp?.drugs || []) if (d?.name) names.push(d.name);
        if (names.length > before) scanned += 1;
        else if (rec.fax_id) unread.push(rec.id);
      }
    }
    const r = await addNames(names);
    res.status(200).json({ status: "ok", ...r, prescriptions: scanned, names: names.length, unread_ids: unread.slice(0, 500) });
    return;
  }

  // 画面が処方箋のPDFから読み取った薬名を、登録する
  if (req.method === "POST" && body.action === "import_names") {
    const names = (Array.isArray(body.names) ? body.names : []).slice(0, 2000).map((n) => String(n ?? ""));
    res.status(200).json({ status: "ok", ...(await addNames(names)) });
    return;
  }

  if (req.method === "POST" && body.action === "import") {
    const rows = parseImportText(body.text);
    if (rows.length === 0) return res.status(400).json({ error: "取り込める行がありません(1行に「変換前 → 変換後」の形で入力してください)" });
    const entries = await loadEntries();
    const have = new Set(entries.map((e) => drugKey(e)));
    if (entries.length + rows.length > MAX_ENTRIES) return res.status(400).json({ error: `登録できる件数の上限(${MAX_ENTRIES}件)を超えます` });
    let added = 0;
    let skipped = 0;
    const toWrite = {};
    for (const r of rows) {
      const c = clean({ before: r.before, after: r.after });
      const key = drugKey({ before: r.before });
      if (c.error || have.has(key)) {
        skipped += 1;
        continue;
      }
      have.add(key);
      const id = newId();
      toWrite[id] = JSON.stringify({ id, ...c.value, created_at: now, created_by: session.name, updated_at: now, updated_by: session.name });
      added += 1;
    }
    if (added) await redis.hset(HASH, toWrite);
    res.status(200).json({ status: "ok", added, skipped });
    return;
  }

  if (req.method === "POST") {
    const c = clean(body);
    if (c.error) return res.status(400).json({ error: c.error });
    const entries = await loadEntries();
    if (entries.length >= MAX_ENTRIES) return res.status(400).json({ error: `登録できる件数の上限(${MAX_ENTRIES}件)です` });
    const dup = entries.find((e) => drugKey(e) === drugKey(c.value)); // 規格(mg)が違うだけの薬は、同じ薬として重複
    if (dup) return res.status(409).json({ error: `「${dup.before}」はすでに登録されています(変換後: ${dup.after})`, existing: dup });
    const entry = { id: newId(), ...c.value, created_at: now, created_by: session.name, updated_at: now, updated_by: session.name };
    await redis.hset(HASH, { [entry.id]: JSON.stringify(entry) });
    res.status(200).json({ status: "ok", entry });
    return;
  }

  if (req.method === "PUT") {
    const existing = body.id ? parse(await redis.hget(HASH, body.id)) : null;
    if (!existing) return res.status(404).json({ error: "見つかりません" });
    const c = clean(body, true); // 取り込んだ行は、変換後が空のこともある
    if (c.error) return res.status(400).json({ error: c.error });
    const entries = await loadEntries();
    const dup = entries.find((e) => e.id !== existing.id && drugKey(e) === drugKey(c.value));
    if (dup) return res.status(409).json({ error: `「${dup.before}」はすでに登録されています` });
    const entry = { ...existing, ...c.value, updated_at: now, updated_by: session.name };
    await redis.hset(HASH, { [entry.id]: JSON.stringify(entry) });
    res.status(200).json({ status: "ok", entry });
    return;
  }

  if (req.method === "DELETE") {
    if (!body.id) return res.status(400).json({ error: "idを指定してください" });
    await redis.hdel(HASH, body.id);
    res.status(200).json({ status: "ok" });
    return;
  }

  res.status(405).json({ error: "GET/POST/PUT/DELETEのみ対応しています" });
}
