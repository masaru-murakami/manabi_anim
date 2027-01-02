// ランチャーのクラス台帳と組み合わせたときのテスト: クラスで許可された人だけが保存でき、ほかの人はお試し扱い
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./server.mjs";
import { resetCertCache } from "./googleAuth.mjs";
import { createLauncherAccess } from "./launcherAccess.mjs";

const dir = mkdtempSync(join(tmpdir(), "anim-access-"));
const TOKEN = "a".repeat(40), LAUNCHER = "https://launcher.example";
const env = { NODE_ENV: "production", GOOGLE_CLIENT_ID: "client-1", LEARNING_TOKEN_SECRET: "s".repeat(40), LEARNING_ADMINS: "boss@example.com", LEARNING_ALLOWED_DOMAINS: "school.example",
  ANIM_DATA: join(dir, "data"), ANIM_ASSETS: join(dir, "assets"), ANIM_TMP: join(dir, "tmp"), LAUNCHER_ACCESS_URL: LAUNCHER, ACCESS_API_TOKEN: TOKEN };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
// 台帳の中身(テストの中で変える)。down: ランチャーに届かない
const ledger = { "cls@other.example": { anim: true }, "kid@school.example": { manga: true } };
let down = false, asked = 0;
const fetchFn = async (url, opt = {}) => {
  if (!String(url).startsWith(LAUNCHER)) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "cache-control": "max-age=300" } });
  asked++;
  if (down) throw new Error("connect ECONNREFUSED");
  if (opt.headers?.authorization !== `Bearer ${TOKEN}`) return new Response("{}", { status: 401 });
  const email = JSON.parse(opt.body).email, perms = ledger[email];
  return new Response(JSON.stringify({ known: Boolean(perms), admin: false, perms: { anim: false, manga: false, duel: false, manzai: false, ...perms }, classes: perms ? [{ id: "k-1", name: "A" }] : [] }));
};
const token = (email) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), now = Math.floor(Date.now() / 1000);
  const head = `${enc({ alg: "RS256", kid: "k1" })}.${enc({ iss: "https://accounts.google.com", aud: "client-1", sub: email, email, email_verified: true, name: email.split("@")[0], iat: now, exp: now + 600 })}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
};
const PNG1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const project = { title: "はしる犬", fps: 8, frames: 3, pingpong: false, skipEmpty: true, pages: [{ paint: PNG1, bg: null }], thumb: PNG1 };
const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let app, server, base;
before(async () => { resetCertCache(); app = createApp(env, { fetchFn }); server = app.listen(0); await new Promise((r) => server.once("listening", r)); base = `http://localhost:${server.address().port}`; });
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
async function login(email) {
  const r = await fetch(`${base}/api/auth/google`, json("POST", { credential: token(email) }));
  if (!r.ok) return { status: r.status };
  const cookie = r.headers.get("set-cookie").split(";")[0];
  return { status: r.status, call: (path, opts = {}) => fetch(base + path, { ...opts, redirect: "manual", headers: { cookie, ...(opts.headers ?? {}) } }) };
}
const me = async (u) => (await u.call("/api/me")).json();

test("クラスに入っている人は、許可リストに無くてもログインでき、アニメがオンなら保存できる", async () => {
  const u = await login("cls@other.example");
  assert.equal(u.status, 200);
  assert.equal((await me(u)).canSave, true);
  assert.equal((await u.call("/api/works/new", json("PUT", project))).status, 200);
});

test("許可リストの人でも、クラスでアニメがオンでなければお試し扱い(保存できない)", async () => {
  const u = await login("kid@school.example");
  assert.equal(u.status, 200);
  assert.equal((await me(u)).canSave, false);
  const r = await u.call("/api/works/new", json("PUT", project));
  assert.equal(r.status, 403); assert.match((await r.json()).error, /お試し/);
  assert.equal((await u.call("/api/avatars?name=x", { method: "POST", body: "x" })).status, 403);
  assert.equal((await u.call("/api/works")).status, 200); // 見ることはできる
});

test("3D モデルの保存には、クラスの許可と許可リストの両方が必要", async () => {
  const gltf = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, extensionsUsed: ["VRM"], extensions: { VRM: {} } }).padEnd(200)), head = Buffer.alloc(20);
  head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + gltf.length, 8); head.writeUInt32LE(gltf.length, 12); head.write("JSON", 16);
  const save = (u) => u.call("/api/avatars?name=x", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: Buffer.concat([head, gltf]) });
  const boss = await login("boss@example.com"), cls = await login("cls@other.example"), kid = await login("kid@school.example");
  assert.deepEqual([(await me(cls)).canSave, (await me(cls)).canSaveModel], [true, false]); // クラスだけ: 作品は保存できるが、モデルは保存できない
  const r = await save(cls); assert.equal(r.status, 403); assert.match((await r.json()).error, /許可リスト/);
  assert.equal((await boss.call("/api/admin/allowlist", json("POST", { emails: "cls@other.example kid@school.example" }))).status, 200);
  assert.equal((await me(kid)).canSaveModel, false); assert.equal((await save(kid)).status, 403); // 許可リストだけ
  assert.equal((await me(cls)).canSaveModel, true); assert.equal((await save(cls)).status, 200); // 両方
  for (const e of ["cls@other.example", "kid@school.example"]) assert.equal((await boss.call("/api/admin/allowlist", json("DELETE", { email: e }))).status, 200);
});

test("管理者は台帳に無くても保存できる。どのクラスにも許可リストにも無い人はログインできない", async () => {
  const boss = await login("boss@example.com");
  assert.equal((await me(boss)).canSave, true);
  assert.equal((await login("stranger@other.example")).status, 401);
});

test("クラスから外れた人は、覚えている答えが切れると締め出される。ランチャーに届かないときは保存させない", async () => {
  const u = await login("cls@other.example"), kid = await login("kid@school.example");
  delete ledger["cls@other.example"]; app.locals.access.forget();
  assert.equal((await u.call("/api/me")).status, 401);
  ledger["cls@other.example"] = { anim: true };
  down = true; app.locals.access.forget();
  const r = await kid.call("/api/works/new", json("PUT", project));
  assert.equal(r.status, 403); assert.match((await r.json()).error, /確かめられません/);
  down = false;
});

test("答えは1分覚えておき、同時の問い合わせは1回にまとめる。台帳の設定が無ければ使わない", async () => {
  let t = 0, n = 0;
  const a = createLauncherAccess({ LAUNCHER_ACCESS_URL: LAUNCHER + "/", ACCESS_API_TOKEN: TOKEN }, { fetchFn: async (...x) => { n++; return fetchFn(...x); }, now: () => t });
  await Promise.all([a.can("cls@other.example", "anim"), a.can("CLS@other.example", "anim")]);
  assert.equal(n, 1);
  t = 59_000; assert.equal(await a.can("cls@other.example", "anim"), true); assert.equal(n, 1);
  t = 61_000; assert.equal(await a.can("cls@other.example", "manzai"), false); assert.equal(n, 2);
  const off = createLauncherAccess({}, { fetchFn });
  assert.equal(off.enabled, false); assert.equal(await off.can("x@y.z", "anim"), null);
});
