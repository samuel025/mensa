import { useState } from "react";

import { api } from "../lib/api";

/** Asks the server to send mock USDCx to the connected wallet. Test network only. */
export function TestMoney({ address, className }: { address: string; className: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string>();
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={state !== "idle"}
        onClick={() => {
          setState("sending");
          setError(undefined);
          api.testMoney(address).then(
            () => setState("sent"),
            (e: unknown) => (setState("idle"), setError(e instanceof Error ? e.message : "Could not send it.")),
          );
        }}
      >
        {state === "idle" ? "Get test USDCx" : state === "sending" ? "Sending…" : "Sent: 1,000 USDCx, arriving in a minute or two"}
      </button>
      {error && <span style={{ color: "#b3262b", fontSize: 13, padding: "0 12px" }}>{error}</span>}
    </>
  );
}
