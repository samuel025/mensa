import { API_URL } from "./apiBase";

// Two waits can be paid before anyone is looking at a spinner: waking the server (a free
// host sleeps when idle) and downloading the Cardano library the payment screens use.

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
    void Promise.all([import("@meshsdk/core"), import("@meshsdk/core-cst"), import("@mensa/deploy/chain"), import("@mensa/deploy/build")]).catch(() => {
      loaded = false;
    });
  };
  // Let the screen paint first.
  setTimeout(load, 800);
}
