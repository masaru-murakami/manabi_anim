// ログインと作品の保存・公開のテスト(Google のトークンは、同じ形の模擬トークンを手元の鍵で作る)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./server.mjs";
import { resetCertCache } from "./googleAuth.mjs";
import { isVrm } from "./models.mjs";
import { cleanProject } from "./works.mjs";

const dir = mkdtempSync(join(tmpdir(), "anim-test-"));
const env = { NODE_ENV: "production", GOOGLE_CLIENT_ID: "client-1", LEARNING_TOKEN_SECRET: "s".repeat(40), LEARNING_ADMINS: "boss@example.com", LEARNING_ALLOWED_DOMAINS: "school.example", ANIM_DATA: join(dir, "data"), ANIM_ASSETS: join(dir, "assets"), ANIM_TMP: join(dir, "tmp") };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
const fetchFn = async () => new Response(JSON.stringify({ keys: [jwk] }), { headers: { "cache-control": "max-age=300" } });
const token = (email) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), now = Math.floor(Date.now() / 1000);
  const head = `${enc({ alg: "RS256", kid: "k1" })}.${enc({ iss: "https://accounts.google.com", aud: "client-1", sub: email, email, email_verified: true, name: email.split("@")[0], iat: now, exp: now + 600 })}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
};
const PNG1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const project = (title = "はしる犬") => ({ title, fps: 8, frames: 3, pingpong: false, skipEmpty: true, pages: [{ paint: PNG1, bg: null }], thumb: PNG1 });

let server, base;
before(async () => { resetCertCache(); server = createApp(env, { fetchFn }).listen(0); await new Promise((r) => server.once("listening", r)); base = `http://localhost:${server.address().port}`; });
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

