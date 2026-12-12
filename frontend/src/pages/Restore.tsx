import { useEffect, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { api } from "../lib/api";
import { friendlyError } from "../lib/applyChange";
import { deployment, readDeskMeta } from "../lib/deployment";
import { short } from "../lib/format";

// The desk exists on the network but the Mensa server has no record of it (it was restarted
// and keeps its data on temporary storage). Everything needed is in the desk's record, which
// this browser holds, so the server's copy is put back without asking anything of the person.
export function Restore({ onDone }: { onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!deployment) return;
    const record = deployment;
    const meta = readDeskMeta(record.wallet.address);
    setErr(null);
    (async () => {
      await api.publishDesk(record);
      await api.createDeskFor(record.wallet.address, {
        name: meta?.name ?? `Desk ${short(record.wallet.address, 8, 4)}`,
        approvers: record.roles.approvers.map((a) => a.keyHash),
        threshold: record.settings.threshold,
      });
      await Promise.allSettled(Object.entries(meta?.labels ?? {}).map(([k, n]) => api.setLabelFor(record.wallet.address, k, n)));
    })().then(onDone, (e: unknown) => setErr(friendlyError(e)));
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  return err ? (
    <Notice kind="bad" title="We could not reach the Mensa server">
      {err} <button className="linklike" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
    </Notice>
  ) : (
    <Loading />
  );
}
