// 管理画面: Google ログインの許可リストと招待メール(server/allowlist.mjs・mail.mjs)、招待コード(server/invites.mjs)、作品と 3D モデルの一覧。
// (マナビ漫画の public/admin.mjs から流用)サーバーから来た文字は、すべて textContent で表示する
const send = (url, opts) => fetch(url, opts).then((r) => { if (r.status === 401) location.href = "/login.html"; return r; });
const $ = (id) => document.getElementById(id);
const el = (tag, ...kids) => { const e = document.createElement(tag); e.append(...kids); return e; };
const button = (text, onclick) => Object.assign(el("button", text), { type: "button", onclick });
const link = (code) => `${location.origin}/login.html?invite=${encodeURIComponent(code)}`;
const STATE = { active: "使える", full: "上限に達した", expired: "期限切れ" };

async function api(url, opts) {
  const r = await send(url, opts), j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `エラー ${r.status}`);
  return j;
}
const say = (text) => ($("note").textContent = text);

function show(list) {
  $("table").hidden = !list.length; $("empty").hidden = Boolean(list.length);
  $("rows").replaceChildren(...list.map((i) => {
    const ops = el("td",
      button("リンクをコピー", async () => { try { await navigator.clipboard.writeText(link(i.code)); say(`案内用のリンクをコピーしました: ${link(i.code)}`); } catch { say(link(i.code)); } }), " ",
      button("消す", async () => {
        if (!confirm(`コード ${i.display} を消します。このコードで入った人は使えなくなり、その人の作品も開けなくなります。よろしいですか?`)) return;
        try { show((await api(`/api/admin/invites?code=${encodeURIComponent(i.code)}`, { method: "DELETE" })).invites); say("消しました。"); } catch (e) { say(e.message); }
      }));
    ops.className = "ops";
    return el("tr", el("td", el("b", i.display)), el("td", i.note), el("td", i.until),
      el("td", `${i.used}${i.max ? ` / ${i.max}` : ""}人${i.names.length ? `(${i.names.join("、")})` : ""}`), el("td", STATE[i.state] ?? i.state), ops);
  }));
}

