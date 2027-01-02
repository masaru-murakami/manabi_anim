// ログイン: Googleアカウント(IDトークンを検証) → 署名つきセッションCookie。
// 許可リスト(環境変数のメール/ドメイン/管理者と、管理画面で追加した allowlist.mjs)に載った人と、招待コードで入った人(invites.mjs)だけが使える。GOOGLE_CLIENT_ID が無い手元の開発では認証なし(本番では起動しない)。
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { policy, verifyGoogleIdToken, learnerIdFor } from "./googleAuth.mjs";

const COOKIE = "ma_session", TTL = 7 * 24 * 3600;
const csv = (s) => (s ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

export function createAuth(env = process.env, { fetchFn = fetch, invites, allowlist, access } = {}) {
  const { clientId, domains, emails } = policy(env), admins = csv(env.LEARNING_ADMINS), production = env.NODE_ENV === "production";
  const configured = env.LEARNING_TOKEN_SECRET?.trim() ?? "";
  if (production && (!clientId || configured.length < 32)) throw new Error("本番では GOOGLE_CLIENT_ID と LEARNING_TOKEN_SECRET(32文字以上)が必要です");
  if (clientId && !(domains.length || emails.length || admins.length)) throw new Error("許可する利用者がありません: LEARNING_ADMINS / LEARNING_ALLOWED_EMAILS / LEARNING_ALLOWED_DOMAINS のいずれかを設定してください");
  const enabled = Boolean(clientId), secret = configured || randomBytes(32).toString("hex");
  const sign = (s) => createHmac("sha256", secret).update("anim-session:" + s).digest("base64url");
  // 許可リストは毎回照合する(環境変数や管理画面の一覧から外せば、発行済みのセッションも使えなくなる)
  const fixed = (email) => Boolean(email) && (admins.includes(email) || emails.includes(email) || domains.includes(email.split("@")[1] ?? ""));
  const allowed = (email) => fixed(email) || Boolean(email && allowlist?.has(email));
  const issue = (claims, now = Date.now()) => { const b = Buffer.from(JSON.stringify({ ...claims, exp: Math.floor(now / 1000) + TTL })).toString("base64url"); return `${b}.${sign(b)}`; };
  function read(token, now = Date.now()) {
    const [b, s] = String(token ?? "").split("."); if (!b || !s) return null;
    const want = Buffer.from(sign(b)), got = Buffer.from(s); if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    try {
      const c = JSON.parse(Buffer.from(b, "base64url").toString()); if (!(c.exp * 1000 > now)) return null;
      // cls: ランチャーのクラスに入っていてログインした人。クラスから外れたかは、サーバーの次の段で毎回(1分ごとに)確かめる
      if (/^g-[0-9a-f]{24}$/.test(c.uid)) return allowed(c.email) || (c.cls === true && access?.enabled) ? c : null;
      return /^i-[0-9a-f]{24}$/.test(c.uid) && invites?.stillValid(c.inv, c.uid, now) ? c : null; // 招待コードも毎回照合する
    } catch { return null; }
  }
  const cookie = (value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${production ? "; Secure" : ""}`;
  return {
    enabled, clientId, issue, allowed,
    /** 環境変数で決まっている許可(管理画面では変えられない) */
    fixed: { admins, emails, domains, has: fixed },
    /** リクエストの利用者。認証なし(手元)は管理者扱いの1人。未ログインは null */
    userOf(req) {
      if (!enabled) return { uid: null, name: null, admin: true, guest: false, canSaveModel: true };
      const raw = String(req.headers.cookie ?? "").split(/;\s*/).find((x) => x.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
      const c = read(raw); const guest = c?.uid.startsWith("i-");
      // canSaveModel: 3D モデルをサーバーに保存できる人。管理者と、許可リスト(管理画面か LEARNING_ALLOWED_EMAILS)に個別に載せた人だけ。学校のドメインで入った人・招待コードの人は含まない
      const canSaveModel = Boolean(c) && !guest && (admins.includes(c.email) || emails.includes(c.email) || Boolean(allowlist?.has(c.email)));
      // school: 環境変数で許可したドメインのアカウント(許可リストに個別に載せた人・招待コードの人は含まない)
      return c ? { uid: c.uid, name: c.name ?? null, email: guest ? null : c.email ?? null, viaClass: !guest && !allowed(c.email), admin: !guest && admins.includes(c.email), guest, canSaveModel, school: !guest && domains.includes(String(c.email ?? "").split("@")[1] ?? "") } : null;
    },
    async login(credential) { // GoogleのIDトークン → Set-Cookie の値
      // ランチャーの台帳を使うときは、だれのアカウントかだけ確かめ、許可は下で判定する(クラスに入っている人もログインできる)
      const who = await verifyGoogleIdToken(credential, access?.enabled ? { clientId, fetchFn } : { clientId, domains, emails: [...emails, ...admins, ...(allowlist?.emails() ?? [])], fetchFn });
      const cls = !allowed(who.email) && Boolean(who.email) && Boolean(await access?.known(who.email));
      if (!allowed(who.email) && !cls) throw new Error("this Google account is not allowed to use this app");
      return cookie(issue({ uid: learnerIdFor(who.sub), email: who.email, name: who.name, ...(cls ? { cls: true } : {}) }), TTL);
    },
    loginInvite(body) { // 招待コードと名前 → Set-Cookie の値
      const g = invites.redeem(body);
      return cookie(issue({ uid: g.uid, name: g.name, inv: g.code }), TTL);
    },
    logoutCookie: () => cookie("", 0),
  };
}
