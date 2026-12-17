import { useEffect, useState } from "react";

function agentStatus(hb) {
  if (!hb) return { label: "まだ接続されていません", color: "#888" };
  const seconds = (Date.now() - new Date(hb.last_seen).getTime()) / 1000;
  const when = new Date(hb.last_seen).toLocaleString("ja-JP");
  if (seconds < 90) return { label: `● 動作中(${hb.host || "PC"} / ver ${hb.version})`, color: "#047857" };
  return { label: `● 停止中(最終接続 ${when})`, color: "#dc2626" };
}

export default function FaxAgentSettings() {
  const [form, setForm] = useState(null);
  const [heartbeat, setHeartbeat] = useState(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logs, setLogs] = useState(null);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [copied, setCopied] = useState("");
  const [audit, setAudit] = useState(null); // { id, status, result, error }
  const [auditAll, setAuditAll] = useState(false);

  async function startAudit() {
    setAudit({ status: "pending" });
    const res = await fetch("/api/fax-agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "audit", hours: 24 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAudit({ status: "failed", error: data.error || "依頼に失敗しました" });
      return;
    }
    setAudit({ id: data.command.id, status: "pending" });
  }

  useEffect(() => {
    if (!audit || !audit.id || !["pending", "running"].includes(audit.status)) return undefined;
    const started = Date.now();
    const timer = setInterval(async () => {
      const res = await fetch("/api/fax-agent");
      if (!res.ok) return;
      const c = (await res.json()).command;
      if (c && c.id === audit.id) {
        if (c.status === "done") setAudit({ id: c.id, status: "done", result: c.result });
        else if (c.status === "failed") setAudit({ id: c.id, status: "failed", error: c.result?.error || "失敗しました" });
      }
      if (Date.now() - started > 90000) setAudit({ id: audit.id, status: "failed", error: "薬局PCから返事がありません(アプリが動いているか確認してください)" });
    }, 3000);
    return () => clearInterval(timer);
  }, [audit]);

  async function loadLogs() {
    const res = await fetch("/api/fax-agent?logs=1&hours=12");
    if (res.ok) setLogs((await res.json()).logs || []);
  }

  function logText(list) {
    return list
      .map((x) => `${new Date(x.t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })} [${x.l}] ${x.m}`)
      .join("\n");
  }

  async function copyLogs(list) {
    const text = logText(list);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
    setCopied(`${list.length}行をコピーしました`);
    setTimeout(() => setCopied(""), 2500);
  }

  useEffect(() => {
    if (!logOpen) return undefined;
    loadLogs();
    const timer = setInterval(loadLogs, 30000);
    return () => clearInterval(timer);
  }, [logOpen]);

  async function load() {
    const res = await fetch("/api/fax-agent");
    if (!res.ok) return;
    const data = await res.json();
    setForm((prev) => prev || data.settings);
    setHeartbeat(data.heartbeat);
  }

  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, []);

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setMessage("");
    const res = await fetch("/api/fax-agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    setMessage(res.ok ? "保存しました(薬局PCには15秒ほどで反映されます)" : data.error || "保存に失敗しました");
  }

  const status = agentStatus(heartbeat);

  return (
    <section style={styles.section}>
      <h3 style={styles.sectionTitle}>FAX取込アプリ(薬局PC用)</h3>
      <div style={{ ...styles.status, color: status.color }}>{status.label}</div>

      {form && (
        <form style={styles.form} onSubmit={save}>
          <label style={styles.label}>
            FAXが保存されるフォルダ
            <input
              style={styles.input}
              value={form.fax_folder}
              onChange={(e) => setForm({ ...form, fax_folder: e.target.value })}
            />
          </label>

          <label style={styles.toggleRow}>
            <input
              type="checkbox"
              checked={form.auto_print}
              onChange={(e) => setForm({ ...form, auto_print: e.target.checked })}
            />
            届いた処方箋を自動で印刷する
          </label>

          {form.auto_print && (
            <label style={styles.label}>
              プリンタ名(空欄ならいつも使うプリンタ)
              <input
                style={styles.input}
                value={form.printer}
                placeholder="例: Brother HL-L2375DW"
                onChange={(e) => setForm({ ...form, printer: e.target.value })}
              />
            </label>
          )}

          <label style={styles.toggleRow}>
            <input
              type="checkbox"
              checked={form.auto_update !== false}
              onChange={(e) => setForm({ ...form, auto_update: e.target.checked })}
            />
            アプリを新しい版に自動で更新する
          </label>

          {message && <p style={styles.message}>{message}</p>}
          <button style={styles.button} type="submit" disabled={saving}>
            {saving ? "保存中..." : "保存"}
          </button>
        </form>
      )}

      <div style={styles.downloadBox}>
        <button type="button" style={styles.logReload} onClick={startAudit} disabled={audit && ["pending", "running"].includes(audit.status)}>
          FAXフォルダを照合する(直近24時間)
        </button>
        {audit && ["pending", "running"].includes(audit.status) && <p style={styles.logEmpty}>薬局PCに確認中...(15秒ほどかかります)</p>}
        {audit && audit.status === "failed" && <p style={{ ...styles.logEmpty, color: "#dc2626" }}>{audit.error}</p>}
        {audit && audit.status === "done" && audit.result && (
          <div>
            <p style={{ fontSize: "0.85rem", margin: "0.5rem 0", color: audit.result.unhandled ? "#dc2626" : "#047857", fontWeight: 600 }}>
              フォルダのFAX {audit.result.total}件 / 未取込 {audit.result.unhandled}件
            </p>
            <label style={{ fontSize: "0.8rem", display: "flex", gap: "0.3rem", alignItems: "center", marginBottom: "0.3rem" }}>
              <input type="checkbox" checked={auditAll} onChange={(e) => setAuditAll(e.target.checked)} />
              取込済みも表示
            </label>
            <div style={styles.logBox}>
              {audit.result.files
                .filter((x) => auditAll || !x.h)
                .slice()
                .reverse()
                .map((x) => (
                  <div key={x.n} style={{ color: x.h ? "#374151" : "#dc2626" }}>
                    {x.h ? "○" : "×未取込"} {x.t} {x.n}
                  </div>
                ))}
              {!auditAll && audit.result.unhandled === 0 && <div>未取込のFAXはありません</div>}
            </div>
          </div>
        )}
      </div>

      <div style={styles.downloadBox}>
        <button type="button" style={styles.logToggle} onClick={() => setLogOpen(!logOpen)}>
          {logOpen ? "▼" : "▶"} 動作ログ(直近12時間)
        </button>
        {logOpen && (
          <div>
            <div style={styles.logBar}>
              <label style={{ fontSize: "0.8rem", display: "flex", gap: "0.3rem", alignItems: "center" }}>
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                エラー・警告だけ
              </label>
              <span style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                {copied && <span style={{ fontSize: "0.75rem", color: "#047857" }}>{copied}</span>}
                <button
                  type="button"
                  style={styles.logReload}
                  onClick={() => copyLogs((logs || []).filter((x) => !onlyProblems || x.l !== "I").slice().reverse())}
                >
                  コピー
                </button>
                <button type="button" style={styles.logReload} onClick={loadLogs}>
                  更新
                </button>
              </span>
            </div>
            {logs === null ? (
              <p style={styles.logEmpty}>読み込み中...</p>
            ) : (
              (() => {
                const shown = logs.filter((x) => !onlyProblems || x.l !== "I").reverse();
                if (shown.length === 0) return <p style={styles.logEmpty}>ログがありません(アプリを ver 1.5.4 以上にすると、ここに表示されます)</p>;
                return (
                  <div style={styles.logBox}>
                    {shown.map((x, i) => (
                      <div key={`${x.t}-${i}`} style={{ color: x.l === "E" || x.l === "C" ? "#dc2626" : x.l === "W" ? "#b45309" : "#374151" }}>
                        <span style={{ color: "#9ca3af" }}>{new Date(x.t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span> {x.m}
                      </div>
                    ))}
                  </div>
                );
              })()
            )}
          </div>
        )}
      </div>

      <div style={styles.downloadBox}>
        <a style={styles.downloadButton} href="/downloads/process-rx-agent.exe" download>
          アプリをダウンロード
        </a>
        <ol style={styles.stepList}>
          <li>FAXフォルダが見える薬局のパソコンでダウンロードして開く(ブラウザの警告は「保存」→「保持する」)</li>
          <li>「WindowsによってPCが保護されました」と出たら「詳細情報」→「実行」</li>
          <li>合言葉を入力し、あとはEnterで進む</li>
          <li>黒い画面は閉じずに最小化しておく</li>
        </ol>
      </div>
    </section>
  );
}

const styles = {
  logToggle: { border: "none", background: "none", fontSize: "0.9rem", fontWeight: 600, cursor: "pointer", padding: "0.2rem 0", color: "#111" },
  logBar: { display: "flex", justifyContent: "space-between", alignItems: "center", margin: "0.4rem 0" },
  logReload: { border: "1px solid #d1d5db", background: "#fff", borderRadius: "6px", fontSize: "0.8rem", padding: "0.25rem 0.7rem", cursor: "pointer" },
  logBox: { maxHeight: "22rem", overflowY: "auto", background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: "6px", padding: "0.5rem", fontSize: "0.72rem", lineHeight: 1.5, fontFamily: "ui-monospace, Menlo, Consolas, monospace", wordBreak: "break-all", userSelect: "text" },
  logEmpty: { fontSize: "0.8rem", color: "#6b7280" },
  section: {
    background: "#fff",
    borderRadius: "10px",
    padding: "1rem",
    boxShadow: "0 1px 6px rgba(0,0,0,0.06)",
    marginBottom: "1rem",
  },
  sectionTitle: { fontSize: "0.95rem", marginBottom: "0.4rem" },
  status: { fontSize: "0.8rem", marginBottom: "0.8rem", fontWeight: 600 },
  form: { display: "flex", flexDirection: "column", gap: "0.7rem" },
  label: { display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "#333" },
  toggleRow: { display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.9rem" },
  input: { padding: "0.6rem", borderRadius: "6px", border: "1px solid #ccc", fontSize: "0.9rem" },
  message: { color: "#16a34a", fontSize: "0.85rem", margin: 0 },
  button: {
    padding: "0.6rem 1rem",
    borderRadius: "6px",
    border: "none",
    background: "#2563eb",
    color: "#fff",
    fontSize: "0.9rem",
    cursor: "pointer",
    alignSelf: "flex-start",
  },
  downloadBox: { marginTop: "1.2rem", paddingTop: "1rem", borderTop: "1px solid #f0f0f0" },
  downloadButton: {
    display: "inline-block",
    padding: "0.55rem 1rem",
    borderRadius: "6px",
    border: "1px solid #2563eb",
    color: "#2563eb",
    fontSize: "0.85rem",
    textDecoration: "none",
  },
  stepList: { fontSize: "0.8rem", color: "#555", margin: "0.8rem 0 0 0", paddingLeft: "1.2rem", lineHeight: 1.7 },
};