$("make").onsubmit = async (ev) => {
  ev.preventDefault(); say("");
  try {
    const r = await api("/api/admin/invites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: $("memo").value, until: $("until").value, max: $("max").value }) });
    show(r.invites); $("make").reset(); say(`コードを作りました: ${r.display}  案内用のリンク: ${link(r.code)}`);
  } catch (e) { say(e.message); }
};

try { const r = await api("/api/admin/invites"); $("local").hidden = r.auth; show(r.invites); } catch (e) { say(e.message); }

// ---- Google ログインの許可リストと招待メール ----
let allow;
const note = (text) => ($("allowNote").textContent = text);
const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const when = (t) => new Date(t).toLocaleDateString("ja-JP");
const sendReport = (results) => results.map((r) => (r.sent ? `${r.email}: 招待メールを送りました` : `${r.email}: 送れませんでした(${r.error})`));
const guide = (email) => `マナビアニメに招待します。次のページを開き、${email} の Google アカウントでログインしてください。\n${allow.url}`;

const ALLOW_SHOWN = 5; // 許可リストは、この件数ぶんの高さでスクロールする
function fitAllow() {
  const box = $("allowScroll"), rows = $("allowRows").rows; box.style.maxHeight = "";
  if (rows.length > ALLOW_SHOWN) box.style.maxHeight = `${12 + rows[ALLOW_SHOWN].offsetTop}px`;
}
addEventListener("resize", fitAllow);
function showAllow(state) {
  allow = state;
  const canSend = state.auth && state.mail.configured;
  $("allowLocal").hidden = state.auth;
  $("mailState").textContent = !state.auth ? "" : state.mail.configured ? `招待メールの送信元: ${state.mail.from}` : "招待メールの送信は未設定です(Cloud Run に SMTP_USER と SMTP_PASSWORD を設定してください。README.md)。それまでは「案内文をコピー」して、自分で送れます。";
  if (!canSend) $("allowSend").checked = false;
  $("allowSend").disabled = !canSend;
  $("allowCount").textContent = state.users.length ? `${state.users.length}件` : "";
  $("allowTable").hidden = !state.users.length; $("allowEmpty").hidden = Boolean(state.users.length);
  const fixed = [["管理者", state.fixed.admins], ["許可したメール", state.fixed.emails], ["許可したドメイン", state.fixed.domains]].filter(([, v]) => v.length);
  $("allowFixed").textContent = fixed.length ? `このほかに環境変数で許可しています(ここでは変えられません)。${fixed.map(([k, v]) => `${k}: ${v.join("、")}`).join(" / ")}` : "";
  $("allowRows").replaceChildren(...state.users.map((u) => {
    const invite = button(u.invitedAt ? "もう一度送る" : "招待を送る", async () => {
      if (!confirm(`${u.email} に招待メールを送ります。`)) return;
      invite.disabled = true; note("送っています…");
      try { const r = await api("/api/admin/allowlist/invite", json("POST", { email: u.email })); showAllow(r); note(sendReport(r.results).join("\n")); } catch (e) { note(e.message); invite.disabled = false; }
    });
    invite.disabled = !canSend;
    const copy = button("案内文をコピー", async () => { try { await navigator.clipboard.writeText(guide(u.email)); note("案内文をコピーしました。"); } catch { note(guide(u.email)); } });
    const remove = button("外す", async () => {
      if (!confirm(`${u.email} を許可リストから外します。3D モデルを保存できなくなり、学校のアカウントでなければログインもできなくなります(作品と保存済みのモデルは残ります)。`)) return;
      try { const r = await api("/api/admin/allowlist", json("DELETE", { email: u.email })); showAllow(r); note(r.stillAllowed ? `外しました。${u.email} は環境変数(学校のドメインなど)でも許可されているので、ログインは引き続きできます。` : `${u.email} を外しました。`); } catch (e) { note(e.message); }
    });
    const field = (key, label, max) => {
      const input = Object.assign(document.createElement("input"), { className: key, value: (u[key] ?? "").replace(/\s*\n\s*/g, " "), maxLength: max, placeholder: label });
      input.setAttribute("aria-label", `${u.email} の${label}`);
      input.onchange = async () => { // 入力欄を作り直すと次の欄の入力が途切れるので、表は描き直さない
        try { await api("/api/admin/allowlist", json("PATCH", { email: u.email, [key]: input.value })); u[key] = input.value.trim(); note(`${u.email} の${label}を保存しました。`); } catch (e) { note(`${u.email} の${label}を保存できませんでした: ${e.message}`); }
      };
      return input;
    };
    return el("tr", el("td", u.email, sub(`追加 ${when(u.addedAt)}`)), cell("who", el("div", field("name", "名前", 60), field("memo", "メモ", 500))), cell("tight", u.invitedAt ? "送信済み" : "未送信", ...(u.invitedAt ? [sub(day(u.invitedAt))] : [])), cell("ops", invite, " ", copy, " ", remove));
  }));
  fitAllow();
}

$("allowAdd").onsubmit = async (ev) => {
  ev.preventDefault();
  const submit = ev.submitter; submit.disabled = true; note($("allowSend").checked ? "追加して、招待メールを送っています…" : "");
  try {
    const send = $("allowSend").checked, r = await api("/api/admin/allowlist", json("POST", { emails: $("allowEmails").value, send }));
    showAllow(r); $("allowEmails").value = "";
    note([r.added.length ? `${r.added.length}件を許可リストに追加しました。` : "新しく追加したアドレスはありません(登録済みか、環境変数で許可済みです)。", ...sendReport(r.results)].join("\n"));
  } catch (e) { note(e.message); }
  submit.disabled = false;
};

async function loadAllow() {
  try { const r = await api("/api/admin/allowlist"); showAllow(r); $("allowSend").checked = r.auth && r.mail.configured; } catch (e) { note(e.message); }
}

// ---- 作品 ----
let toastTimer;
const toast = (text) => { $("status").textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("status").textContent = ""), 6000); };
const day = (t) => (t ? new Date(t).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const cell = (cls, ...kids) => Object.assign(el("td", ...kids), { className: cls });
const sub = (text) => Object.assign(el("span", text), { className: "sub" });
const ownerQuery = (w) => (w.mine || !w.owner ? "" : `?owner=${encodeURIComponent(w.owner)}`);

async function loadWorks() {
  let list; try { list = await api("/api/admin/works"); } catch (e) { return toast(e.message); }
  $("workCount").textContent = `${list.length}件`;
  $("works").replaceChildren(...list.map((w) => {
    const q = ownerQuery(w), img = Object.assign(document.createElement("img"), { src: `/api/works/${w.id}/thumb${q}`, alt: "", loading: "lazy" });
    const pub = Object.assign(document.createElement("input"), { type: "checkbox", checked: w.published, title: "全員に公開", onchange: async () => {
      try { await api(`/api/works/${w.id}${q}`, json("PATCH", { published: pub.checked })); toast(pub.checked ? `「${w.title}」を全員に公開しました` : `「${w.title}」の公開をやめました`); } catch (e) { toast(e.message); }
      loadWorks();
    } });
    const edit = Object.assign(el("a", "編集"), { className: "btn", href: `/paint.html?work=${w.id}${q ? `&owner=${encodeURIComponent(w.owner)}` : ""}` });
    const remove = button("削除", async () => {
      if (!confirm(`「${w.title}」(${w.ownerName ?? "自分"})を削除します。元に戻せません。よろしいですか?`)) return;
      try { await api(`/api/works/${w.id}${q}`, { method: "DELETE" }); toast("削除しました"); } catch (e) { toast(e.message); }
      loadWorks();
    });
    return el("tr", el("td", img), el("td", w.title, sub(w.ownerName ?? "自分")), cell("tight", day(w.updatedAt), sub(`${size(w.size)}・${w.frames}コマ${w.video ? "" : "・動画なし"}`)), el("td", pub), cell("ops", edit, " ", remove));
  }));
}

// ---- 3D モデル ----
let assets = [];
function showAssets() {
  const word = $("assetFilter").value.trim().toLowerCase(), list = assets.filter((a) => `${a.label} ${a.ownerName}`.toLowerCase().includes(word));
  $("assetCount").textContent = `${list.length} / ${assets.length}件・合計 ${assets.length ? size(assets.reduce((n, a) => n + a.size, 0)) : "0 KB"}`;
  $("assetTable").hidden = !assets.length; $("assetEmpty").hidden = Boolean(assets.length);
  $("assets").replaceChildren(...list.map((a) => {
    const url = `/api/admin/assets/${a.id}`, titles = a.used.map((u) => (u.ownerName ? `${u.ownerName}：${u.title}` : u.title));
    /** 操作して一覧を読み直す。失敗は知らせる(チェックの表示も、読み直しで元に戻る) */
    const run = async (job, done) => { try { await job(); toast(done); } catch (e) { toast(e.message); } await loadAssets(); };
    const share = Object.assign(document.createElement("input"), { type: "checkbox", checked: a.shared, title: "オンは全員が使えます", onchange: () => {
      if (!share.checked && titles.length && !confirm(`「${a.label}」の共有をやめます。持ち主と管理者以外は、このモデルでポーズを直せなくなります。`)) { share.checked = true; return; }
      run(() => api(url, json("PATCH", { shared: share.checked })), share.checked ? `「${a.label}」を共有しました` : `「${a.label}」の共有をやめました`);
    } });
    share.setAttribute("aria-label", `${a.label} を共有`);
    const rename = button("名前", () => { const label = prompt("新しい名前(40文字まで)", a.label); if (label?.trim()) run(() => api(url, json("PATCH", { label })), "名前を変えました"); });
    const remove = button("削除", () => {
      const warn = titles.length ? `\n使っている作品(${titles.length}件): ${titles.slice(0, 5).join("、")}${titles.length > 5 ? " ほか" : ""}` : "";
      if (confirm(`モデル「${a.label}」を削除します。元に戻せません。${warn}`)) run(() => api(`/api/avatars/${a.id}`, { method: "DELETE" }), `「${a.label}」を削除しました`);
    });
    if (a.apps.length) { remove.disabled = true; remove.title = "マナビ漫画でデプロイ中のアプリで使っています。公開をやめると削除できます"; }
    const down = Object.assign(el("a", "保存"), { className: "btn", href: a.url, download: `${a.label}.vrm` });
    return el("tr", el("td", a.label, sub(size(a.size))), el("td", a.owner ? a.ownerName : "(手元)", sub(day(a.createdAt))),
      el("td", titles.length ? el("details", el("summary", `${titles.length}件`), ...titles.map(sub)) : "なし", ...(a.apps.length ? [sub(`漫画のアプリ: ${a.apps.join("、")}`)] : [])), el("td", share), cell("ops", rename, " ", down, " ", remove));
  }));
}
async function loadAssets() { try { assets = await api("/api/admin/assets"); showAssets(); } catch (e) { toast(e.message); } }
$("assetFilter").oninput = showAssets; $("assetReload").onclick = loadAssets;

loadAllow();
loadWorks();
loadAssets();
