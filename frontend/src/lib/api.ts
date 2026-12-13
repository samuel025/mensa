import type { DeskVersion } from "@mensa/deploy/versions";

import { config } from "../config";
import { deployment } from "./deployment";
import { hasSigner, sessionToken, signIn } from "./session";

// Client for the signature backend (off-chain/src/server/app.ts).

export type InvoiceStatus = "registered" | "awaiting_approval" | "ready" | "paid";

export type DeskRecord = { id: string; wallet?: string; name: string; approvers: string[]; threshold: number; createdAt: string };

export type InvoiceView = {
  id: string;
  deskId: string;
  invoiceNumber: string;
  fileHash: string;
  supplierAddress: string;
  amount: string;
  unit?: string;
  /** A batch payment's lines; `amount` is their total. */
  lines?: import("@mensa/batch").BatchLine[] | null;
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

export type PaymentRequestView = { id: string; wallet?: string; customer: string; reference: string; amount: string; unit?: string; dueDate: string; createdAt: string };

export type DeskVersionView = DeskVersion & { createdAt: string };

export type WebhookView = { host: string | null; events: { type: string; order: string | null; delivered: boolean; attempts: number; status: string; at: string }[] };

export type AccountView = { wallet: string; order: string; amount: string; address: string; createdAt: string };

/** A change of team as it was announced: who, how many must agree, and from when it can be applied. */
export type AnnouncedTeam = { members: string[]; threshold: number; addresses: string[]; nextApply: number };

/** An administrator transaction waiting for the other people who must sign it. */
export type ProposalView = {
  id: string;
  wallet: string;
  kind: "rules" | "team" | "team-apply" | "close" | "recover";
  change: (import("@mensa/deploy/versions").RulesChange & Partial<AnnouncedTeam>) | null;
  unsignedTx: string;
  signers: string[];
  signed: string[];
  createdBy: string;
  createdAt: string;
  status: "open" | "submitted" | "cancelled";
  txHash: string | null;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = async (token: string | null): Promise<Response> => {
    try {
      return await fetch(`${config.apiUrl}${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token && method !== "GET" ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, `Cannot reach the Mensa backend at ${config.apiUrl}. Start it with: npm run server (in off-chain/).`);
    }
  };
  let res = await send(sessionToken());
  // A change the server will only take from someone signed in: ask the wallet, then try once more.
  if (res.status === 401 && method !== "GET") {
    if (!hasSigner()) throw new ApiError(401, "Connect your wallet first: only this desk's own people can change it.");
    let token: string;
    try {
      token = await signIn();
    } catch (e) {
      throw new ApiError(401, e instanceof Error ? e.message : "Could not sign in.");
    }
    res = await send(token);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`);
  return json as T;
}

/** Desk-specific calls name the desk they are about, so one backend can serve many. */
const forDesk = (path: string) => `${path}?wallet=${encodeURIComponent(deployment?.wallet.address ?? "")}`;

export type PublishedDesk = { wallet: string; record: import("@mensa/deploy/record").DeploymentRecord; name: string | null; createdAt: string };

export const api = {
  labels: () => call<Record<string, string>>("GET", forDesk("/api/labels")),
  setLabel: (key: string, name: string) => call<{ key: string; name: string }>("PUT", forDesk("/api/labels"), { key, name }),
  accounts: () => call<AccountView[]>("GET", forDesk("/api/accounts")),
  createAccount: (b: { order: string; amount: string }) => call<AccountView>("POST", forDesk("/api/accounts"), b),
  /** A new secret key for the desk; shown once, and it retires the one before. */
  accountKey: () => call<{ key: string }>("POST", forDesk("/api/accounts/key"), {}),
  requestAccount: (id: string) => call<AccountView>("POST", `/api/requests/${encodeURIComponent(id)}/account`, {}),
  checkoutAccount: (order: string) => call<{ address: string }>("POST", forDesk("/api/accounts/checkout"), { order }),
  relayer: () => call<{ address: string | null }>("GET", "/api/accounts/relayer"),
  webhook: () => call<WebhookView>("GET", forDesk("/api/webhooks")),
  setWebhook: (url: string) => call<{ url: string; secret: string }>("PUT", forDesk("/api/webhooks"), { url }),
  testWebhook: () => call<{ queued: boolean }>("POST", forDesk("/api/webhooks/test"), {}),
  removeWebhook: () => call<{ removed: boolean }>("DELETE", forDesk("/api/webhooks")),
  requests: () => call<PaymentRequestView[]>("GET", forDesk("/api/requests")),
  request: (id: string) => call<PaymentRequestView>("GET", `/api/requests/${id}`),
  createRequest: (b: { customer: string; reference: string; amount: string; unit?: string; dueDate: string }) => call<PaymentRequestView>("POST", forDesk("/api/requests"), b),
  /** Ask the server to re-read the approvers from the chain. */
  syncTeam: () => call<{ members: string[]; threshold: number }>("POST", forDesk("/api/desks/team"), {}),
  deskVersions: () => call<DeskVersionView[]>("GET", forDesk("/api/versions")),
  addDeskVersion: (b: Omit<DeskVersionView, "createdAt">) => call<DeskVersionView>("POST", forDesk("/api/versions"), b),
  proposals: () => call<ProposalView[]>("GET", forDesk("/api/proposals")),
  propose: (b: Pick<ProposalView, "kind" | "change" | "unsignedTx" | "signers" | "createdBy">) => call<ProposalView>("POST", forDesk("/api/proposals"), b),
  signProposal: (id: string, witness: string) => call<ProposalView>("POST", `/api/proposals/${id}/approvals`, { witness }),
  signedProposal: (id: string) => call<{ tx: string; signers: string[]; complete: boolean }>("GET", `/api/proposals/${id}/signed`),
  proposalSubmitted: (id: string, txHash: string) => call<ProposalView>("POST", `/api/proposals/${id}/submitted`, { txHash }),
  cancelProposal: (id: string) => call<ProposalView>("POST", `/api/proposals/${id}/cancel`, {}),
  desks: () => call<DeskRecord[]>("GET", forDesk("/api/desks")),
  deleteInvoice: (id: string) => call<{ deleted: string }>("DELETE", `/api/invoices/${id}`),
  renameDesk: (id: string, name: string) => call<DeskRecord>("PUT", `/api/desks/${id}`, { name }),
  testMoney: (address: string) => call<{ tx: string }>("POST", "/api/faucet", { address }),
  createDesk: (b: { name: string; approvers: string[]; threshold: number }) => call<DeskRecord>("POST", forDesk("/api/desks"), b),
  /** Publish a desk's record so the people invited to it can open it. */
  publishDesk: (record: import("@mensa/deploy/record").DeploymentRecord) => call<{ wallet: string }>("POST", "/api/deployments", { record }),
  /** Desks that name this key as administrator or approver. */
  desksFor: (keyHash: string) => call<PublishedDesk[]>("GET", `/api/deployments?member=${keyHash}`),
  /** Publish the desk made in the app: its record, then the app-side desk with its name. */
  createDeskFor: (wallet: string, b: { name: string; approvers: string[]; threshold: number }) =>
    call<DeskRecord>("POST", `/api/desks?wallet=${encodeURIComponent(wallet)}`, b),
  setLabelFor: (wallet: string, key: string, name: string) =>
    call<{ key: string; name: string }>("PUT", `/api/labels?wallet=${encodeURIComponent(wallet)}`, { key, name }),
  invoices: (deskId?: string) => call<InvoiceView[]>("GET", `/api/invoices${deskId ? `?deskId=${deskId}` : ""}`),
  invoice: (id: string) => call<InvoiceView>("GET", `/api/invoices/${id}`),
  createInvoice: (b: {
    deskId: string;
    invoiceNumber: string;
    fileHash: string;
    supplierAddress: string;
    amount: string;
    unit?: string;
    dueDate: string;
    lines?: import("@mensa/batch").BatchLine[];
  }) => call<InvoiceView>("POST", "/api/invoices", b),
  attachTx: (id: string, b: { unsignedTx: string; requiredSigners: string[]; validUntil: number }) =>
    call<InvoiceView>("PUT", `/api/invoices/${id}/tx`, b),
  approve: (id: string, witness: string) => call<InvoiceView>("POST", `/api/invoices/${id}/approvals`, { witness }),
  signed: (id: string) =>
    call<{ tx: string; signers: string[]; complete: boolean; validUntil: number }>("GET", `/api/invoices/${id}/signed`),
  paid: (id: string, txHash: string) => call<InvoiceView>("POST", `/api/invoices/${id}/paid`, { txHash }),
  reset: (id: string) => call<InvoiceView>("POST", `/api/invoices/${id}/reset`, {}),
};
