import { useEffect, useMemo, useState } from "react";

const MATCH_LABELS = { exact: "全文一致(規格mgは無視)", strict: "規格まで一致", contains: "一部でも一致" };

async function api(method, body) {
  const res = await fetch("/api/drug-map", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "失敗しました"), { data });
  return data;
}

// 薬変換表: 処方箋の薬名(変換前)が見つかったら、その右に「変換後」の文字を自動で書き込む
// スマホでもパソコンでも、追加・修正・削除ができる
export default function DrugMap() {
  const [entries, setEntries] = useState([]);
  const [settings, setSettings] = useState({ enabled: true, color: "black" });
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  const [form, setForm] = useState({ before: "", after: "", match: "exact" });
  const [editing, setEditing] = useState(null); // { id, before, after, match, note }
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const data = await api("GET");
      setEntries(data.entries || []);
      setSettings(data.settings || { enabled: true, color: "black" });
      setError("");
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, []);

  function flash(text) {
    setMessage(text);
    setTimeout(() => setMessage(""), 4000);
  }

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", form);
      setForm({ before: "", after: "", match: form.match });
      flash("追加しました");
      await load();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  async function saveEdit() {
    setBusy(true);
    setError("");
    try {
      await api("PUT", editing);
      setEditing(null);
      flash("保存しました");
      await load();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  async function remove(entry) {
    if (!window.confirm(`「${entry.before}」を削除しますか?`)) return;
    try {
      await api("DELETE", { id: entry.id });
      flash("削除しました");
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function importBulk() {
    setBusy(true);
    setError("");
    try {
      const data = await api("POST", { action: "import", text: bulkText });
      setBulkText("");
      setBulkOpen(false);
      flash(`${data.added}件を追加しました${data.skipped ? `(重複・不正の${data.skipped}件は読み飛ばし)` : ""}`);
      await load();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  async function changeSettings(patch) {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const data = await api("POST", { action: "settings", ...patch });
      setSettings(data.settings);
    } catch (err) {
      setError(err.message);
      load();
    }
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => `${e.before} ${e.after} ${e.note || ""}`.toLowerCase().includes(q));
  }, [entries, query]);

  return (
    <div style={styles.container}>
      <h2 style={styles.title}>薬変換表</h2>
      <p style={styles.lead}>
        処方箋の薬名(変換前)を見つけたら、その右に、変換後の文字を自動で書き込みます。これまで手書きしていた薬名や、メーカー名を登録してください。
      </p>

      <section style={styles.card}>
        <label style={styles.checkRow}>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => changeSettings({ enabled: e.target.checked })}
            style={styles.check}
          />
          <span>
            <strong>処方箋が届いたとき、自動で追記する</strong>
            <span style={styles.sub}>オフにすると、新しく届く処方箋には書き込みません(薬の読み取りのAIも使いません)</span>
          </span>
        </label>
        <div style={styles.colorRow}>
          <span style={styles.labelText}>追記する文字の色</span>
          {[
            ["black", "黒"],
            ["red", "赤"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              style={settings.color === key ? styles.colorOn : styles.colorOff}
              onClick={() => changeSettings({ color: key })}
            >
              <span style={{ color: key === "red" ? "#cc0000" : "#111" }}>●</span> {label}
            </button>
          ))}
        </div>
      </section>

      <form style={styles.card} onSubmit={add}>
        <div style={styles.cardTitle}>新しく登録する</div>
        <label style={styles.label}>
          変換前(処方箋に印字されている薬名)
          <input
            style={styles.input}
            value={form.before}
            onChange={(e) => setForm({ ...form, before: e.target.value })}
            placeholder="例: ベンズブロマロン錠「NIG」"
            maxLength={120}
          />
        </label>
        <label style={styles.label}>
          変換後(その右に書き込む文字)
          <input
            style={styles.input}
            value={form.after}
            onChange={(e) => setForm({ ...form, after: e.target.value })}
            placeholder="例: トーワ"
            maxLength={120}
          />
        </label>
        <label style={styles.label}>
          一致のしかた
          <select style={styles.input} value={form.match} onChange={(e) => setForm({ ...form, match: e.target.value })}>
            <option value="exact">全文一致(おすすめ。規格mgは無視・メーカー名は同じ薬だけ)</option>
            <option value="strict">規格(mg)まで一致(5mgだけ、など)</option>
            <option value="contains">一部でも一致(変換前の文字が、薬名に含まれていれば)</option>
          </select>
        </label>
        <p style={styles.hint}>規格(5mg・10mgなど)は無視するので、書かなくても、どの規格の薬にも変換されます。全角・半角、空白の違いも同じ薬として扱います。メーカー名(「NIG」など)が違う薬には書き込みません。「一部でも一致」は、広く書き込まれるので、使うときは注意してください。</p>
        <button type="submit" style={styles.primary} disabled={busy || !form.before.trim() || !form.after.trim()}>
          追加する
        </button>
      </form>

      {message && <p style={styles.message}>{message}</p>}
      {error && <p style={styles.error}>{error}</p>}

      <div style={styles.listHeader}>
        <div style={styles.cardTitle}>登録済み({entries.length}件)</div>
        <button type="button" style={styles.link} onClick={() => setBulkOpen(!bulkOpen)}>
          {bulkOpen ? "閉じる" : "まとめて追加"}
        </button>
      </div>

      {bulkOpen && (
        <section style={styles.card}>
          <p style={styles.hint}>
            1行に1組、「変換前」と「変換後」を、タブ・矢印(→)・カンマのどれかで区切って貼り付けてください。Excelの2列をコピーして貼り付けても使えます。すでに登録済みの薬名は読み飛ばします。
          </p>
          <textarea
            style={{ ...styles.input, minHeight: "8rem", fontFamily: "inherit" }}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={"アロプリノール錠100mg「ケミファ」→サワイ\nパリエット錠5mg→ラベプラゾールNa「サワイ」"}
          />
          <button type="button" style={styles.primary} onClick={importBulk} disabled={busy || !bulkText.trim()}>
            取り込む
          </button>
        </section>
      )}

      <input style={styles.input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="🔍 検索(変換前・変換後)" />

      {loading ? (
        <p style={styles.sub}>読み込み中...</p>
      ) : shown.length === 0 ? (
        <p style={styles.empty}>{entries.length === 0 ? "まだ登録がありません。上のフォームから追加してください。" : "見つかりません"}</p>
      ) : (
        <ul style={styles.list}>
          {shown.map((e) => (
            <li key={e.id} style={styles.item}>
              {editing?.id === e.id ? (
                <div style={styles.editBox}>
                  <label style={styles.label}>
                    変換前
                    <input style={styles.input} value={editing.before} onChange={(ev) => setEditing({ ...editing, before: ev.target.value })} />
                  </label>
                  <label style={styles.label}>
                    変換後
                    <input style={styles.input} value={editing.after} onChange={(ev) => setEditing({ ...editing, after: ev.target.value })} />
                  </label>
                  <label style={styles.label}>
                    一致のしかた
                    <select style={styles.input} value={editing.match} onChange={(ev) => setEditing({ ...editing, match: ev.target.value })}>
                      <option value="exact">{MATCH_LABELS.exact}</option>
                      <option value="strict">{MATCH_LABELS.strict}</option>
                      <option value="contains">{MATCH_LABELS.contains}</option>
                    </select>
                  </label>
                  <div style={styles.row}>
                    <button type="button" style={styles.primary} onClick={saveEdit} disabled={busy}>
                      保存
                    </button>
                    <button type="button" style={styles.secondary} onClick={() => setEditing(null)}>
                      やめる
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={styles.itemBody}>
                    <div style={styles.before}>{e.before}</div>
                    <div style={styles.arrow}>
                      → <strong>{e.after}</strong>
                      {e.match !== "exact" && <span style={styles.badge}>{e.match === "strict" ? "規格まで一致" : "一部でも一致"}</span>}
                    </div>
                  </div>
                  <div style={styles.itemButtons}>
                    <button type="button" style={styles.small} onClick={() => setEditing({ id: e.id, before: e.before, after: e.after, match: e.match, note: e.note })}>
                      修正
                    </button>
                    <button type="button" style={styles.smallDanger} onClick={() => remove(e)}>
                      削除
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const field = { padding: "0.65rem", borderRadius: "8px", border: "1px solid #ccc", fontSize: "1rem", width: "100%", boxSizing: "border-box" };
const styles = {
  container: { padding: "1rem", maxWidth: "720px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.8rem" },
  title: { margin: 0, fontSize: "1.2rem" },
  lead: { margin: 0, fontSize: "0.85rem", color: "#555", lineHeight: 1.6 },
  card: { background: "#fff", borderRadius: "12px", padding: "0.9rem", boxShadow: "0 1px 6px rgba(0,0,0,0.06)", display: "flex", flexDirection: "column", gap: "0.7rem" },
  cardTitle: { fontWeight: 700, fontSize: "0.95rem" },
  label: { display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.82rem", color: "#444" },
  labelText: { fontSize: "0.85rem", color: "#444" },
  input: field,
  hint: { margin: 0, fontSize: "0.75rem", color: "#777", lineHeight: 1.6 },
  sub: { display: "block", fontSize: "0.75rem", color: "#777", marginTop: "0.15rem", fontWeight: 400 },
  checkRow: { display: "flex", gap: "0.6rem", alignItems: "flex-start", fontSize: "0.9rem", cursor: "pointer" },
  check: { width: "1.3rem", height: "1.3rem", marginTop: "0.1rem" },
  colorRow: { display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" },
  colorOn: { padding: "0.45rem 0.9rem", borderRadius: "999px", border: "2px solid #2563eb", background: "#eff6ff", fontSize: "0.9rem", cursor: "pointer" },
  colorOff: { padding: "0.45rem 0.9rem", borderRadius: "999px", border: "1px solid #ccc", background: "#fff", fontSize: "0.9rem", cursor: "pointer" },
  primary: { padding: "0.75rem", borderRadius: "10px", border: "none", background: "#2563eb", color: "#fff", fontSize: "1rem", cursor: "pointer" },
  secondary: { padding: "0.75rem", borderRadius: "10px", border: "1px solid #ccc", background: "#fff", color: "#444", fontSize: "1rem", cursor: "pointer" },
  message: { margin: 0, color: "#047857", fontSize: "0.88rem", fontWeight: 700 },
  error: { margin: 0, color: "#b91c1c", fontSize: "0.88rem", lineHeight: 1.6 },
  listHeader: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  link: { border: "none", background: "none", color: "#2563eb", fontSize: "0.88rem", cursor: "pointer", padding: "0.3rem" },
  list: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "0.5rem" },
  item: { background: "#fff", borderRadius: "10px", padding: "0.7rem 0.8rem", boxShadow: "0 1px 4px rgba(0,0,0,0.05)", display: "flex", justifyContent: "space-between", gap: "0.6rem", alignItems: "center" },
  itemBody: { minWidth: 0, flex: 1 },
  before: { fontSize: "0.9rem", wordBreak: "break-all" },
  arrow: { fontSize: "0.9rem", color: "#047857", marginTop: "0.15rem", wordBreak: "break-all" },
  badge: { marginLeft: "0.4rem", fontSize: "0.68rem", background: "#fef3c7", color: "#92400e", borderRadius: "4px", padding: "0.05rem 0.35rem", fontWeight: 400 },
  itemButtons: { display: "flex", gap: "0.35rem", flexShrink: 0 },
  small: { padding: "0.4rem 0.7rem", borderRadius: "6px", border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: "0.82rem", cursor: "pointer" },
  smallDanger: { padding: "0.4rem 0.7rem", borderRadius: "6px", border: "1px solid #dc2626", background: "#fff", color: "#dc2626", fontSize: "0.82rem", cursor: "pointer" },
  editBox: { display: "flex", flexDirection: "column", gap: "0.6rem", width: "100%" },
  row: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" },
  empty: { textAlign: "center", color: "#888", fontSize: "0.9rem", padding: "1rem" },
};
