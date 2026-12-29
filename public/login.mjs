const msg = document.getElementById("msg");
const cfg = await (await fetch("/api/auth/config")).json();
// ログインのあとの行き先。このサイトの中のページだけ(ほかのサイトのアドレスは受け付けない)
const next = new URLSearchParams(location.search).get("next") ?? "", home = /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : "/";
if (!cfg.enabled) location.replace(home);
else {
  const $ = (id) => document.getElementById(id), given = new URLSearchParams(location.search).get("invite");
  $("invite").hidden = !(cfg.invite || given); if (given) $("code").value = given;
  $("invite").onsubmit = async (e) => {
    e.preventDefault(); msg.textContent = "";
    const r = await fetch("/api/auth/invite", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: $("code").value, name: $("name").value }) });
    if (r.ok) location.replace(home); else msg.textContent = (await r.json().catch(() => ({}))).error ?? `ログインできません: ${r.status}`;
  };
  const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true;
  s.onerror = () => (msg.textContent = "Google のログイン部品を読み込めませんでした");
  s.onload = () => {
    google.accounts.id.initialize({ client_id: cfg.clientId, callback: async ({ credential }) => {
      const r = await fetch("/api/auth/google", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential }) });
      if (r.ok) location.replace(home); else msg.textContent = `ログインできません: ${(await r.json().catch(() => ({}))).error ?? r.status}`;
    } });
    google.accounts.id.renderButton(document.getElementById("btn"), { theme: "outline", size: "large", locale: "ja" });
  };
  document.head.append(s);
}
