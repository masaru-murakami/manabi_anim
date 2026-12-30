// マナビアニメ: パラパラアニメのツール(public/*.html)の配信 + ログイン + 作品の保存と管理(公開時)
import express from "express";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAuth } from "./auth.mjs";
import { createInvites } from "./invites.mjs";
import { createAllowlist, isEmail, normalizeEmail, parseEmails } from "./allowlist.mjs";
import { createMailer, inviteText } from "./mail.mjs";
import { startMirror } from "./mirror.mjs";
import { createWorks, isUserId, PROJECT_MAX, VIDEO_MAX } from "./works.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

export function createApp(env = process.env, { fetchFn = fetch, smtpConnect } = {}) {
  const DATA = env.ANIM_DATA || "data"; // 作品・許可リスト・招待コード(公開時はバケットへ同期する)
  mkdirSync(DATA, { recursive: true });
  const invites = createInvites(DATA), allowlist = createAllowlist(DATA), auth = createAuth(env, { fetchFn, invites, allowlist });
  const mailer = createMailer(env, { connect: smtpConnect }), works = createWorks(DATA);

  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => { // 別サイトからの書き込みを拒否
    res.set("X-Content-Type-Options", "nosniff");
    const o = req.headers.origin;
    if (o && !["GET", "HEAD"].includes(req.method)) { let h = ""; try { h = new URL(o).host; } catch {} if (h !== req.headers.host) return res.status(403).json({ error: "origin が違います" }); }
    next();
  });

  // ---- ログイン前でも開けるもの ----
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/auth/config", (_req, res) => res.json({ enabled: auth.enabled, clientId: auth.clientId, invite: auth.enabled && invites.anyActive() }));
  app.post("/api/auth/google", express.json({ limit: "20kb" }), async (req, res) => {
    if (!auth.enabled) return res.status(404).json({ error: "ログインは使っていません" });
    try { res.set("Set-Cookie", await auth.login(req.body?.credential)).json({ ok: true }); } catch (e) { res.status(401).json({ error: e.message }); }
  });
  // 招待コードでのログイン。総当たりを防ぐため、同じ接続元の失敗は10分で30回まで(教室は接続元が同じになるので余裕をもたせる)
  const misses = new Map();
  app.post("/api/auth/invite", express.json({ limit: "2kb" }), (req, res) => {
    if (!auth.enabled) return res.status(404).json({ error: "ログインは使っていません" });
    const ip = String(req.headers["x-forwarded-for"] ?? "").split(",").pop().trim() || req.socket.remoteAddress, now = Date.now();
    let m = misses.get(ip); if (!m || m.until < now) m = { n: 0, until: now + 10 * 60000 };
    if (m.n >= 30) return res.status(429).json({ error: "失敗が続いたため、しばらく待ってからやり直してください" });
    try { res.set("Set-Cookie", auth.loginInvite(req.body)).json({ ok: true }); }
    catch (e) { if (e.status === 401) { m.n++; misses.set(ip, m); if (misses.size > 5000) misses.clear(); } res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post("/api/auth/logout", (_req, res) => res.set("Set-Cookie", auth.logoutCookie()).json({ ok: true }));
  for (const f of ["login.html", "login.mjs", "style.css"]) app.get(`/${f}`, (_req, res) => res.sendFile(join(ROOT, "public", f)));

  // ---- ここから先はログインが必要(画面・API すべて) ----
  app.use((req, res, next) => {
    req.user = auth.userOf(req); if (req.user) return next();
    if (req.method === "GET" && (req.path === "/" || req.path.endsWith(".html"))) return res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl)}`);
    res.status(401).json({ error: "ログインしてください" });
  });
  // 利用者の名前と管理者かどうかを控える(管理者の作品一覧に名前を出すため)
  app.use((req, _res, next) => {
    const { uid, name, admin } = req.user; if (!uid) return next();
    const dir = join(DATA, "users", uid), file = join(dir, "profile.json"), text = JSON.stringify({ name, admin });
    let old; try { old = readFileSync(file, "utf8"); } catch {}
    if (old !== text) { mkdirSync(dir, { recursive: true }); writeFileSync(`${file}.tmp`, text); renameSync(`${file}.tmp`, file); }
    next();
  });
  const adminOnly = (req, _res, next) => next(req.user.admin ? undefined : bad("管理者だけが使えます", 403));
  app.get("/admin.html", (req, res, next) => (req.user.admin ? next() : res.redirect("/")));
  app.get("/", (_req, res) => res.sendFile(join(ROOT, "public", "home.html")));
  app.use(express.static(join(ROOT, "public"), { index: false }));

  app.get("/api/me", (req, res) => res.json({ auth: auth.enabled, name: req.user.name, admin: req.user.admin, guest: req.user.guest }));

  // ---- 作品 ----
  // 見られる: 自分の作品・管理者は全員の作品・「全員に公開」の作品。直せる・消せる: 自分の作品と管理者
  const nameOf = (uid) => { try { return JSON.parse(readFileSync(join(DATA, "users", uid, "profile.json"), "utf8")).name || `利用者 ${uid.slice(2, 8)}`; } catch { return `利用者 ${uid.slice(2, 8)}`; } };
  /** ?owner= の指す作品。自分のものなら other: false */
  function target(req) {
    const owner = req.query.owner === undefined || req.query.owner === "" ? req.user.uid : String(req.query.owner);
    if (owner === req.user.uid) return { uid: owner, other: false };
    if (!req.user.uid || !isUserId(owner)) throw bad("not found", 404);
    return { uid: owner, other: true };
  }
  const readable = (req) => {
    const t = target(req), meta = works.metaOf(t.uid, req.params.id);
    if (!meta || (t.other && !req.user.admin && !meta.published)) throw bad("not found", 404);
    return { ...t, meta };
  };
  const writable = (req) => { const t = target(req); if (t.other && !req.user.admin) throw bad("ほかの人の作品は変えられません。「複製」して自分の作品にしてください", 403); return t; };
  const row = (m, uid, me) => ({ ...m, owner: uid ?? null, mine: uid === me.uid, ownerName: uid && uid !== me.uid ? nameOf(uid) : null, writable: uid === me.uid || me.admin });

  app.get("/api/works", (req, res) => {
    const me = req.user, mine = works.list(me.uid).map((m) => row(m, me.uid, me));
    const others = me.uid ? works.all().filter((m) => m.owner !== me.uid && (me.admin || m.published)).map(({ owner, ...m }) => row(m, owner, me)) : [];
    res.json({ mine, others });
  });
  app.get("/api/works/:id", (req, res) => { const t = readable(req); res.type("json").send(readFileSync(works.fileOf(t.uid, req.params.id, "project.json"))); });
  for (const [file, type] of [["video.webm", "video/webm"], ["thumb.png", "png"]]) {
    app.get(`/api/works/:id/${file.split(".")[0]}`, (req, res) => {
      const t = readable(req), path = works.fileOf(t.uid, req.params.id, file);
      if (!existsSync(path)) throw bad("not found", 404);
      res.set("Cache-Control", "private, no-cache").vary("Cookie").type(type).sendFile(resolve(path));
    });
  }
  /** 作品の保存。:id が "new" なら新しく作る。?base= に編集のもとにした版 */
  app.put("/api/works/:id", express.json({ limit: PROJECT_MAX }), (req, res) => {
    const t = writable(req), id = req.params.id === "new" ? works.newId() : req.params.id;
    const base = req.query.base === undefined ? undefined : Number(req.query.base);
    if (req.params.id !== "new" && base === undefined) throw bad("版(base)がありません");
    res.json(row(works.save(t.uid, id, req.body, { base, create: req.params.id === "new" && !t.other }), t.uid, req.user));
  });
  app.put("/api/works/:id/video", express.raw({ type: "*/*", limit: VIDEO_MAX }), (req, res) => {
    const t = writable(req); res.json(row(works.saveVideo(t.uid, req.params.id, req.body), t.uid, req.user));
  });
  app.patch("/api/works/:id", adminOnly, express.json({ limit: "2kb" }), (req, res) => { // 全員に公開(管理者)
    const t = target(req); if (typeof req.body?.published !== "boolean") throw bad("invalid request");
    res.json(row(works.setPublished(t.uid, req.params.id, req.body.published), t.uid, req.user));
  });
  app.delete("/api/works/:id", (req, res) => { const t = writable(req); works.remove(t.uid, req.params.id); res.json({ ok: true }); });

  // ---- Google ログインの許可リストと招待メール(管理者) ----
  app.use("/api/admin", express.json({ limit: "100kb" }));
  const appUrl = (req) => `${(env.APP_URL || `${env.NODE_ENV === "production" ? "https" : req.protocol}://${req.get("host")}`).replace(/\/+$/, "")}/login.html`;
  const allowState = (req) => ({
    auth: auth.enabled, url: appUrl(req), mail: { configured: mailer.configured, from: mailer.from }, users: allowlist.list(),
    fixed: { admins: auth.fixed.admins, emails: auth.fixed.emails, domains: auth.fixed.domains },
  });
  /** 1件ずつ送る。ログインやサーバーの失敗は他の宛先でも同じなので、残りは送らない */
  async function sendInvites(req, emails) {
    const results = []; let stopped = null;
    for (const email of emails) {
      if (stopped) { results.push({ email, sent: false, error: stopped }); continue; }
      try {
        await mailer.send({ to: email, subject: "マナビアニメへの招待", text: inviteText(appUrl(req), email) });
        allowlist.invited(email); results.push({ email, sent: true });
      } catch (e) { if (e.fatal) stopped = e.message; results.push({ email, sent: false, error: e.message }); }
    }
    return results;
  }
  const needMail = () => { if (!auth.enabled) throw bad("手元(ログインなし)では招待メールを送れません"); if (!mailer.configured) throw bad("メール送信が設定されていません(SMTP_USER / SMTP_PASSWORD)"); };
  app.get("/api/admin/allowlist", adminOnly, (req, res) => res.json(allowState(req)));
  app.post("/api/admin/allowlist", adminOnly, async (req, res, next) => {
    try {
      const emails = parseEmails(req.body?.emails), send = req.body?.send === true;
      if (send) needMail();
      const added = allowlist.add(emails.filter((e) => !auth.fixed.has(e))); // 環境変数で許可済みの分は、一覧に重ねて持たない
      const results = send ? await sendInvites(req, emails) : [];
      res.json({ added, results, ...allowState(req) });
    } catch (e) { next(e); }
  });
  app.post("/api/admin/allowlist/invite", adminOnly, async (req, res, next) => {
    try {
      const email = normalizeEmail(req.body?.email); needMail();
      if (!isEmail(email) || !auth.allowed(email)) throw bad("許可リストにないアドレスには送れません", 404);
      res.json({ results: await sendInvites(req, [email]), ...allowState(req) });
    } catch (e) { next(e); }
  });
  app.patch("/api/admin/allowlist", adminOnly, (req, res) => { allowlist.update(normalizeEmail(req.body?.email), req.body); res.json(allowState(req)); });
  app.delete("/api/admin/allowlist", adminOnly, (req, res) => { // アドレスが URL(とアクセス記録)に残らないよう、本文で受ける
    const email = normalizeEmail(req.body?.email); allowlist.remove(email);
    res.json({ stillAllowed: auth.fixed.has(email), ...allowState(req) });
  });
  app.get("/api/admin/invites", adminOnly, (_req, res) => res.json({ auth: auth.enabled, invites: invites.list() }));
  app.post("/api/admin/invites", adminOnly, (req, res) => { const made = invites.create(req.body ?? {}); res.json({ ...made, invites: invites.list() }); });
  app.delete("/api/admin/invites", adminOnly, (req, res) => { invites.remove(req.query.code); res.json({ invites: invites.list() }); });
  /** 管理画面の作品一覧(容量つき) */
  app.get("/api/admin/works", adminOnly, (req, res) => {
    const me = req.user, list = me.uid ? works.all().map(({ owner, ...m }) => ({ ...row(m, owner, me), size: works.sizeOf(owner, m.id) })) : works.list(null).map((m) => ({ ...row(m, null, me), size: works.sizeOf(null, m.id) }));
    res.json(list);
  });

  app.use((err, _req, res, _next) => res.status(err.status || (err.type === "entity.too.large" ? 413 : 500)).json({ error: err.type === "entity.too.large" ? "大きすぎて保存できません。ページか背景の画像を減らしてください" : err.message }));
  return app;
}

// Express 4 は async の例外を拾わないので、unhandledで落ちないようにする
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.on("unhandledRejection", (e) => console.error(e));
  if (process.env.NODE_ENV === "production" && !process.env.MIRROR_GCS_BUCKET) throw new Error("本番では MIRROR_GCS_BUCKET(作品の保存先バケット)が必要です。無いと再起動で作品が消えます");
  const PORT = process.env.PORT || 8300, app = createApp();
  const mirror = startMirror(); // MIRROR_GCS_BUCKET があるときだけ、作品をバケットへ同期
  const server = app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
  process.on("SIGTERM", async () => { server.close(); await mirror?.flush(); process.exit(0); });
}
