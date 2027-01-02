// ランチャー(マナビ apps ライブラリー)のクラス台帳に、この人が費用のかかる操作(保存など)をしてよいかを問い合わせる。
// 全アプリで同じファイル(manabi-launcher の server/access.mjs と対)。直すときは、ほかのアプリのものも同じに直す。
//   LAUNCHER_ACCESS_URL … ランチャーの URL(例 https://manabi-launcher-….run.app)
//   ACCESS_API_TOKEN    … 問い合わせの合言葉(全アプリとランチャーで同じ値、Secret Manager)
// どちらかが無いとき(手元の開発など)は台帳を使わない(enabled: false)。その場合の扱いは各アプリが決める(今までどおり)。
// 答えは1分覚えておく。ランチャーに届かないときは、覚えている答え(10分まで)を使い、それも無ければ「権限なし」にする(費用を守る側に倒す)。
const FRESH = 60_000, STALE = 10 * 60_000, TIMEOUT = 5_000;
const NONE = Object.freeze({ known: false, admin: false, perms: {}, classes: [], error: null });

export function createLauncherAccess(env = process.env, { fetchFn = fetch, now = () => Date.now() } = {}) {
  const base = String(env.LAUNCHER_ACCESS_URL ?? "").trim().replace(/\/+$/, ""), token = String(env.ACCESS_API_TOKEN ?? "").trim();
  const enabled = Boolean(base && token);
  const cache = new Map(), pending = new Map();

  async function ask(email) {
    const res = await fetchFn(`${base}/api/access`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ email }), signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!res.ok) throw new Error(`ランチャーの台帳に問い合わせできませんでした(${res.status})`);
    const j = await res.json();
    return { known: j.known === true, admin: j.admin === true, perms: j.perms ?? {}, classes: Array.isArray(j.classes) ? j.classes : [], error: null };
  }

  /** この人の権限 { known, admin, perms: { anim, manga, duel, manzai }, classes, error }。台帳を使わない環境では null */
  async function lookup(email) {
    if (!enabled) return null;
    const mail = String(email ?? "").trim().toLowerCase();
    if (!mail) return NONE;
    const hit = cache.get(mail), t = now();
    if (hit && t - hit.at < FRESH) return hit.value;
    if (!pending.has(mail)) pending.set(mail, ask(mail).then(
      (value) => { cache.set(mail, { value, at: now() }); if (cache.size > 5000) cache.delete(cache.keys().next().value); return value; },
      (e) => { console.error("[launcherAccess]", e.message); const old = cache.get(mail); return old && now() - old.at < STALE ? old.value : { ...NONE, error: e.message }; },
    ).finally(() => pending.delete(mail)));
    return pending.get(mail);
  }
  /** perm(anim / manga / duel / manzai)が使えるか。台帳を使わない環境では null(各アプリの今までの扱いに任せる) */
  async function can(email, perm) {
    const a = await lookup(email);
    return a === null ? null : a.perms?.[perm] === true;
  }
  /** どれかの有効なクラスに入っているか(ログインを認めるため)。台帳を使わない環境では false */
  const known = async (email) => Boolean((await lookup(email))?.known);
  return { enabled, lookup, can, known, forget: () => cache.clear() };
}
