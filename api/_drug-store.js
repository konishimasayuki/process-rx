// 薬変換表・追記の設定の保存先(複数のAPIで共通に使う)
const HASH = "drugmap:entries";
const SETTINGS_KEY = "settings:drug_annotation";
const parse = (raw) => (raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null);

export const DEFAULT_ANNOTATION_SETTINGS = { enabled: true, color: "black" };
export const DRUGMAP_HASH = HASH;
export const DRUGMAP_SETTINGS_KEY = SETTINGS_KEY;

export async function loadEntries(redis) {
  const all = (await redis.hgetall(HASH)) || {};
  return Object.values(all)
    .map(parse)
    .filter((e) => e && e.id && e.before)
    .sort((a, b) => a.before.localeCompare(b.before, "ja"));
}

export async function loadSettings(redis) {
  return { ...DEFAULT_ANNOTATION_SETTINGS, ...(parse(await redis.get(SETTINGS_KEY)) || {}) };
}
