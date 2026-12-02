import { useEffect, useMemo, useRef, useState } from "react";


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

  const [drafts, setDrafts] = useState({}); // { id: { before, after } } 表で書き換え中の内容
  const [newRow, setNewRow] = useState({ before: "", after: "" }); // 一番下の、追加用の空の行
  const [savingId, setSavingId] = useState("");
  const [badId, setBadId] = useState("");
  const [onlyEmpty, setOnlyEmpty] = useState(false); // 変換後が未入力の行だけ見る
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [busy, setBusy] = useState(false);
  const newBeforeRef = useRef(null);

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

  const cellValue = (e, key) => (drafts[e.id] ? drafts[e.id][key] : e[key]);
  const setCell = (e, key, value) => setDrafts((d) => ({ ...d, [e.id]: { before: e.before, after: e.after, ...d[e.id], [key]: value } }));

  // 表の文字を書き換えて、セルから出たとき(Enter・Tab・ほかをタップ)に保存する
  async function saveCell(e) {
    const d = drafts[e.id];
    if (!d) return;
    const before = d.before.trim();
    const after = d.after.trim();
    const done = () => setDrafts((x) => { const n = { ...x }; delete n[e.id]; return n; });
    if (before === e.before && after === e.after) return done();
    if (!before) {
      setBadId(e.id);
      setError("変換前は、空にできません(消したいときは、右端の「削除」)");
      return;
    }
    setSavingId(e.id);
    setError("");
    setBadId("");
    try {
      const data = await api("PUT", { id: e.id, before, after, note: e.note });
      setEntries((list) => list.map((x) => (x.id === e.id ? data.entry : x)));
      done();
    } catch (err) {
      setBadId(e.id);
      setError(err.message);
    }
    setSavingId("");
  }

  // 一番下の空の行に、変換前と変換後の両方を入れたら、追加する
  async function saveNewRow(viaEnter) {
    const before = newRow.before.trim();
    const after = newRow.after.trim();
    if (!before || !after || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await api("POST", { before, after });
      setEntries((list) => [...list, data.entry]);
      setNewRow({ before: "", after: "" });
      setBadId("");
      if (viaEnter) setTimeout(() => newBeforeRef.current?.focus(), 0);
    } catch (err) {
      setBadId("new");
      setError(err.message);
    }
    setBusy(false);
  }

  async function remove(entry) {
    if (!window.confirm(`「${entry.before}」を削除しますか?`)) return;
    try {
      await api("DELETE", { id: entry.id });
      setEntries((list) => list.filter((x) => x.id !== entry.id));
      flash("削除しました");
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

  const [progress, setProgress] = useState("");

  // 受信済みの処方箋から薬名を取り込む。薬名がまだ読めていない処方箋は、AIでPDFを読んで取り込む
  async function importFromFax() {
    if (!window.confirm("受信済みの処方箋にある薬名を、変換前として取り込みます(【般】などの印と規格は省きます)。変換後は空のまま入ります。よろしいですか?")) return;
    setBusy(true);
    setError("");
    let added = 0;
    let dupl = 0;
    try {
      const first = await api("POST", { action: "import_fax" });
      added += first.added;
      dupl += first.duplicated;
      const unread = first.unread_ids || [];
      let pdfRead = 0;
      if (unread.length && window.confirm(`薬名がまだ読めていない処方箋が${unread.length}通あります。AIでPDFを読み取って、取り込みますか?(1通あたり数円・1通ずつ読むので、少し時間がかかります。この画面を開いたままにしてください)`)) {
        let failed = 0;
        for (let i = 0; i < unread.length; i++) {
          setProgress(`読み取り中… ${i + 1} / ${unread.length}通`);
          try {
            const r = await fetch("/api/fax-annotate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: unread[i], action: "names" }) });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) {
              failed += 1;
              continue;
            }
            pdfRead += 1;
            if (d.names?.length) {
              const g = await api("POST", { action: "import_names", names: d.names });
              added += g.added;
              dupl += g.duplicated;
            }
          } catch {
            failed += 1;
          }
        }
        setProgress("");
        flash(`処方箋${first.prescriptions + pdfRead}通から、${added}件を追加しました(重複${dupl}件は読み飛ばし${failed ? `、読み取れなかった処方箋${failed}通` : ""})`);
      } else if (first.names === 0) flash("薬名を読み取り済みの処方箋が、ありませんでした");
      else flash(`処方箋${first.prescriptions}通から、${added}件を追加しました(重複${dupl}件は読み飛ばし)`);
      await load();
      if (added) setOnlyEmpty(true);
    } catch (err) {
      setError(err.message);
    }
    setProgress("");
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
    return entries
      .filter((e) => !onlyEmpty || !e.after)
      .filter((e) => !q || `${e.before} ${e.after} ${e.note || ""}`.toLowerCase().includes(q));
  }, [entries, query, onlyEmpty]);
  const emptyCount = entries.filter((e) => !e.after).length;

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

      <p style={styles.hint}>
        下の表の文字を直接書き換えると、そのまま保存されます。一番下の空の行に、変換前と変換後を入れると、追加されます。薬名が完全に同じときだけ書き込みます。【般】などの印、規格(5mg・10mgなど)、全角・半角、空白の違いは、無視して同じ薬として扱います。メーカー名(「NIG」など)が違う薬には書き込みません。
      </p>

      {progress && <p style={styles.message}>{progress}</p>}
      {message && <p style={styles.message}>{message}</p>}
      {error && <p style={styles.error}>{error}</p>}

      <div style={styles.listHeader}>
        <div style={styles.cardTitle}>登録済み({entries.length}件)</div>
        <div style={{ display: "flex", gap: "0.4rem" }}>
          <button type="button" style={styles.link} onClick={importFromFax} disabled={busy}>
            処方箋から取り込む
          </button>
          <button type="button" style={styles.link} onClick={() => setBulkOpen(!bulkOpen)}>
            {bulkOpen ? "閉じる" : "まとめて追加"}
          </button>
        </div>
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

      {emptyCount > 0 && (
        <label style={{ fontSize: "0.85rem", display: "flex", gap: "0.4rem", alignItems: "center" }}>
          <input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} />
          変換後が未入力の行だけ見る({emptyCount}件)
        </label>
      )}
      <input style={styles.input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="🔍 検索(変換前・変換後)" />

      {loading ? (
        <p style={styles.sub}>読み込み中...</p>
      ) : (
        <div style={styles.tableWrap}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>変換前(処方箋の薬名)</th>
                <th style={styles.th}>変換後(書き込む文字)</th>
                <th style={{ ...styles.th, width: "3.2rem" }}></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} style={savingId === e.id ? { background: "#fffbeb" } : badId === e.id ? { background: "#fef2f2" } : undefined}>
                  {["before", "after"].map((key) => (
                    <td key={key} style={styles.td}>
                      <input
                        style={key === "after" && !cellValue(e, key) ? { ...styles.cell, background: "#fef9c3" } : styles.cell}
                        placeholder={key === "after" ? "(未入力)" : undefined}
                        value={cellValue(e, key)}
                        maxLength={120}
                        onChange={(ev) => setCell(e, key, ev.target.value)}
                        onBlur={() => saveCell(e)}
                        onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
                      />
                    </td>
                  ))}
                  <td style={{ ...styles.td, textAlign: "center" }}>
                    <button type="button" style={styles.del} onClick={() => remove(e)} title="この行を削除">
                      削除
                    </button>
                  </td>
                </tr>
              ))}
              <tr style={badId === "new" ? { background: "#fef2f2" } : { background: "#f8fafc" }}>
                <td style={styles.td}>
                  <input
                    ref={newBeforeRef}
                    style={styles.cell}
                    value={newRow.before}
                    maxLength={120}
                    placeholder="ここに追加(例: ベンズブロマロン錠「NIG」)"
                    onChange={(ev) => setNewRow({ ...newRow, before: ev.target.value })}
                    onBlur={() => saveNewRow(false)}
                    onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
                  />
                </td>
                <td style={styles.td}>
                  <input
                    style={styles.cell}
                    value={newRow.after}
                    maxLength={120}
                    placeholder="例: トーワ"
                    onChange={(ev) => setNewRow({ ...newRow, after: ev.target.value })}
                    onBlur={() => saveNewRow(false)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter") {
                        ev.preventDefault();
                        saveNewRow(true);
                      }
                    }}
                  />
                </td>
                <td style={styles.td}></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const field = { padding: "0.65rem", borderRadius: "8px", border: "1px solid #ccc", fontSize: "1rem", width: "100%", boxSizing: "border-box" };
const styles = {
  container: { padding: "1rem", maxWidth: "960px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "0.8rem" },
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
  tableWrap: { overflowX: "auto", background: "#fff", borderRadius: "10px", border: "1px solid #d1d5db" },
  table: { width: "100%", borderCollapse: "collapse", minWidth: "560px" },
  th: { textAlign: "left", fontSize: "0.8rem", fontWeight: 700, color: "#374151", background: "#f3f4f6", border: "1px solid #d1d5db", padding: "0.5rem 0.6rem", position: "sticky", top: 0 },
  td: { border: "1px solid #e5e7eb", padding: 0 },
  cell: { width: "100%", boxSizing: "border-box", border: "none", background: "transparent", padding: "0.6rem", fontSize: "0.95rem", outline: "none", fontFamily: "inherit" },
  del: { border: "none", background: "none", color: "#dc2626", fontSize: "0.78rem", cursor: "pointer", padding: "0.4rem" },
  empty: { textAlign: "center", color: "#888", fontSize: "0.9rem", padding: "1rem" },
};
