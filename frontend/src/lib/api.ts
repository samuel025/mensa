import type { DeskVersion } from "@mensa/deploy/versions";

import { config } from "../config";

// Client for the signature backend (off-chain/src/server/app.ts).

export type InvoiceStatus = "registered" | "awaiting_approval" | "ready" | "paid";

export type DeskRecord = { id: string; name: string; approvers: string[]; threshold: number; createdAt: string };

export type InvoiceView = {
  id: string;
  deskId: string;
  invoiceNumber: string;
  fileHash: string;
  supplierAddress: string;
  amount: string;
  dueDate: string;
  status: InvoiceStatus;
  unsignedTx: string | null;
  requiredSigners: string[];
  validUntil: number | null;
  txHash: string | null;
  createdAt: string;
  progress: { required: string[]; signed: string[]; missing: string[]; threshold: number };
  approvals: { keyHash: string; at: string }[];
  log: { at: string; event: string; detail: string }[];
};

export type PaymentRequestView = { id: string; customer: string; reference: string; amount: string; dueDate: string; createdAt: string };

export type DeskVersionView = DeskVersion & { createdAt: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, `Cannot reach the Mensa backend at ${config.apiUrl}. Start it with: npm run server (in off-chain/).`);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`);
  return json as T;
}

export const api = {
  labels: () => call<Record<string, string>>("GET", "/api/labels"),
  setLabel: (key: string, name: string) => call<{ key: string; name: string }>("PUT", "/api/labels", { key, name }),
  requests: () => call<PaymentRequestView[]>("GET", "/api/requests"),
  request: (id: string) => call<PaymentRequestView>("GET", `/api/requests/${id}`),
  createRequest: (b: { customer: string; reference: string; amount: string; dueDate: string }) => call<PaymentRequestView>("POST", "/api/requests", b),
  deskVersions: () => call<DeskVersionView[]>("GET", "/api/versions"),
  addDeskVersion: (b: Omit<DeskVersionView, "createdAt">) => call<DeskVersionView>("POST", "/api/versions", b),
  desks: () => call<DeskRecord[]>("GET", "/api/desks"),
  createDesk: (b: { name: string; approvers: string[]; threshold: number }) => call<DeskRecord>("POST", "/api/desks", b),
  invoices: (deskId?: string) => call<InvoiceView[]>("GET", `/api/invoices${deskId ? `?deskId=${deskId}` : ""}`),
  invoice: (id: string) => call<InvoiceView>("GET", `/api/invoices/${id}`),
  createInvoice: (b: {
    deskId: string;
    invoiceNumber: string;
    fileHash: string;
    supplierAddress: string;
    amount: string;
    dueDate: string;
  }) => call<InvoiceView>("POST", "/api/invoices", b),
  attachTx: (id: string, b: { unsignedTx: string; requiredSigners: string[]; validUntil: number }) =>
    call<InvoiceView>("PUT", `/api/invoices/${id}/tx`, b),
  approve: (id: string, witness: string) => call<InvoiceView>("POST", `/api/invoices/${id}/approvals`, { witness }),
  signed: (id: string) =>
    call<{ tx: string; signers: string[]; complete: boolean; validUntil: number }>("GET", `/api/invoices/${id}/signed`),
  paid: (id: string, txHash: string) => call<InvoiceView>("POST", `/api/invoices/${id}/paid`, { txHash }),
  reset: (id: string) => call<InvoiceView>("POST", `/api/invoices/${id}/reset`, {}),
};
