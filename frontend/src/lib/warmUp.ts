import { API_URL } from "./apiBase";

// Waits that can be paid before anyone is looking at a spinner: waking the server (a
// free host sleeps when idle), downloading the Cardano library the payment screens use,
// including the large one that checks a transaction's scripts before the wallet is
// asked, and reading the network's settings.

let woken = false;
let loaded = false;

export function warmUp(inApp: boolean): void {
  if (!woken) {
    woken = true;
    fetch(`${API_URL}/api/desks`).catch(() => undefined);
  }
  if (!inApp || loaded) return;
  loaded = true;
  const load = () => {
    void Promise.all([import("@meshsdk/core"), import("@meshsdk/core-cst"), import("@mensa/deploy/chain"), import("@mensa/deploy/build"), import("@mensa/deploy/versions"), import("scalus")])
      .then(async () => {
        const { builderProvider } = await import("./provider");
        await (await builderProvider()).fetchProtocolParameters();
      })
      .catch(() => {
        loaded = false;
      });
  };
  // Let the screen paint first.
  setTimeout(load, 800);
}
