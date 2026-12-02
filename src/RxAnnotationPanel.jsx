import { useState } from "react";

const STATUS_TEXT = {
  no_position: "位置が不確かなため、追記していません",
  too_long: "長すぎて入らないため、追記していません",
};

async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "失敗しました");
  return data;
}

// 確認・修正の画面: 薬変換表の追記の状態と、操作
//   読み取った薬の一覧(追記した・変換表に無い・追記できない)、変換表への登録、追記のオン/オフ、読み直し
export default function RxAnnotationPanel({ item, onItemUpdated }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(null); // { key, name, after }

  const pages = Object.keys(item.rx_lines || {}).sort((a, b) => Number(a) - Number(b));
  const lines = pages.flatMap((p) => (item.rx_lines[p] || []).map((l, i) => ({ ...l, page: p, key: `${p}-${i}` })));
  const read = lines.length > 0;
  const annotateOn = item.annotate !== false;
  const count = (status) => lines.filter((l) => l.status === status).length;

  async function run(label, fn) {
    setBusy(label);
    setError("");
    try {
      const data = await fn();
      onItemUpdated(data.item);
    } catch (err) {
      setError(err.message);
    }
    setBusy("");
  }

  const doAction = (label, action, extra = {}) => run(label, () => post("/api/fax-annotate", { id: item.id, action, ...extra }));

  // 変換表に登録して、すぐこの処方箋にも反映する
  async function register() {
    if (!adding?.after.trim()) return;
    setBusy("register");
    setError("");
    try {
      await post("/api/drug-map", { before: adding.name, after: adding.after.trim() });
      setAdding(null);
      const data = await post("/api/fax-annotate", { id: item.id, action: "reapply" });
      onItemUpdated(data.item);
    } catch (err) {
      setError(err.message);
    }
    setBusy("");
  }

  return (
    <section style={styles.box}>
      <div style={styles.title}>薬の追記(薬変換表)</div>

      {item.rx_error && !read && <p style={styles.warn}>薬の読み取りに失敗しました({item.rx_error})。もう一度読み取れます。</p>}

      {!read ? (
        <>
          <p style={styles.note}>
            この処方箋は、まだ薬を読み取っていません。読み取ると、変換表にある薬の右に、変換後の文字を書き込みます(AIで20秒ほど)。
          </p>
          <button type="button" style={styles.primary} onClick={() => doAction("read", "read")} disabled={!!busy}>
            {busy === "read" ? "読み取り中…(20〜30秒)" : "🔍 薬を読み取って追記する"}
          </button>
        </>
      ) : (
        <>
          <label style={styles.toggle}>
            <input
              type="checkbox"
              checked={annotateOn}
              disabled={!!busy}
              onChange={(e) => doAction("toggle", "toggle", { annotate: e.target.checked })}
              style={styles.check}
            />
            <span>この処方箋に追記する{!annotateOn && "(いまは追記していません)"}</span>
          </label>

          <div style={styles.summary}>
            追記 <strong>{count("annotated")}</strong>件 ／ 変換表に無い <strong>{count("no_match")}</strong>件
            {count("no_position") + count("too_long") > 0 && (
              <>
                {" "}
                ／ <span style={{ color: "#b45309" }}>追記できない {count("no_position") + count("too_long")}件</span>
              </>
            )}
          </div>

          <ul style={styles.list}>
            {lines.map((l) => (
              <li key={l.key} style={styles.line}>
                <div style={styles.name}>{l.name}</div>
                {l.status === "annotated" && <div style={styles.ok}>→ {l.after}{l.guess ? "(位置は推定です。プレビューで確認してください)" : ""}</div>}
                {l.status === "no_match" &&
                  (adding?.key === l.key ? (
                    <div style={styles.addRow}>
                      <input
                        style={styles.input}
                        value={adding.after}
                        autoFocus
                        placeholder="変換後(右に書く文字)"
                        onChange={(e) => setAdding({ ...adding, after: e.target.value })}
                      />
                      <button type="button" style={styles.small} onClick={register} disabled={!!busy || !adding.after.trim()}>
                        登録
                      </button>
                      <button type="button" style={styles.smallGray} onClick={() => setAdding(null)}>
                        やめる
                      </button>
                    </div>
                  ) : (
                    <div style={styles.none}>
                      変換表に無い{" "}
                      <button type="button" style={styles.link} onClick={() => setAdding({ key: l.key, name: l.name, after: "" })}>
                        ＋登録する
                      </button>
                    </div>
                  ))}
                {STATUS_TEXT[l.status] && <div style={styles.warnLine}>{STATUS_TEXT[l.status]}{l.status === "no_position" && l.reason ? `(理由: ${l.reason})` : ""}</div>}
                {l.status === "no_position" && l.dbg && (
                  <div style={{ fontSize: 11, color: "#9ca3af", wordBreak: "break-all" }}>
                    診断: AI位置{JSON.stringify(l.dbg.box)} 頭{l.dbg.nameX} 行{JSON.stringify(l.dbg.bands)}
                  </div>
                )}
              </li>
            ))}
          </ul>

          <div style={styles.buttons}>
            <button type="button" style={styles.secondary} onClick={() => doAction("reapply", "reapply")} disabled={!!busy}>
              {busy === "reapply" ? "反映中…" : "変換表を再適用"}
            </button>
            <button type="button" style={styles.secondary} onClick={() => doAction("read", "read")} disabled={!!busy}>
              {busy === "read" ? "読み取り中…(20〜30秒)" : "もう一度読み取る"}
            </button>
          </div>
          <p style={styles.hint}>追記した文字は、プレビューと印刷に反映されます。必ず、プレビューで薬と変換後が合っているか確認してください。</p>
        </>
      )}

      {error && <p style={styles.error}>{error}</p>}
    </section>
  );
}

