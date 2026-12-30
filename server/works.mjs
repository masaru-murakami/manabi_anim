// 作品: お絵かきパラパラ(paint.html)の全ページ(絵と背景)と、書き出した WebM 動画とサムネイル。
// 置き場所は ANIM_DATA/users/<利用者ID>/works/<作品ID>/(手元のログインなしでは ANIM_DATA/works/<作品ID>/)
//   meta.json    題名・速さ・コマ数・更新日時・全員に公開か
//   project.json ページごとの絵・背景・3D(画像の data URL とポーズ)と再生の設定。続きから編集するときに読む
//   video.webm   書き出した動画(一覧とタイル再生で使う)
//   thumb.png    一覧に出す絵(1コマ目)
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isModelId } from "./models.mjs";

export const MAX_PAGES = 5;
export const PROJECT_MAX = 28 * 1024 * 1024; // Cloud Run の1リクエストの上限(32MB)より少し小さく
export const VIDEO_MAX = 28 * 1024 * 1024;
export const isWorkId = (id) => /^w-[0-9a-z]{8,24}$/.test(id);
export const isUserId = (uid) => /^[gi]-[0-9a-f]{24}$/.test(uid);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const put = (file, data) => { writeFileSync(`${file}.tmp`, data); renameSync(`${file}.tmp`, file); };
const readJson = (file, fallback = null) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
const IMAGE = /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/;
const PNG = (b) => b.length > 8 && b.toString("latin1", 1, 4) === "PNG";
const WEBM = (b) => b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3; // EBML

const nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
const entries = (o, max) => (o && typeof o === "object" ? Object.entries(o).slice(0, max) : []);
/** 3D ポーズ(1コマ分): null = なし / "tween" = 補間 / { b: 関節ごとの回転, hip, yaw, exp: 表情 } */
function cleanPose(p) {
  if (p == null || p === "tween") return p ?? null;
  if (typeof p !== "object" || !nums(p.hip, 3) || !Number.isFinite(p.yaw)) throw fail("3D ポーズの形が違います");
  return {
    b: Object.fromEntries(entries(p.b, 60).filter(([k, v]) => /^[A-Za-z]{1,40}$/.test(k) && nums(v, 4))), hip: p.hip, yaw: p.yaw,
    exp: Object.fromEntries(entries(p.exp, 200).filter(([k, v]) => k.length <= 100 && Number.isFinite(v))),
  };
}
/** 3D のカメラ・光など(全コマ共通) */
function cleanStage(s) {
  if (!s || typeof s !== "object") return null;
  return {
    model: String(s.model ?? "").slice(0, 100), ...(isModelId(s.modelId) ? { modelId: s.modelId } : {}), loop: s.loop !== false, sway: s.sway !== false,
    look: Object.fromEntries(["angle", "light", "amb", "fov"].filter((k) => Number.isFinite(s.look?.[k])).map((k) => [k, s.look[k]])),
    cam: nums(s.cam?.pos, 3) && nums(s.cam?.target, 3) ? { pos: s.cam.pos, target: s.cam.target } : null,
  };
}

