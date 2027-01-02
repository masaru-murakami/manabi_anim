// ホーム: ツールへの入口と作品の一覧。サーバーから来た文字は、すべて textContent で表示する
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
let toastTimer;
const toast = (text) => { $("status").textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("status").textContent = ""), 6000); };
async function api(url, opts) {
  const r = await fetch(url, opts), j = await r.json().catch(() => ({}));
  if (r.status === 401) location.href = "/login.html";
  if (!r.ok) throw new Error(j.error ?? `エラー ${r.status}`);
  return j;
}
const q = (w) => (w.mine || !w.owner ? "" : `?owner=${encodeURIComponent(w.owner)}`);
const day = (t) => new Date(t).toLocaleString("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const me = await api("/api/me");
$("who").textContent = me.auth ? `${me.name ?? ""}${me.guest ? "(招待コード)" : ""}${me.canSave === false ? "・お試し中(保存はできません)" : ""}` : "手元で動いています(ログインなし)";
$("adminLink").hidden = !me.admin; $("logout").hidden = !me.auth;
$("logout").onclick = async () => { await fetch("/api/auth/logout", { method: "POST" }); location.href = "/login.html"; };

function card(w) {
  const pic = el("div", { className: "pic", title: w.video ? "クリックで再生" : "" });
  const img = el("img", { src: `/api/works/${w.id}/thumb${q(w)}${q(w) ? "&" : "?"}v=${w.updatedAt}`, alt: w.title, loading: "lazy", onerror: () => img.remove() });
  pic.append(img);
  if (w.video) pic.onclick = () => { pic.replaceChildren(el("video", { src: `/api/works/${w.id}/video${q(w)}${q(w) ? "&" : "?"}v=${w.updatedAt}`, autoplay: true, loop: true, muted: true, playsInline: true, controls: true })); pic.onclick = null; };
  const ops = el("div", { className: "ops" });
  const edit = `/paint.html?work=${w.id}${w.mine || !w.owner ? "" : `&owner=${encodeURIComponent(w.owner)}`}`;
  if (w.writable) ops.append(el("a", { className: "btn", href: edit }, "✏️ 続きを編集"));
  if (!w.mine) ops.append(el("a", { className: "btn", href: `${edit}&copy=1` }, "複製して編集"));
  if (w.video) ops.append(el("a", { className: "btn", href: `/api/works/${w.id}/video${q(w)}`, download: `${w.title}.webm` }, "動画を保存"));
  if (me.admin && me.auth) ops.append(el("label", { className: "inline", title: "ログインした全員の「みんなの作品」とタイル再生に出します" }, el("input", { type: "checkbox", checked: w.published, onchange: async (e) => {
    try { await api(`/api/works/${w.id}${q(w)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ published: e.target.checked }) }); toast(e.target.checked ? "全員に公開しました" : "公開をやめました"); } catch (err) { toast(err.message); }
    load();
  } }), "全員に公開"));
  if (w.writable) ops.append(el("button", { type: "button", onclick: async () => {
    if (!confirm(`「${w.title}」を削除します。元に戻せません。よろしいですか?`)) return;
    try { await api(`/api/works/${w.id}${q(w)}`, { method: "DELETE" }); toast("削除しました"); } catch (err) { toast(err.message); }
    load();
  } }, "削除"));
  const tags = el("div", {}, ...(w.published ? [el("span", { className: "tag on" }, "公開中")] : []), " ", el("span", { className: "tag" }, `${w.frames}コマ・${w.fps}FPS`));
  return el("div", { className: "work" }, pic, el("div", { className: "body" }, el("div", { className: "title" }, w.title), ...(w.ownerName ? [el("span", { className: "sub" }, w.ownerName)] : []), el("span", { className: "sub" }, `更新 ${day(w.updatedAt)}`), tags, ops));
}

async function load() {
  try {
    const { mine, others } = await api("/api/works");
    $("mine").replaceChildren(...mine.map(card)); $("mineEmpty").hidden = mine.length > 0; $("mineCount").textContent = mine.length ? `${mine.length}件` : "";
    $("othersBox").hidden = !me.auth;
    $("othersTitle").textContent = me.admin ? `全員の作品(管理者) ${others.length}件` : "みんなの作品";
    $("othersNote").textContent = me.admin ? "「全員に公開」にした作品は、ログインした全員の「みんなの作品」とタイル再生に出ます。" : others.length ? "先生が公開した作品です。見るのと、複製して自分の作品にすることができます。" : "公開された作品はまだありません。";
    $("others").replaceChildren(...others.map(card));
  } catch (e) { toast(e.message); }
}
load();
