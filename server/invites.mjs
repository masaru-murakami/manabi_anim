// (manabi-パートナー AiLive-Avatar の server/learning/invites.mjs を流用)
// 招待コード: Google アカウントがない人が、管理者から受け取ったコードと名前で入る。コードには最終日(日本時間)が必須、人数の上限は任意。
// 保存先は ANIM_DATA/invites.json(公開時は作品と一緒にバケットへ同期される)。
// 利用者IDはコードと名前から作る: 同じコードと同じ名前なら同じ作品の続きになる(=同じコードの人が同じ名前を使うと、作品が共有される)。
import { createHash, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 0/O, 1/I は使わない
const fail = (message, status) => Object.assign(new Error(message), { status });
export const normalizeCode = (c) => String(c ?? "").toUpperCase().replace(/[\s\-_]/g, "");
export const showCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
export const todayJst = (now = Date.now()) => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
const cleanName = (n) => String(n ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const guestId = (code, name) => "i-" + createHash("sha256").update(`${code}|${name.toLowerCase()}`).digest("hex").slice(0, 24);

export function createInvites(dataDir) {
  const file = join(dataDir, "invites.json");
  function load() { // 壊れたファイルは、空とみなして上書きしないように例外にする
    let text; try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
    return JSON.parse(text).invites;
  }
  function save(invites) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ invites }, null, 2)); renameSync(`${file}.tmp`, file); }
  const expired = (i, now) => i.until < todayJst(now);
  const list = (now = Date.now()) => load().map((i) => {
    const names = Object.values(i.users).map((u) => u.name);
    return { code: i.code, display: showCode(i.code), note: i.note, until: i.until, max: i.max, used: names.length, names,
      state: expired(i, now) ? "expired" : i.max && names.length >= i.max ? "full" : "active", createdAt: i.createdAt };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    list,
    anyActive: (now = Date.now()) => load().some((i) => !expired(i, now)),
    create({ note, until, max } = {}, now = Date.now()) {
      const end = String(until ?? "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw fail("最終日を入れてください", 400);
      if (end < todayJst(now)) throw fail("最終日が過ぎた日付です", 400);
      const limit = max === "" || max == null ? 0 : Number(max);
      if (!Number.isInteger(limit) || limit < 0 || limit > 1000) throw fail("人数の上限は 1〜1000 で入れてください(空なら上限なし)", 400);
      const invites = load(); let code;
      do code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""); while (invites.some((i) => i.code === code));
      invites.push({ code, note: String(note ?? "").trim().slice(0, 80), until: end, max: limit, users: {}, createdAt: new Date(now).toISOString() });
      save(invites);
      return { code, display: showCode(code) };
    },
    remove(code) {
      const c = normalizeCode(code), invites = load();
      if (!invites.some((i) => i.code === c)) throw fail("見つかりません", 404);
      save(invites.filter((i) => i.code !== c));
    },
    /** コードと名前で入る。違うコードと期限切れは同じ文言(コードを探れないように) */
    redeem({ code, name } = {}, now = Date.now()) {
      const who = cleanName(name);
      if (!who || who.length > 30) throw fail("名前を入れてください(30文字まで)", 400);
      const invites = load(), inv = invites.find((i) => i.code === normalizeCode(code));
      if (!inv || expired(inv, now)) throw fail("招待コードが正しくないか、期限が切れています", 401);
      const uid = guestId(inv.code, who);
      if (!inv.users[uid]) {
        if (inv.max && Object.keys(inv.users).length >= inv.max) throw fail("この招待コードは人数の上限に達しています", 403);
        inv.users[uid] = { name: who, firstAt: new Date(now).toISOString() }; save(invites);
      }
      return { uid, name: who, code: inv.code };
    },
    /** 発行済みのログインがまだ有効か(コードを消すか期限が切れたら、すぐ使えなくなる) */
    stillValid(code, uid, now = Date.now()) {
      const inv = load().find((i) => i.code === code);
      return Boolean(inv && !expired(inv, now) && inv.users[uid]);
    },
  };
}
