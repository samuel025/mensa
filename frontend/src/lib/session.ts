import { config } from "../config";

// Signing in to the backend with the connected wallet. The wallet signs a
// one-time message (CIP-30 signData); the server answers with a token that
// lasts a week. It moves no money and is only asked for when something changes.

export type Signer = { keyHash: string; sign: (message: string) => Promise<{ signature: string; key: string }> };

let signer: Signer | null = null;
let signing: Promise<string> | null = null;

export function setSigner(next: Signer | null) {
  signer = next;
}

export const hasSigner = () => signer !== null;

const storedAt = (keyHash: string) => `mensa.session.${keyHash}`;
export const sessionToken = (): string | null => (signer ? localStorage.getItem(storedAt(signer.keyHash)) : null);

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${config.apiUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(json.error ?? `Sign-in failed (${res.status})`);
  return json;
}

/** Ask the wallet for a signature and keep the session. Requests made together share one prompt. */
export function signIn(): Promise<string> {
  const who = signer;
  if (!who) return Promise.reject(new Error("Connect your wallet first."));
  signing ??= (async () => {
    localStorage.removeItem(storedAt(who.keyHash));
    const { message } = await post<{ message: string }>("/api/session/challenge", {});
    let signed: { signature: string; key: string };
    try {
      signed = await who.sign(message);
    } catch {
      throw new Error("Sign the message in your wallet to make changes to the desk. It moves no money.");
    }
    const { token } = await post<{ token: string }>("/api/session", { message, signature: signed.signature, key: signed.key });
    localStorage.setItem(storedAt(who.keyHash), token);
    return token;
  })().finally(() => {
    signing = null;
  });
  return signing;
}
