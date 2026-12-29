// (manabi-パートナー AiLive-Avatar の server/learning/mirror.mjs を流用。対象は ANIM_DATA の作品データ)
// Keeps the data folder (ANIM_DATA) in a Google Cloud Storage bucket, so a host whose disk is thrown away (Cloud Run, Render free)
// still remembers everything. The app keeps working on ordinary local files; this only copies them:
//   - at start (before the app reads anything): download every object under the prefix into the data folder (pullAll, see mirrorPull.mjs);
//   - while running: every few seconds upload the files that changed, and delete from the bucket the files that were deleted here (Mirror.pushOnce);
//   - at shutdown (SIGTERM): one last upload (Mirror.flush).
// It needs ONE running instance (the files are the truth of that instance). Access: the host's own service account (Cloud Run: the
// metadata server gives the token, no key file), or MIRROR_ACCESS_TOKEN for a quick manual test. fetchFn / base are injectable for tests.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const SKIP = (rel) => rel.startsWith("audio/") || rel.endsWith(".tmp"); // the voice cache is rebuilt on demand; temp files are never the truth
const enc = encodeURIComponent;

export function mirrorConfig(env = process.env) {
  const bucket = env.MIRROR_GCS_BUCKET?.trim();
  if (!bucket) return null;
  return { bucket, prefix: (env.MIRROR_GCS_PREFIX ?? "anim/").replace(/^\/+/, ""), dir: env.ANIM_DATA ?? "data", intervalMs: Number(env.MIRROR_INTERVAL_MS ?? 5000),
    base: env.MIRROR_API_BASE ?? "https://storage.googleapis.com", token: env.MIRROR_ACCESS_TOKEN || null };
}

let cached = { token: null, until: 0 };
async function tokenFor(cfg, fetchFn) {
  if (cfg.token) return cfg.token;
  if (cached.token && Date.now() < cached.until - 60000) return cached.token;
  const res = await fetchFn("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`could not get a Google token (${res.status}); run on Cloud Run, or set MIRROR_ACCESS_TOKEN`);
  const j = await res.json(); cached = { token: j.access_token, until: Date.now() + (j.expires_in ?? 300) * 1000 };
  return cached.token;
}
async function call(cfg, fetchFn, url, opts = {}) {
  const res = await fetchFn(url, { ...opts, headers: { authorization: "Bearer " + await tokenFor(cfg, fetchFn), ...(opts.headers ?? {}) }, signal: AbortSignal.timeout(30000) });
  if (!res.ok && !(opts.allow404 && res.status === 404)) throw new Error(`Cloud Storage ${opts.method ?? "GET"} failed: ${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`);
  return res;
}

function walk(dir, root = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f), st = statSync(p);
    if (st.isDirectory()) walk(p, root, out); else { const rel = relative(root, p).split(sep).join("/"); if (!SKIP(rel)) out.push({ rel, path: p, sig: `${st.size}:${Math.round(st.mtimeMs)}` }); }
  }
  return out;
}

/** Download every object under the prefix into the data folder. Returns the signatures of what it wrote (so the first push does not upload it again). */
export async function pullAll(cfg, fetchFn = fetch) {
  const sigs = new Map(); let pageToken = "", n = 0;
  do {
    const r = await call(cfg, fetchFn, `${cfg.base}/storage/v1/b/${enc(cfg.bucket)}/o?prefix=${enc(cfg.prefix)}${pageToken ? "&pageToken=" + enc(pageToken) : ""}`), j = await r.json();
    for (const o of j.items ?? []) {
      const rel = o.name.slice(cfg.prefix.length); if (!rel || rel.endsWith("/") || SKIP(rel) || rel.includes("..")) continue;
      const body = Buffer.from(await (await call(cfg, fetchFn, `${cfg.base}/storage/v1/b/${enc(cfg.bucket)}/o/${enc(o.name)}?alt=media`)).arrayBuffer());
      const to = join(cfg.dir, rel); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, body); const st = statSync(to);
      sigs.set(rel, `${st.size}:${Math.round(st.mtimeMs)}`); n++;
    }
    pageToken = j.nextPageToken ?? "";
  } while (pageToken);
  return { files: n, sigs };
}

export class Mirror {
  constructor(cfg, { fetchFn = fetch, known = new Map(), log = console } = {}) { this.cfg = cfg; this.fetchFn = fetchFn; this.state = new Map(known); this.log = log; this.busy = null; this.timer = null; }
  /** Upload what changed, delete what was deleted. Never throws (a failure is logged and tried again next time). */
  pushOnce() {
    if (this.busy) return this.busy;
    const run = (async () => {
      let up = 0, del = 0;
      try {
        const here = walk(this.cfg.dir), seen = new Set();
        for (const f of here) {
          seen.add(f.rel); if (this.state.get(f.rel) === f.sig) continue;
          await call(this.cfg, this.fetchFn, `${this.cfg.base}/upload/storage/v1/b/${enc(this.cfg.bucket)}/o?uploadType=media&name=${enc(this.cfg.prefix + f.rel)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: readFileSync(f.path) });
          this.state.set(f.rel, f.sig); up++;
        }
        for (const rel of [...this.state.keys()]) if (!seen.has(rel)) {
          await call(this.cfg, this.fetchFn, `${this.cfg.base}/storage/v1/b/${enc(this.cfg.bucket)}/o/${enc(this.cfg.prefix + rel)}`, { method: "DELETE", allow404: true }); this.state.delete(rel); del++;
        }
      } catch (e) { this.log.error("[mirror] " + e.message); }
      return { up, del };
    })();
    this.busy = run; run.finally(() => { if (this.busy === run) this.busy = null; });
    return run;
  }
  start() { this.timer = setInterval(() => this.pushOnce(), this.cfg.intervalMs); this.timer.unref?.(); return this; }
  async flush() { clearInterval(this.timer); await this.busy; return this.pushOnce(); }
}

/** Start the mirror when MIRROR_GCS_BUCKET is set; returns null otherwise. The data folder was filled by mirrorPull.mjs before the app started. */
export function startMirror({ env = process.env, fetchFn = fetch } = {}) {
  const cfg = mirrorConfig(env); if (!cfg) return null;
  const known = new Map(); for (const f of walk(cfg.dir)) known.set(f.rel, f.sig); // what the pull wrote is already in the bucket
  const m = new Mirror(cfg, { fetchFn, known }).start();
  console.log(`  Mirror: ${cfg.dir} <-> gs://${cfg.bucket}/${cfg.prefix} (every ${cfg.intervalMs / 1000}s)`);
  return m;
}
