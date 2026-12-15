// Signed cookies for the web viewer (/notas). The key is the GitHub OAuth app's client secret, already a
// Worker secret, with a label per use, so the viewer needs no new secret to set up.
const enc = new TextEncoder();
export const SESSION_TTL = 7 * 86400; // seconds

async function hmac(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Constant-time comparison of two strings (digests first, so lengths don't leak either). */
async function same(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}

/** "<expiry>.<signature>", valid for the owner for SESSION_TTL seconds. */
export async function signSession(secret: string, owner: string, now = Math.floor(Date.now() / 1000)) {
  const exp = now + SESSION_TTL;
  return `${exp}.${await hmac(secret, `web-session|${owner}|${exp}`)}`;
}

export async function verifySession(secret: string, owner: string, value: string, now = Math.floor(Date.now() / 1000)) {
  const [exp, sig] = value.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  return same(sig, await hmac(secret, `web-session|${owner}|${exp}`));
}

/** Sign-in in progress: "<state>.<verifier>.<expiry>.<signature>", valid for 10 minutes. */
export async function signPending(secret: string, state: string, verifier: string, now = Math.floor(Date.now() / 1000)) {
  const exp = now + 600;
  return `${state}.${verifier}.${exp}.${await hmac(secret, `web-oauth|${state}|${verifier}|${exp}`)}`;
}

export async function verifyPending(secret: string, value: string, now = Math.floor(Date.now() / 1000)) {
  const [state, verifier, exp, sig] = value.split(".");
  if (!state || !verifier || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now) return null;
  return (await same(sig, await hmac(secret, `web-oauth|${state}|${verifier}|${exp}`))) ? { state, verifier } : null;
}
