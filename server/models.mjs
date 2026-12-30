// 3D モデル(VRM)。管理のしかたはマナビ漫画の素材と同じ:
//   - 読み込んだ本人だけの非公開で保存し、本人か管理者が「共有」にすると全員が使える
//   - 1ファイル 50MB まで(管理者は 1回に送れる 200MB まで)。保存できるのは、許可リストに個別に載せた人と管理者だけ(auth.mjs の canSaveModel)
// 置き場所は ANIM_ASSETS/avatars/(公開時はバケットをマウントする。手元では ANIM_DATA/avatars/)
// マナビ漫画の素材のバケットをそのままマウントすると、モデルを漫画と共用できる(置き場所と記録の形が同じ。VRM だけを扱う)
//   <id>.vrm   本体
//   <id>.json  表示名・持ち主・登録日時・共有するか・中身のハッシュ
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MODEL_MAX = 50 * 1024 * 1024;
export const isModelId = (id) => typeof id === "string" && /^u-[a-z0-9]{6,20}$/.test(id);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const put = (file, data) => { writeFileSync(`${file}.tmp`, data); renameSync(`${file}.tmp`, file); };

/** VRM(glTF バイナリに VRM の情報が入ったもの)か */
export function isVrm(b) {
  if (!Buffer.isBuffer(b) || b.length < 20 || b.toString("latin1", 0, 4) !== "glTF" || b.toString("latin1", 16, 20) !== "JSON") return false;
  try { const x = JSON.parse(b.toString("utf8", 20, 20 + b.readUInt32LE(12))).extensions; return Boolean(x?.VRM || x?.VRMC_vrm); } catch { return false; }
}

export function createModels(assetsDir) {
  const dir = join(assetsDir, "avatars");
  mkdirSync(dir, { recursive: true });
  const fileOf = (id) => join(dir, `${id}.vrm`);
  const metaOf = (id) => {
    if (!isModelId(id) || !existsSync(fileOf(id))) return null;
    let m = {}; try { m = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")); } catch {}
    return { ...m, label: m.label || id };
  };
  const save = (id, meta) => put(join(dir, `${id}.json`), JSON.stringify(meta));
  const visible = (u, m) => m.shared !== false || u.admin || m.owner === u.uid;
  const manages = (u, m) => u.admin || (typeof m.shared === "boolean" && m.owner === u.uid); // 共有の切り替えと削除ができる
  const row = (u, id, m) => ({ id, label: m.label, url: `/avatar-files/${id}.vrm`, shared: m.shared !== false, mine: Boolean(u.uid) && m.owner === u.uid, manage: manages(u, m), canShare: Boolean(u.uid) && manages(u, m) });
  const all = () => readdirSync(dir).filter((f) => f.endsWith(".vrm")).map((f) => f.slice(0, -4)).flatMap((id) => { const m = metaOf(id); return m ? [{ id, ...m }] : []; });
  /** 見られるモデル。見られないものは、あることも知らせない */
  const readable = (u, id) => { const m = metaOf(id); if (!m || !visible(u, m)) throw fail("not found", 404); return m; };
  const managed = (u, id, what) => { const m = readable(u, id); if (!manages(u, m)) throw fail(`${what}のは、読み込んだ本人か管理者だけです`, 403); return m; };

  /** このモデルを使っている、マナビ漫画でデプロイ中のアプリの題名(共用しているときだけある) */
  const appsDir = join(assetsDir, "apps");
  const deployed = () => (existsSync(appsDir) ? readdirSync(appsDir) : []).flatMap((id) => { try { const a = JSON.parse(readFileSync(join(appsDir, id, "app.json"), "utf8")); return [{ title: String(a.title), assets: a.assets ?? [] }]; } catch { return []; } });
  const sha = (b) => createHash("sha256").update(b).digest("hex");

  return {
    list: (u) => all().filter((m) => visible(u, m)).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).map(({ id, ...m }) => row(u, id, m)),
    /** 本体のファイル */
    path: (u, id) => { readable(u, id); return fileOf(id); },
    /** 保存。同じ人が同じファイルを読み込んだときは、前に保存したものを使う */
    add(u, name, buf, now = Date.now()) {
      if (!isVrm(buf)) throw fail("VRM ファイルではありません");
      if (!u.admin && buf.length > MODEL_MAX) throw fail(`モデルは1ファイル ${MODEL_MAX / 1048576}MB までです`, 413);
      const hash = sha(buf);
      // 漫画で読み込んだものにはハッシュの記録がないので、大きさが同じときだけ中身から求める
      const same = all().find((m) => (m.owner ?? null) === (u.uid ?? null) && (m.hash ? m.hash === hash : statSync(fileOf(m.id)).size === buf.length && sha(readFileSync(fileOf(m.id))) === hash));
      if (same) return row(u, same.id, same);
      const id = `u-${randomBytes(6).toString("hex")}`, label = String(name ?? "").trim().slice(0, 40) || "VRM";
      const meta = { label, hash, createdAt: now, ...(u.uid ? { owner: u.uid, shared: false } : {}) };
      put(fileOf(id), buf); save(id, meta);
      return row(u, id, meta);
    },
    setShared(u, id, shared) { const next = { ...managed(u, id, "共有を変えられる"), shared }; save(id, next); return row(u, id, next); },
    remove(u, id) {
      managed(u, id, "削除できる");
      const using = deployed().filter((a) => a.assets.includes(id));
      if (using.length) throw fail(`マナビ漫画でデプロイ中のアプリ(${using.map((a) => `「${a.title}」`).join("")})で使っているため削除できません。漫画の管理画面で公開をやめると削除できます`, 409);
      rmSync(fileOf(id), { force: true }); rmSync(join(dir, `${id}.json`), { force: true });
    },
    /** 管理画面: 名前と共有の変更 */
    edit(id, { label, shared }) {
      const next = metaOf(id); if (!next) throw fail("not found", 404);
      if (label !== undefined) { next.label = String(label).trim().slice(0, 40); if (!next.label) throw fail("名前を入れてください"); }
      if (shared !== undefined) { if (typeof shared !== "boolean") throw fail("invalid request"); next.shared = shared; }
      save(id, next);
    },
    /** 管理画面: 全員のモデル(容量つき・新しい順) */
    admin: () => { const apps = deployed(); return all().map((m) => { const st = statSync(fileOf(m.id)); return { id: m.id, label: m.label, owner: m.owner ?? null, shared: m.shared !== false, url: `/avatar-files/${m.id}.vrm`, createdAt: m.createdAt ?? st.mtimeMs, size: st.size, apps: apps.filter((a) => a.assets.includes(m.id)).map((a) => a.title) }; }).sort((a, b) => b.createdAt - a.createdAt); },
  };
}
