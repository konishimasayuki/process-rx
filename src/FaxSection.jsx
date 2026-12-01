import { useState } from "react";
import FaxQueue from "./FaxQueue.jsx";
import DrugMap from "./DrugMap.jsx";

// スマホの「処方箋」タブ: 受信一覧と、薬変換表を切り替える
export default function FaxSection({ canManage }) {
  const [sub, setSub] = useState("list");
  return (
    <div>
      <div style={styles.tabs}>
        {[
          ["list", "受信一覧"],
          ["drugmap", "薬変換表"],
        ].map(([key, label]) => (
          <button key={key} type="button" style={sub === key ? styles.on : styles.off} onClick={() => setSub(key)}>
            {label}
          </button>
        ))}
      </div>
      {sub === "list" ? <FaxQueue canManage={canManage} /> : <DrugMap />}
    </div>
  );
}

const base = { flex: 1, padding: "0.6rem", fontSize: "0.95rem", cursor: "pointer", border: "1px solid #2563eb" };
const styles = {
  tabs: { display: "flex", margin: "0.6rem 1rem 0", borderRadius: "10px", overflow: "hidden" },
  on: { ...base, background: "#2563eb", color: "#fff" },
  off: { ...base, background: "#fff", color: "#2563eb" },
};