const styles = {
  box: { background: "#fffbeb", border: "1px solid #fde68a", borderRadius: "10px", padding: "0.7rem 0.8rem", display: "flex", flexDirection: "column", gap: "0.55rem" },
  title: { fontWeight: 700, fontSize: "0.9rem", color: "#92400e" },
  note: { margin: 0, fontSize: "0.78rem", color: "#555", lineHeight: 1.6 },
  hint: { margin: 0, fontSize: "0.72rem", color: "#777", lineHeight: 1.6 },
  warn: { margin: 0, fontSize: "0.78rem", color: "#b45309", lineHeight: 1.6 },
  error: { margin: 0, fontSize: "0.8rem", color: "#b91c1c", lineHeight: 1.6 },
  primary: { padding: "0.65rem", borderRadius: "8px", border: "none", background: "#d97706", color: "#fff", fontSize: "0.92rem", cursor: "pointer" },
  secondary: { padding: "0.55rem", borderRadius: "8px", border: "1px solid #d97706", background: "#fff", color: "#b45309", fontSize: "0.85rem", cursor: "pointer", flex: 1 },
  buttons: { display: "flex", gap: "0.5rem" },
  toggle: { display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.88rem", cursor: "pointer" },
  check: { width: "1.2rem", height: "1.2rem" },
  summary: { fontSize: "0.82rem", color: "#444" },
  list: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "0.4rem" },
  line: { background: "#fff", borderRadius: "8px", padding: "0.45rem 0.6rem", display: "flex", flexDirection: "column", gap: "0.2rem" },
  name: { fontSize: "0.82rem", wordBreak: "break-all" },
  ok: { fontSize: "0.82rem", color: "#047857", fontWeight: 700, wordBreak: "break-all" },
  none: { fontSize: "0.76rem", color: "#888" },
  warnLine: { fontSize: "0.76rem", color: "#b45309" },
  link: { border: "none", background: "none", color: "#2563eb", fontSize: "0.78rem", cursor: "pointer", padding: "0.1rem 0.2rem" },
  addRow: { display: "flex", gap: "0.35rem", alignItems: "center", flexWrap: "wrap" },
  input: { flex: 1, minWidth: "8rem", padding: "0.45rem", borderRadius: "6px", border: "1px solid #ccc", fontSize: "0.9rem" },
  small: { padding: "0.45rem 0.7rem", borderRadius: "6px", border: "1px solid #2563eb", background: "#fff", color: "#2563eb", fontSize: "0.82rem", cursor: "pointer" },
  smallGray: { padding: "0.45rem 0.7rem", borderRadius: "6px", border: "1px solid #ccc", background: "#fff", color: "#666", fontSize: "0.82rem", cursor: "pointer" },
};
