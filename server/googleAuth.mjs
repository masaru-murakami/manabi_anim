// (manabi-パートナー AiLive-Avatar の server/learning/googleAuth.mjs を流用)
// Sign in with a Google account (Google Identity Services). The browser gets a Google ID token (a signed JWT) and sends it
// here; we check it ourselves (signature against Google's public keys, issuer, audience = OUR client ID, expiry, verified
// e-mail, optional allow-list) and then issue the same learning tokens as before. No Google token is kept, and the e-mail
// address is never stored: the learner is identified by a one-way pseudonym derived from Google's stable account ID ("sub").
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";

export const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const csv = (s) => (s ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Who may sign in. Empty lists = any Google account (fine for a public course); set either to restrict. */
export const policy = (env = process.env) => ({ clientId: env.GOOGLE_CLIENT_ID?.trim() || null, domains: csv(env.LEARNING_ALLOWED_DOMAINS), emails: csv(env.LEARNING_ALLOWED_EMAILS) });

/** Stable, opaque learner ID for a Google account. Matches the API's learnerId pattern; reveals nothing about the account. */
export const learnerIdFor = (sub) => "g-" + createHash("sha256").update("google:" + sub).digest("hex").slice(0, 24);

let certs = { keys: [], until: 0 };
async function keyFor(kid, fetchFn, now) {
  if (certs.until < now || !certs.keys.some((k) => k.kid === kid)) { // refresh when expired, or when Google rotated to a key we do not have
    const res = await fetchFn(CERTS_URL); if (!res.ok) throw new Error(`could not fetch Google's public keys (${res.status})`);
    const age = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 300);
    certs = { keys: (await res.json()).keys ?? [], until: now + Math.max(60, age) * 1000 };
  }
  return certs.keys.find((k) => k.kid === kid) ?? null;
}
export const resetCertCache = () => { certs = { keys: [], until: 0 }; };

/**
 * @returns {Promise<{sub:string, name?:string}>} or throws Error(message) — the message is safe to show to the learner.
 */
export async function verifyGoogleIdToken(idToken, { clientId, domains = [], emails = [], fetchFn = fetch, now = Date.now() } = {}) {
  if (!clientId) throw new Error("Google sign-in is not configured on this server");
  const [h, b, s] = String(idToken ?? "").split(".");
  if (!h || !b || !s) throw new Error("malformed Google token");
  let head, claims; try { head = JSON.parse(Buffer.from(h, "base64url").toString()); claims = JSON.parse(Buffer.from(b, "base64url").toString()); } catch { throw new Error("malformed Google token"); }
  if (head.alg !== "RS256") throw new Error("unexpected token algorithm"); // never accept "none" or a symmetric algorithm
  const jwk = await keyFor(head.kid, fetchFn, now); if (!jwk) throw new Error("unknown signing key");
  const ok = cryptoVerify("RSA-SHA256", Buffer.from(`${h}.${b}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
  if (!ok) throw new Error("bad signature");
  if (!ISSUERS.has(claims.iss)) throw new Error("token is not from Google");
  if (claims.aud !== clientId) throw new Error("token was issued for a different app");
  if (!(claims.exp * 1000 > now)) throw new Error("Google token expired; sign in again");
  if (claims.iat * 1000 > now + 300000) throw new Error("token issued in the future");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("token has no account ID");
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
  if (email && claims.email_verified !== true) throw new Error("the Google account's e-mail is not verified");
  if (domains.length || emails.length) {
    const hd = (claims.hd ?? email.split("@")[1] ?? "").toLowerCase();
    if (!(emails.includes(email) || (hd && domains.includes(hd)))) throw new Error("this Google account is not allowed to use this course");
  }
  // email is returned only so the caller can check an allow-list (e.g. studio editors); it must not be stored
  return { sub: claims.sub, name: typeof claims.name === "string" ? claims.name.slice(0, 60) : undefined, email: email || undefined };
}
