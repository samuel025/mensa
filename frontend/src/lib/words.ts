import type { InvoiceStatus } from "./api";

// Everything a person reads about state, in one place, in plain words.

export const STATUS_WORD: Record<InvoiceStatus, string> = {
  registered: "Draft",
  awaiting_approval: "Waiting for approvals",
  ready: "Ready to send",
  paid: "Paid",
};

export const STATUS_HINT: Record<InvoiceStatus, string> = {
  registered: "Not sent for approval yet.",
  awaiting_approval: "Approvers need to review and approve it.",
  ready: "Everyone has approved. It only needs sending.",
  paid: "The money has been sent to the supplier.",
};

/** The four stages shown on an invoice, in order. */
export const STAGES = ["Created", "Approvals", "Sent", "Paid"] as const;

export function stageOf(status: InvoiceStatus): number {
  return { registered: 0, awaiting_approval: 1, ready: 2, paid: 3 }[status];
}

export function eventWord(event: string, who?: string): string {
  switch (event) {
    case "registered":
      return "Invoice created";
    case "tx_attached":
      return "Sent for approval";
    case "approved":
      return who ? `${who} approved` : "Approved";
    case "ready":
      return "All approvals received";
    case "paid":
      return "Payment sent";
    case "reset":
      return "Approval request withdrawn";
    default:
      return event.replace(/_/g, " ");
  }
}

/** A rule's refusal in everyday terms. */
export const REFUSAL: Record<string, string> = {
  "supplier allow-list": "This supplier is not on the approved list.",
  "asset allow-list": "This kind of payment is not allowed on this desk.",
  "spending cap for the payment token": "This payment would go over the desk's spending limit for the period.",
  "ADA spending cap": "This payment would go over the desk's limit on network funds for the period.",
  "network-fee ceiling": "The network fee for this payment is higher than the desk allows.",
  "treasury fee": "The Mensa fee is missing or too low.",
  "spending cap for the second currency": "This payment would go over the desk's spending limit for this currency.",
  "treasury fee for the second currency": "The Mensa fee is missing or too low.",
};
