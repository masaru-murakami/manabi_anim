// 招待メールの送信。外部の部品を使わず、SMTP over TLS(既定は Gmail の smtp.gmail.com:465)で1通ずつ送る。
// SMTP_USER(送信元の Gmail アドレス)と SMTP_PASSWORD(アプリ パスワード)が無ければ、送信は使えない。
import { connect as tlsConnect } from "node:tls";
import { randomBytes } from "node:crypto";
import { isEmail } from "./allowlist.mjs";

const fail = (message, status = 502, fatal = false) => Object.assign(new Error(message), { status, fatal }); // fatal: 他の宛先でも同じように失敗する
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
// 件名などの日本語は RFC 2047 の形にする(1語が長くならないように、15文字ずつ)
const word = (s) => Array.from(s).reduce((a, c, i) => (i % 15 ? (a[a.length - 1] += c) : a.push(c), a), []).map((p) => `=?UTF-8?B?${b64(p)}?=`).join("\r\n ");

export function buildMessage({ from, fromName, to, subject, text, now = new Date() }) {
  return [
    `From: ${word(fromName)} <${from}>`, `To: <${to}>`, `Subject: ${word(subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${randomBytes(16).toString("hex")}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
    ...(b64(text.replace(/\r?\n/g, "\r\n")).match(/.{1,76}/g) ?? []), // base64 なので、行頭の「.」は現れない
  ].join("\r\n");
}

/** サーバーの返事を1つずつ受け取る(複数行の返事は最後の行まで) */
function replies(socket) {
  let buf = "", lines = [], error = null, wake = () => {};
  const done = [];
  socket.setEncoding("utf8");
  socket.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
      const line = buf.slice(0, i).replace(/\r$/, ""); lines.push(line);
      if (!/^\d{3}-/.test(line)) { done.push({ code: Number(line.slice(0, 3)), text: lines.join(" ") }); lines = []; }
    }
    wake();
  });
  const stop = (e) => { error ??= e; wake(); };
  socket.on("error", stop); socket.on("close", () => stop(new Error("接続が切れました")));
  return async () => {
    while (!done.length) { if (error) throw error; await new Promise((r) => (wake = r)); }
    return done.shift();
  };
}

export function createMailer(env = process.env, { connect = tlsConnect, timeout = 20000 } = {}) {
  const user = env.SMTP_USER?.trim() ?? "", pass = (env.SMTP_PASSWORD ?? "").replace(/\s/g, ""); // アプリ パスワードは4文字ずつ空けて表示される
  const host = env.SMTP_HOST?.trim() || "smtp.gmail.com", port = Number(env.SMTP_PORT || 465);
  const configured = Boolean(isEmail(user.toLowerCase()) && pass);

  async function send({ to, subject, text, fromName = "マナビアニメ" }) {
    if (!configured) throw fail("メール送信が設定されていません(SMTP_USER / SMTP_PASSWORD)", 400, true);
    if (!isEmail(to)) throw fail("メールアドレスの形が違います", 400);
    const socket = connect({ host, port, servername: host });
    const timer = setTimeout(() => socket.destroy(new Error("時間切れです")), timeout);
    const next = replies(socket);
    const expect = async (codes, what, fatal) => {
      const r = await next();
      if (!codes.includes(r.code)) throw fail(`${what}(${r.text.slice(0, 160)})`, 502, fatal);
    };
    const say = async (line, codes, what, fatal) => { socket.write(`${line}\r\n`); await expect(codes, what, fatal); };
    try {
      await expect([220], "メールサーバーにつながりません", true);
      await say("EHLO manabi-anim", [250], "メールサーバーにつながりません", true);
      await say(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, [235], "メールのログインに失敗しました。SMTP_USER とアプリ パスワードを確認してください", true);
      await say(`MAIL FROM:<${user}>`, [250], "送信元が受け付けられません", true);
      await say(`RCPT TO:<${to}>`, [250, 251], "宛先が受け付けられません");
      await say("DATA", [354], "本文を送れません");
      await say(`${buildMessage({ from: user, fromName, to, subject, text })}\r\n.`, [250], "送信が受け付けられません");
      socket.write("QUIT\r\n");
    } catch (e) {
      throw e.status ? e : fail(`メールサーバーと通信できません: ${e.message}`, 502, true);
    } finally {
      clearTimeout(timer); socket.end();
    }
  }
  return { configured, from: configured ? user : null, send };
}

export const inviteText = (url, email) => `マナビアニメ(ブラウザでパラパラアニメを作るツール)に招待します。

次のページを開き、この宛先(${email})の Google アカウントでログインしてください。
${url}

このメールに心当たりがない場合は、開かずに削除してください。
`;
