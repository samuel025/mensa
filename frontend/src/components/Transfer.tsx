import { useEffect, useState } from "react";

import { money } from "../lib/currency";
import { builderProvider } from "../lib/provider";
import { useAsync } from "../lib/useAsync";
import { Notice } from "./bits";

// Paying without connecting a wallet: an address made for this order, to send to
// from anywhere. The page watches it, and the parent watches the desk.

export function Transfer({ amount, getAddress, onOpen }: { amount: bigint; getAddress: () => Promise<{ address: string }>; onOpen: () => void }) {
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const there = useAsync(async () => {
    if (!address) return 0n;
    const { config } = await import("../config");
    const utxos = await (await builderProvider()).fetchAddressUTxOs(address);
    return utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === config.assetUnit).reduce((n, a) => n + BigInt(a.quantity), 0n);
  }, [address], () => 15000);
  const arrived = there.value ?? 0n;

  useEffect(() => {
    if (!address) return;
    onOpen();
    const t = setInterval(onOpen, 15000);
    return () => clearInterval(t);
  }, [address]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open() {
    setBusy(true);
    setErr(null);
    try {
      setAddress((await getAddress()).address);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not make an address. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(text);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div style={{ display: "grid", gap: 10, borderTop: "1px solid var(--line, #eee)", paddingTop: 16 }}>
      {!address ? (
        <>
          <p className="help">Rather not connect a wallet?</p>
          <button className="btn btn-cloud" disabled={busy} onClick={() => void open()}>{busy ? "Making your address…" : "Send from any wallet instead"}</button>
        </>
      ) : (
        <>
          <p>
            Send <b>{money(amount)}</b> to this address. It is for this order only.
          </p>
          <span className="mono" style={{ wordBreak: "break-all", fontSize: 13 }}>{address}</span>
          <div>
            <button className="btn btn-graphite btn-sm" onClick={() => void copy(address)}>{copied === address ? "Copied" : "Copy address"}</button>
          </div>
          {arrived === 0n ? (
            <p className="help">Waiting for your money. Your wallet adds about 1.2 test ADA to the transfer. Test network (preprod) only, and some exchanges cannot send to this kind of address.</p>
          ) : arrived < amount ? (
            <Notice kind="info">{money(arrived)} has arrived. If that is all you sent, send {money(amount - arrived)} more to the same address.</Notice>
          ) : (
            <Notice kind="info" title="Your money has arrived">It is being moved to the seller. You can keep this page open or close it.</Notice>
          )}
        </>
      )}
      {err && <Notice kind="bad">{err}</Notice>}
    </div>
  );
}
