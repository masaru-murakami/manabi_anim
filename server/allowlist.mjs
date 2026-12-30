// ログインを許可する Google アカウントの一覧(管理画面で追加・削除する)。環境変数の LEARNING_ADMINS / LEARNING_ALLOWED_* に加えて使う。
// 保存先は ANIM_DATA/allowlist.json(公開時は作品と一緒にバケットへ同期される)。招待メールを送るため、メールアドレスはそのまま保存する。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MAX_BATCH = 20; // 1回に追加できる人数(招待メールを順に送っても、時間内に終わる数)
const MAX_TOTAL = 1000;
const FIELDS = { name: ["名前", 60], memo: ["メモ", 500] }; // 管理者の控え(本人には見せない)
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
// 改行・空白・<> を含まない形だけを通す(メールのヘッダーや SMTP の命令に紛れ込ませない)
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const normalizeEmail = (e) => String(e ?? "").trim().toLowerCase();
export const isEmail = (e) => e.length <= 254 && EMAIL.test(e);

/** 入力欄の文字列(改行・空白・カンマ区切り)をメールアドレスの一覧にする。1つでも形が違えば、何も追加しない */
export function parseEmails(text) {
  const list = [...new Set(String(text ?? "").split(/[\s,;、，；]+/).map(normalizeEmail).filter(Boolean))];
  if (!list.length) throw fail("メールアドレスを入れてください");
  if (list.length > MAX_BATCH) throw fail(`一度に追加できるのは ${MAX_BATCH} 件までです`);
  const wrong = list.filter((e) => !isEmail(e));
  if (wrong.length) throw fail(`メールアドレスの形が違います: ${wrong.join("、").slice(0, 200)}`);
  return list;
}

export function createAllowlist(dataDir) {
  const file = join(dataDir, "allowlist.json");
  function load() { // 壊れたファイルは、空とみなして上書きしないように例外にする
    let text; try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
    return JSON.parse(text).users;
  }
  function save(users) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ users }, null, 2)); renameSync(`${file}.tmp`, file); }

  return {
    list: () => load().sort((a, b) => b.addedAt.localeCompare(a.addedAt)),
    emails: () => load().map((u) => u.email),
    has: (email) => load().some((u) => u.email === email),
    add(emails, now = Date.now()) { // 追加した分を返す(登録済みはそのまま)
      const users = load(), fresh = emails.filter((e) => !users.some((u) => u.email === e));
      if (users.length + fresh.length > MAX_TOTAL) throw fail(`許可リストは ${MAX_TOTAL} 件までです`);
      if (fresh.length) save([...users, ...fresh.map((email) => ({ email, addedAt: new Date(now).toISOString() }))]);
      return fresh;
    },
    invited(email, now = Date.now()) {
      const users = load(), u = users.find((x) => x.email === email);
      if (u) { u.invitedAt = new Date(now).toISOString(); save(users); }
    },
    update(email, changes) { // 名前とメモ。渡されたものだけ変え、空にしたら消す
      const users = load(), u = users.find((x) => x.email === email);
      if (!u) throw fail("見つかりません", 404);
      for (const [key, [label, max]] of Object.entries(FIELDS)) {
        if (changes?.[key] === undefined) continue;
        if (typeof changes[key] !== "string") throw fail(`${label}の形が違います`);
        const value = changes[key].trim();
        if (value.length > max) throw fail(`${label}は ${max} 文字までです`);
        if (value) u[key] = value; else delete u[key];
      }
      save(users);
    },
    remove(email) {
      const users = load();
      if (!users.some((u) => u.email === email)) throw fail("見つかりません", 404);
      save(users.filter((u) => u.email !== email));
    },
  };
}
