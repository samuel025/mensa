import { useCallback, useEffect, useState } from "react";

import { setSigner } from "./session";

// CIP-30 wallet access. The page talks to the wallet's standard API directly;
// the chain-library bits (address -> key hash) load only when needed.

type Cip30 = {
  getUsedAddresses(): Promise<string[]>;
  getChangeAddress(): Promise<string>;
  signTx(tx: string, partial?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
  getNetworkId(): Promise<number>;
  /** CIP-30 message signing, used to sign in to the backend. */
  signData(address: string, payload: string): Promise<{ signature: string; key: string }>;
};

type Injected = { name: string; icon?: string; enable(): Promise<Cip30> };

export type Wallet = {
  id: string;
  name: string;
  icon?: string;
  api: Cip30;
  address: string;
  keyHash: string;
  networkId: number;
  /** The address as the wallet gave it, which is what it signs messages for. */
  addressHex: string;
};

export function installedWallets(): { id: string; name: string; icon?: string }[] {
  const c = (window as unknown as { cardano?: Record<string, Injected> }).cardano ?? {};
  return Object.entries(c)
    .filter(([, w]) => w && typeof w.enable === "function" && w.name)
    .map(([id, w]) => ({ id, name: w.name, icon: w.icon }));
}

const KEY = "mensa.wallet";

const hexOf = (text: string) => Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");

async function connect(id: string): Promise<Wallet> {
  const injected = (window as unknown as { cardano?: Record<string, Injected> }).cardano?.[id];
  if (!injected) throw new Error("That wallet is not available in this browser.");
  const api = await injected.enable();
  const used = await api.getUsedAddresses();
  const hex = used[0] ?? (await api.getChangeAddress());
  const { Address, resolvePaymentKeyHash } = await import("@meshsdk/core-cst");
  const parsed = Address.fromString(hex);
  if (!parsed) throw new Error("The wallet returned an address this app cannot read.");
  const address = parsed.toBech32();
  const keyHash = resolvePaymentKeyHash(address);
  return { id, name: injected.name, icon: injected.icon, api, address, addressHex: hex, keyHash, networkId: await api.getNetworkId() };
}

export function useWallet() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connectTo = useCallback(async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const w = await connect(id);
      // Before any screen sees the wallet, so its first change can already sign in.
      setSigner({ keyHash: w.keyHash, sign: (message) => w.api.signData(w.addressHex, hexOf(message)) });
      setWallet(w);
      localStorage.setItem(KEY, id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect the wallet.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const last = localStorage.getItem(KEY);
    if (last && installedWallets().some((w) => w.id === last)) void connectTo(last);
  }, [connectTo]);

  const disconnect = useCallback(() => {
    localStorage.removeItem(KEY);
    setSigner(null);
    setWallet(null);
  }, []);

  return { wallet, busy, error, connectTo, disconnect };
}