async function login(email) {
  const r = await fetch(`${base}/api/auth/google`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: token(email) }) });
  if (!r.ok) return { status: r.status };
  const cookie = r.headers.get("set-cookie").split(";")[0];
  return { status: r.status, call: (path, opts = {}) => fetch(base + path, { ...opts, redirect: "manual", headers: { cookie, ...(opts.headers ?? {}) } }) };
}
const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("ログインしないと、画面も API も使えない", async () => {
  const page = await fetch(`${base}/paint.html`, { redirect: "manual" });
  assert.equal(page.status, 302); assert.match(page.headers.get("location"), /^\/login\.html\?next=/);
  assert.equal((await fetch(`${base}/api/works`)).status, 401);
  assert.equal((await fetch(`${base}/login.html`)).status, 200);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test("許可されていない Google アカウントは入れない", async () => {
  assert.equal((await login("someone@other.example")).status, 401);
});

test("作品の保存・一覧・続きの保存・動画・公開・削除", async () => {
  const kid = await login("kid@school.example"), other = await login("other@school.example"), boss = await login("boss@example.com");
  assert.equal((await kid.call("/")).status, 200);
  // 保存(新規)
  let r = await kid.call("/api/works/new", json("PUT", project()));
  assert.equal(r.status, 200); const w = await r.json();
  assert.match(w.id, /^w-/); assert.equal(w.title, "はしる犬"); assert.equal(w.mine, true); assert.equal(w.published, false);
  // 版が違えば断る(別の画面での上書きを防ぐ)
  assert.equal((await kid.call(`/api/works/${w.id}?base=1`, json("PUT", project()))).status, 409);
  assert.equal((await kid.call(`/api/works/${w.id}`, json("PUT", project()))).status, 400);
  r = await kid.call(`/api/works/${w.id}?base=${w.updatedAt}`, json("PUT", project("はしる犬2")));
  assert.equal(r.status, 200); const w2 = await r.json(); assert.ok(w2.updatedAt > w.updatedAt); assert.equal(w2.id, w.id);
  // 動画
  assert.equal((await kid.call(`/api/works/${w.id}/video`, { method: "PUT", headers: { "content-type": "video/webm" }, body: Buffer.from("not a video") })).status, 400);
  assert.equal((await kid.call(`/api/works/${w.id}/video`, { method: "PUT", headers: { "content-type": "video/webm" }, body: WEBM })).status, 200);
  assert.deepEqual(Buffer.from(await (await kid.call(`/api/works/${w.id}/video`)).arrayBuffer()), WEBM);
  assert.equal((await kid.call(`/api/works/${w.id}/thumb`)).status, 200);
  const mine = await (await kid.call("/api/works")).json();
  assert.equal(mine.mine.length, 1); assert.equal(mine.mine[0].video, true); assert.equal(mine.mine[0].title, "はしる犬2");
  // ほかの人には見えない・変えられない
  const owner = mine.mine[0].owner;
  assert.deepEqual((await (await other.call("/api/works")).json()).others, []);
  assert.equal((await other.call(`/api/works/${w.id}?owner=${owner}`)).status, 404);
  assert.equal((await other.call(`/api/works/${w.id}?owner=${owner}&base=${w2.updatedAt}`, json("PUT", project("のっとり")))).status, 403);
  assert.equal((await other.call(`/api/works/${w.id}?owner=${owner}`, { method: "DELETE" })).status, 403);
  // 公開は管理者だけ
  assert.equal((await kid.call(`/api/works/${w.id}`, json("PATCH", { published: true }))).status, 403);
  const all = await (await boss.call("/api/works")).json();
  assert.equal(all.others.length, 1); assert.equal(all.others[0].ownerName, "kid"); assert.equal(all.others[0].writable, true);
  assert.equal((await boss.call(`/api/works/${w.id}?owner=${owner}`, json("PATCH", { published: true }))).status, 200);
  // 公開されると、ほかの人も見られる(変えることはできない)
  const seen = await (await other.call("/api/works")).json();
  assert.equal(seen.others.length, 1); assert.equal(seen.others[0].writable, false);
  assert.equal((await other.call(`/api/works/${w.id}?owner=${owner}`)).status, 200);
  assert.equal((await other.call(`/api/works/${w.id}/video?owner=${owner}`)).status, 200);
  // 管理画面
  assert.equal((await kid.call("/admin.html")).status, 302);
  assert.equal((await kid.call("/api/admin/works")).status, 403);
  const list = await (await boss.call("/api/admin/works")).json();
  assert.equal(list.length, 1); assert.ok(list[0].size > 0);
  // 削除
  assert.equal((await kid.call(`/api/works/${w.id}`, { method: "DELETE" })).status, 200);
  assert.deepEqual((await (await kid.call("/api/works")).json()).mine, []);
});

test("招待コードで入った人も、自分の作品を保存できる", async () => {
  const boss = await login("boss@example.com");
  const { code } = await (await boss.call("/api/admin/invites", json("POST", { until: "2999-12-31" }))).json();
  const r = await fetch(`${base}/api/auth/invite`, json("POST", { code, name: "たろう" }));
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const saved = await fetch(`${base}/api/works/new`, { ...json("PUT", project("ゲスト")), headers: { cookie, "content-type": "application/json" } });
  assert.equal(saved.status, 200);
});

test("作品の形を確かめる", () => {
  assert.throws(() => cleanProject({ ...project(), fps: 0 }), /FPS/);
  assert.throws(() => cleanProject({ ...project(), pages: [] }), /ページ/);
  assert.throws(() => cleanProject({ ...project(), pages: Array(6).fill({}) }), /ページ/);
  assert.throws(() => cleanProject({ ...project(), pages: [{ paint: "javascript:alert(1)" }] }), /絵/);
  assert.equal(cleanProject({ ...project(), title: "  " }).title, "無題");
});

test("3D ポーズを、作品と一緒に保存する", () => {
  const pose = [{ b: { head: [0, 0, 0, 1], "bad key": [0, 0, 0, 1], neck: [0, 1] }, hip: [0, 0, 0], yaw: 10, exp: { happy: 0.5, x: "a" } }, "tween", null, null, null, null, null, null];
  const p = cleanProject({ ...project(), pages: [{ vrm: PNG1, pose }, { paint: PNG1 }], stage: { model: "M", look: { fov: 20, x: 1 }, cam: { pos: [0, 1, 5], target: [0, 1, 0] } } });
  assert.deepEqual(p.pages[0].pose.slice(0, 3), [{ b: { head: [0, 0, 0, 1] }, hip: [0, 0, 0], yaw: 10, exp: { happy: 0.5 } }, "tween", null]);
  assert.deepEqual(p.stage, { model: "M", loop: true, sway: true, look: { fov: 20 }, cam: { pos: [0, 1, 5], target: [0, 1, 0] } });
  assert.deepEqual(p.pages[1], { paint: PNG1, bg: null }); // 3D のないページと、これまでの作品は形が変わらない
  assert.equal("stage" in cleanProject(project()), false);
  assert.throws(() => cleanProject({ ...project(), pages: [{ vrm: PNG1, pose: [null] }] }), /3D/);
  assert.throws(() => cleanProject({ ...project(), pages: [{ vrm: PNG1, pose: ["x", ...pose.slice(1)] }] }), /3D/);
});

/** 最小の VRM(中身の情報だけ)。pad で大きさを変える */
const vrm = (name = "a", pad = 0) => {
  const j = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, extensions: { VRMC_vrm: { meta: { name } } } })), head = Buffer.alloc(20);
  head.write("glTF", 0, "latin1"); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + j.length + pad, 8); head.writeUInt32LE(j.length, 12); head.write("JSON", 16, "latin1");
  return Buffer.concat([head, j, Buffer.alloc(pad)]);
};
/** 許可リストに載せる(3D モデルを保存できるようにする) */
const allow = async (...emails) => { const boss = await login("boss@example.com"); return (await boss.call("/api/admin/allowlist", json("POST", { emails: emails.join(",") }))).json(); };
const upload = (body) => ({ method: "POST", headers: { "content-type": "application/octet-stream" }, body });

