import { Redis } from "@upstash/redis";
import { getSession } from "./_session.js";
import { normalizeDrug, parseImportText } from "./_drug-utils.js";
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

function clean(body) {
  const before = String(body.before ?? "").trim();
  const after = String(body.after ?? "").trim();
  if (!before) return { error: "変換前を入力してください" };
  if (!after) return { error: "変換後を入力してください" };
  if (before.length > 120 || after.length > 120) return { error: "長すぎます(120文字まで)" };
  return {
    value: {
      before,
      after,
      match: body.match === "contains" ? "contains" : "exact",
      note: String(body.note ?? "").trim().slice(0, 200),
    },
  };
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// 薬変換表(変換前の薬名 → 処方箋に追記する文字)。ログインしていれば誰でも追加・修正できる
//   GET                                  … 一覧と設定
//   POST { before, after, match?, note? } … 追加
//   POST { action:"import", text }        … まとめて追加(1行に「変換前 → 変換後」)
//   POST { action:"settings", enabled, color } … 追記する/しない・文字の色
//   PUT  { id, before, after, match?, note? } … 修正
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

  if (req.method === "POST" && body.action === "import") {
    const rows = parseImportText(body.text);
    if (rows.length === 0) return res.status(400).json({ error: "取り込める行がありません(1行に「変換前 → 変換後」の形で入力してください)" });
    const entries = await loadEntries();
    const have = new Set(entries.map((e) => normalizeDrug(e.before)));
    if (entries.length + rows.length > MAX_ENTRIES) return res.status(400).json({ error: `登録できる件数の上限(${MAX_ENTRIES}件)を超えます` });
    let added = 0;
    let skipped = 0;
    const toWrite = {};
    for (const r of rows) {
      const c = clean({ before: r.before, after: r.after });
      const key = normalizeDrug(r.before);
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
    const dup = entries.find((e) => normalizeDrug(e.before) === normalizeDrug(c.value.before)); // 一致のしかたが違っても、同じ薬名は重複
    if (dup) return res.status(409).json({ error: `「${dup.before}」はすでに登録されています(変換後: ${dup.after})`, existing: dup });
    const entry = { id: newId(), ...c.value, created_at: now, created_by: session.name, updated_at: now, updated_by: session.name };
    await redis.hset(HASH, { [entry.id]: JSON.stringify(entry) });
    res.status(200).json({ status: "ok", entry });
    return;
  }

  if (req.method === "PUT") {
    const existing = body.id ? parse(await redis.hget(HASH, body.id)) : null;
    if (!existing) return res.status(404).json({ error: "見つかりません" });
    const c = clean(body);
    if (c.error) return res.status(400).json({ error: c.error });
    const entries = await loadEntries();
    const dup = entries.find((e) => e.id !== existing.id && normalizeDrug(e.before) === normalizeDrug(c.value.before));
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
