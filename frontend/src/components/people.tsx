import type { CSSProperties } from "react";

import { useDirectory } from "../lib/directory";

// Initials in a soft colour that stays the same for the same name.
const TONES: [string, string][] = [
  ["#d8f5f1", "#0b6b63"],
  ["#eaf7c9", "#4c6b0b"],
  ["#e6e9fb", "#3a45a1"],
  ["#fde9d9", "#9a4a12"],
  ["#f6e4f3", "#86307a"],
  ["#e4eef7", "#1f5a8a"],
];

function tone(name: string): [string, string] {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function Avatar({ name, size = 36, done }: { name: string; size?: number; done?: boolean }) {
  const [bg, fg] = tone(name);
  const style: CSSProperties = { width: size, height: size, fontSize: Math.round(size * 0.36), background: bg, color: fg };
  return (
    <span className={`person-avatar ${done ? "done" : ""}`} style={style} aria-hidden>
      {initials(name)}
      {done && <i className="person-tick">✓</i>}
    </span>
  );
}

/** A person or company by name, with the address as small print when asked. */
export function Person({ id, sub, size = 36, done, you }: { id: string; sub?: string; size?: number; done?: boolean; you?: boolean }) {
  const { nameOf } = useDirectory();
  const name = nameOf(id);
  return (
    <span className="person">
      <Avatar name={name} size={size} done={done} />
      <span className="person-text">
        <b>
          {name}
          {you && <em className="you-pill">You</em>}
        </b>
        {sub && <small>{sub}</small>}
      </span>
    </span>
  );
}