test("3D モデル: 本人だけの非公開で保存し、共有・管理・削除ができる", async () => {
  await allow("kid@school.example", "other@school.example");
  const kid = await login("kid@school.example"), other = await login("other@school.example"), boss = await login("boss@example.com");
  const list = async (who) => (await (await who.call("/api/avatars")).json()).map((m) => m.id);
  assert.equal((await fetch(`${base}/api/avatars`)).status, 401);
  assert.equal((await kid.call("/api/avatars?name=x", upload(Buffer.from("not a model, just text")))).status, 400);
  let r = await kid.call(`/api/avatars?name=${encodeURIComponent("先生")}`, upload(vrm()));
  assert.equal(r.status, 200); const m = await r.json();
  assert.deepEqual([m.label, m.shared, m.mine, m.manage, m.canShare], ["先生", false, true, true, true]);
  assert.deepEqual(Buffer.from(await (await kid.call(m.url)).arrayBuffer()), vrm());
  // 同じ人が同じファイルを読み込んでも増えない。別の人のものとは分ける
  assert.equal((await (await kid.call("/api/avatars?name=again", upload(vrm()))).json()).id, m.id);
  const o = await (await other.call("/api/avatars?name=o", upload(vrm()))).json(); assert.notEqual(o.id, m.id);
  // 非公開: ほかの人には見えない・変えられない。管理者には見える
  assert.deepEqual(await list(other), [o.id]); assert.ok((await list(boss)).includes(m.id));
  assert.equal((await fetch(base + m.url, { redirect: "manual" })).ok, false);
  assert.equal((await other.call(m.url)).status, 404);
  assert.equal((await other.call(`/api/avatars/${m.id}`, json("PATCH", { shared: true }))).status, 404);
  assert.equal((await other.call(`/api/avatars/${m.id}`, { method: "DELETE" })).status, 404);
  // 共有: 使えるが、変えることと消すことはできない
  assert.equal((await kid.call(`/api/avatars/${m.id}`, json("PATCH", { shared: true }))).status, 200);
  assert.ok((await list(other)).includes(m.id)); assert.equal((await other.call(m.url)).status, 200);
  assert.equal((await other.call(`/api/avatars/${m.id}`, json("PATCH", { shared: false }))).status, 403);
  assert.equal((await other.call(`/api/avatars/${m.id}`, { method: "DELETE" })).status, 403);
  // 表示名などの記録や、ほかの場所のファイルは配らない
  for (const p of [`/avatar-files/${m.id}.json`, `/avatar-files/${m.id}`, "/avatar-files/..%2F..%2Fdata%2Finvites.json"]) assert.equal((await boss.call(p)).status, 404);
  // 管理画面: 使っている作品が分かり、名前と共有を変えられる
  const pose = [{ b: {}, hip: [0, 0, 0], yaw: 0, exp: {} }, ...Array(7).fill(null)];
  const w = await (await kid.call("/api/works/new", json("PUT", { ...project("3Dの作品"), pages: [{ vrm: PNG1, pose }], stage: { model: "先生", modelId: m.id } }))).json();
  assert.equal((await (await kid.call(`/api/works/${w.id}`)).json()).stage.modelId, m.id);
  assert.equal((await kid.call("/api/admin/assets")).status, 403);
  assert.equal((await kid.call(`/api/admin/assets/${m.id}`, json("PATCH", { label: "x" }))).status, 403);
  let row = (await (await boss.call("/api/admin/assets")).json()).find((a) => a.id === m.id);
  assert.deepEqual([row.label, row.ownerName, row.shared, row.size, row.used], ["先生", "kid", true, vrm().length, [{ title: "3Dの作品", ownerName: "kid" }]]);
  assert.equal((await boss.call(`/api/admin/assets/${m.id}`, json("PATCH", { label: " " }))).status, 400);
  assert.equal((await boss.call(`/api/admin/assets/${m.id}`, json("PATCH", { label: "校長", shared: false }))).status, 200);
  row = (await (await boss.call("/api/admin/assets")).json()).find((a) => a.id === m.id); assert.deepEqual([row.label, row.shared, row.ownerName], ["校長", false, "kid"]);
  assert.equal((await other.call(m.url)).status, 404);
  // 削除: 作品は残る
  assert.equal((await kid.call(`/api/avatars/${m.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await kid.call(m.url)).status, 404); assert.equal((await kid.call(`/api/works/${w.id}`)).status, 200);
});

test("3D モデル: 招待コードの人は保存できず、共有されたものだけ使える", async () => {
  const boss = await login("boss@example.com");
  const m = await (await boss.call("/api/avatars?name=shared", upload(vrm("b")))).json();
  await boss.call(`/api/avatars/${m.id}`, json("PATCH", { shared: true }));
  const { code } = await (await boss.call("/api/admin/invites", json("POST", { until: "2999-12-31" }))).json();
  const cookie = (await fetch(`${base}/api/auth/invite`, json("POST", { code, name: "はなこ" }))).headers.get("set-cookie").split(";")[0];
  const call = (path, o = {}) => fetch(base + path, { ...o, headers: { cookie, ...(o.headers ?? {}) } });
  assert.equal((await call("/api/avatars?name=x", upload(vrm()))).status, 403);
  assert.equal((await call("/api/chunks/aaaaaaaa11/0", { ...upload(vrm()), method: "PUT" })).status, 403);
  assert.deepEqual((await (await call("/api/avatars")).json()).map((x) => [x.id, x.manage]), [[m.id, false]]);
  assert.equal((await call(m.url)).status, 200);
});

test("3D モデル: 分割して送れる。大きさの上限は、管理者にはかけない", async () => {
  const kid = await login("kid@school.example"), other = await login("other@school.example"), boss = await login("boss@example.com");
  await allow("kid@school.example", "other@school.example");
  const sendParts = async (who, id, buf) => {
    const n = Math.ceil(buf.length / (24 * 1024 * 1024));
    for (let i = 0; i < n; i++) await who.call(`/api/chunks/${id}/${i}`, { ...upload(buf.subarray(i * 24 * 1024 * 1024, (i + 1) * 24 * 1024 * 1024)), method: "PUT" });
    return n;
  };
  const big = vrm("big", 30 * 1024 * 1024), n = await sendParts(kid, "cccccccc33", big); assert.equal(n, 2);
  assert.equal((await other.call(`/api/avatars?name=x&upload=cccccccc33&parts=${n}`, { method: "POST" })).status, 400); // ほかの人の分割データは使えない
  const r = await kid.call(`/api/avatars?name=big&upload=cccccccc33&parts=${n}`, { method: "POST" }); assert.equal(r.status, 200);
  assert.ok(Buffer.from(await (await kid.call((await r.json()).url)).arrayBuffer()).equals(big)); // 30MB を超えるので、流して返す
  const edge = vrm("edge", 50 * 1024 * 1024 - 1024); // 上限ぎりぎり(3つに分かれる)
  assert.equal((await kid.call(`/api/avatars?name=edge&upload=ffffffff66&parts=${await sendParts(kid, "ffffffff66", edge)}`, { method: "POST" })).status, 200);
  const huge = vrm("huge", 51 * 1024 * 1024);
  assert.equal((await kid.call(`/api/avatars?name=huge&upload=dddddddd44&parts=${await sendParts(kid, "dddddddd44", huge)}`, { method: "POST" })).status, 413);
  assert.equal((await boss.call(`/api/avatars?name=huge&upload=eeeeeeee55&parts=${await sendParts(boss, "eeeeeeee55", huge)}`, { method: "POST" })).status, 200);
});

test("VRM かどうかを、中身で確かめる", () => {
  assert.equal(isVrm(vrm()), true);
  assert.equal(isVrm(Buffer.from("glTF")), false);
  const glb = vrm(); glb.write("XXXX_xxx", glb.indexOf("VRMC_vrm"), "latin1"); assert.equal(isVrm(glb), false); // VRM でない 3D データ
  const broken = vrm(); broken.writeUInt32LE(0xffffffff, 12); assert.equal(typeof isVrm(broken), "boolean");
});

test("3D モデル: 保存できるのは、許可リストに載せた人と管理者だけ", async () => {
  const pupil = await login("pupil@school.example"), boss = await login("boss@example.com"), file = vrm("pupil");
  const can = async (who) => (await (await who.call("/api/me")).json()).canSaveModel;
  // 学校のドメインで入っただけの人: ログインと作品の保存はできるが、モデルは保存できない
  assert.equal(await can(pupil), false); assert.equal(await can(boss), true);
  let r = await pupil.call("/api/avatars?name=x", upload(file)); assert.equal(r.status, 403); assert.match((await r.json()).error, /許可リスト/);
  assert.equal((await pupil.call("/api/chunks/aaaaaaaa77/0", { ...upload(file), method: "PUT" })).status, 403);
  assert.equal((await pupil.call("/api/works/new", json("PUT", project()))).status, 200);
  // 学校のアカウントも許可リストに載せられ、ログインし直さなくても保存できるようになる
  assert.deepEqual((await allow("pupil@school.example")).added, ["pupil@school.example"]);
  assert.equal(await can(pupil), true);
  r = await pupil.call("/api/avatars?name=x", upload(file)); assert.equal(r.status, 200); const m = await r.json();
  // 外すと保存できなくなる。ログインはでき、保存済みのモデルは使えて、自分で消せる
  assert.equal((await (await boss.call("/api/admin/allowlist", json("DELETE", { email: "pupil@school.example" }))).json()).stillAllowed, true);
  assert.equal(await can(pupil), false);
  assert.equal((await pupil.call("/api/avatars?name=y", upload(vrm("y")))).status, 403);
  assert.equal((await pupil.call(m.url)).status, 200);
  assert.equal((await pupil.call(`/api/avatars/${m.id}`, { method: "DELETE" })).status, 200);
  assert.deepEqual((await allow("boss@example.com")).added, []); // 管理者は、一覧に重ねて持たない
});

test("3D モデル: マナビ漫画と保存場所を共用できる", async () => {
  await allow("kid@school.example");
  const kid = await login("kid@school.example"), other = await login("other@school.example"), boss = await login("boss@example.com");
  // 漫画が保存した形: ハッシュの記録がない VRM・VRM 以外の素材・デプロイ中のアプリ
  const uid = (await (await boss.call("/api/works")).json()).others.find((w) => w.ownerName === "kid")?.owner ?? null, av = join(env.ANIM_ASSETS, "avatars"), app = join(env.ANIM_ASSETS, "apps", "a-0123456789abcdef");
  assert.ok(uid);
  writeFileSync(join(av, "u-manga001.vrm"), vrm("manga")); writeFileSync(join(av, "u-manga001.json"), JSON.stringify({ label: "漫画の先生", owner: uid, createdAt: 1, shared: false }));
  writeFileSync(join(av, "u-sprite01.png"), "x"); writeFileSync(join(av, "u-sprite01.json"), JSON.stringify({ label: "絵", sprite: "png" }));
  mkdirSync(app, { recursive: true }); writeFileSync(join(app, "app.json"), JSON.stringify({ title: "漫画アプリ", assets: ["u-manga001"] }));
  const find = async (who, id) => (await (await who.call("/api/avatars")).json()).find((m) => m.id === id);
  assert.deepEqual([(await find(kid, "u-manga001")).label, (await find(kid, "u-manga001")).mine], ["漫画の先生", true]);
  assert.equal(await find(other, "u-manga001"), undefined); assert.equal(await find(boss, "u-sprite01"), undefined);
  assert.equal((await (await kid.call("/api/avatars?name=x", upload(vrm("manga")))).json()).id, "u-manga001"); // 漫画で読み込んだものと同じなら増やさない
  // デプロイ中のアプリが使うモデルは、公開をやめるまで消せない
  const r = await kid.call("/api/avatars/u-manga001", { method: "DELETE" }); assert.equal(r.status, 409); assert.match((await r.json()).error, /漫画アプリ/);
  assert.equal((await other.call("/api/avatars/u-manga001", { method: "DELETE" })).status, 404); // 権限がない人には、使っているアプリを教えない
  assert.deepEqual((await (await boss.call("/api/admin/assets")).json()).find((a) => a.id === "u-manga001").apps, ["漫画アプリ"]);
  rmSync(app, { recursive: true }); assert.equal((await kid.call("/api/avatars/u-manga001", { method: "DELETE" })).status, 200);
});

test("3D モデル: 手元にある大きいモデルは送り直さない", async () => {
  const boss = await login("boss@example.com"), id = "u-bigfile1";
  writeFileSync(join(env.ANIM_ASSETS, "avatars", `${id}.vrm`), vrm("etag", 31 * 1024 * 1024));
  const r = await boss.call(`/avatar-files/${id}.vrm`), etag = r.headers.get("etag"); await r.arrayBuffer(); assert.ok(etag);
  const again = await boss.call(`/avatar-files/${id}.vrm`, { headers: { "if-none-match": etag, "cache-control": "max-age=0" } }); assert.equal(again.status, 304);
});