/** 送られた作品を確かめて、保存する形にする。形が違えば例外 */
export function cleanProject(body) {
  if (!body || typeof body !== "object") throw fail("作品の形が違います");
  const title = String(body.title ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "無題";
  const fps = Number(body.fps);
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw fail("速さ(FPS)は 1〜60 です");
  if (!Array.isArray(body.pages) || !body.pages.length || body.pages.length > MAX_PAGES) throw fail(`ページは 1〜${MAX_PAGES} 枚です`);
  const pages = body.pages.map((p) => {
    for (const k of ["paint", "bg", "vrm"]) if (p?.[k] != null && !(typeof p[k] === "string" && IMAGE.test(p[k]))) throw fail("ページの絵の形が違います");
    const page = { paint: p?.paint ?? null, bg: p?.bg ?? null };
    if (p?.vrm && p.pose) { // 3D ポーズ: 描いた姿(画像)と、続きから直すためのポーズ
      if (!Array.isArray(p.pose) || p.pose.length !== 8) throw fail("3D ポーズの形が違います");
      Object.assign(page, { vrm: p.vrm, pose: p.pose.map(cleanPose) });
    }
    return page;
  });
  const frames = Number(body.frames);
  if (!Number.isInteger(frames) || frames < 0 || frames > MAX_PAGES * 8) throw fail("コマ数の形が違います");
  const thumb = typeof body.thumb === "string" && /^data:image\/png;base64,/.test(body.thumb) ? Buffer.from(body.thumb.slice(22), "base64") : null;
  if (thumb && (!PNG(thumb) || thumb.length > 2 * 1024 * 1024)) throw fail("サムネイルの形が違います");
  return { title, fps, frames, pingpong: body.pingpong === true, skipEmpty: body.skipEmpty !== false, pages, thumb, ...(pages.some((p) => p.pose) ? { stage: cleanStage(body.stage) } : {}) };
}

export function createWorks(dataDir) {
  const usersDir = join(dataDir, "users");
  const dirOf = (uid) => (uid ? join(usersDir, uid, "works") : join(dataDir, "works"));
  const workDir = (uid, id) => { if (!isWorkId(id)) throw fail("not found", 404); return join(dirOf(uid), id); };
  const metaOf = (uid, id) => readJson(join(workDir(uid, id), "meta.json"));
  const listOf = (uid) => { const d = dirOf(uid); return existsSync(d) ? readdirSync(d).filter(isWorkId).map((id) => metaOf(uid, id)).filter(Boolean) : []; };
  const owners = () => (existsSync(usersDir) ? readdirSync(usersDir).filter(isUserId) : []);
  const sizeOf = (uid, id) => ["project.json", "video.webm", "thumb.png"].reduce((n, f) => { try { return n + statSync(join(workDir(uid, id), f)).size; } catch { return n; } }, 0);

  return {
    metaOf, sizeOf, owners,
    fileOf: (uid, id, name) => join(workDir(uid, id), name),
    /** 利用者の作品(新しい順) */
    list: (uid) => listOf(uid).sort((a, b) => b.updatedAt - a.updatedAt),
    /** 全員の作品(管理者・公開作品の一覧用)。owner は利用者ID */
    all: () => owners().flatMap((uid) => listOf(uid).map((m) => ({ ...m, owner: uid }))).sort((a, b) => b.updatedAt - a.updatedAt),
    newId: () => `w-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    /** 保存。base には編集のもとにした版(updatedAt)。保存されている版と違えば断る(新しく作るときは付けない) */
    save(uid, id, body, { base, create = true } = {}, now = Date.now()) {
      const p = cleanProject(body), dir = workDir(uid, id), old = metaOf(uid, id);
      if (old ? base !== old.updatedAt : base !== undefined) throw fail(old ? "この作品は他の画面で更新されています。開き直してください" : "この作品は他の画面で削除されています", 409);
      if (!old && !create) throw fail("not found", 404);
      mkdirSync(dir, { recursive: true });
      const { thumb, ...project } = p, updatedAt = Math.max(now, (old?.updatedAt ?? 0) + 1);
      put(join(dir, "project.json"), JSON.stringify(project));
      if (thumb) put(join(dir, "thumb.png"), thumb);
      const meta = { id, title: p.title, fps: p.fps, frames: p.frames, pages: p.pages.length, published: old?.published ?? false, video: old?.video ?? false, createdAt: old?.createdAt ?? now, updatedAt, ...(p.stage?.modelId ? { model: p.stage.modelId } : {}) }; // model: 使っている 3D モデル(管理画面に出す)
      put(join(dir, "meta.json"), JSON.stringify(meta));
      return meta;
    },
    saveVideo(uid, id, buf) {
      const meta = metaOf(uid, id); if (!meta) throw fail("not found", 404);
      if (!Buffer.isBuffer(buf) || !WEBM(buf)) throw fail("WebM 動画ではありません");
      if (buf.length > VIDEO_MAX) throw fail(`動画は ${VIDEO_MAX / 1048576}MB までです`, 413);
      put(join(workDir(uid, id), "video.webm"), buf);
      const next = { ...meta, video: true }; put(join(workDir(uid, id), "meta.json"), JSON.stringify(next)); return next;
    },
    setPublished(uid, id, on) {
      const meta = metaOf(uid, id); if (!meta) throw fail("not found", 404);
      const next = { ...meta, published: on }; put(join(workDir(uid, id), "meta.json"), JSON.stringify(next)); return next;
    },
    remove(uid, id) { const dir = workDir(uid, id); if (!existsSync(join(dir, "meta.json"))) throw fail("not found", 404); rmSync(dir, { recursive: true, force: true }); },
  };
}
