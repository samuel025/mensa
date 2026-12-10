import type { ReactNode } from "react";

import { ApiError, type InvoiceStatus } from "../lib/api";
import { Spinner } from "./ui";

export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  registered: "Registered",
  awaiting_approval: "Awaiting approval",
  ready: "Ready to submit",
  paid: "Paid",
};

export function StatusBadge({ status }: { status: InvoiceStatus }) {
  return <span className={`status ${status}`}>{STATUS_LABEL[status]}</span>;
}

export function Notice({ kind = "info", children, title }: { kind?: "info" | "warn" | "bad" | "good"; children: ReactNode; title?: string }) {
  return (
    <div className={`notice ${kind === "info" ? "" : kind}`} role={kind === "bad" ? "alert" : undefined}>
      <div>
        {title && <strong style={{ fontWeight: 600, display: "block", marginBottom: 2 }}>{title}</strong>}
        {children}
      </div>
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, color: "var(--slate)", padding: "24px 0" }}>
      <Spinner /> {label}
    </div>
  );
}

/** Shown when the signature backend is not running, with the way to start it. */
export function ErrorNotice({ error }: { error: unknown }) {
  if (error instanceof ApiError && error.status === 0) {
    return (
      <Notice kind="warn" title="The Mensa backend is not running">
        Start it from the repository with <span className="mono">npm run server</span> inside <span className="mono">off-chain/</span>, then reload.
      </Notice>
    );
  }
  return <Notice kind="bad">{error instanceof Error ? error.message : "Something went wrong."}</Notice>;
}

export function Dots({ signed, needed }: { signed: number; needed: number }) {
  return (
    <span className="dots" title={`${signed} of ${needed} signatures`}>
      {Array.from({ length: needed }, (_, i) => (
        <i key={i} className={i < signed ? "on" : ""} />
      ))}
    </span>
  );
}
