// Preload (node --import ./server/mirrorPull.mjs server/server.mjs): with MIRROR_GCS_BUCKET set, fill the data folder from the
// bucket BEFORE the app starts (the stores read their files when they are loaded). If the download fails, the process stops: starting
// with an empty folder would later replace the real data in the bucket.
import { mirrorConfig, pullAll } from "./mirror.mjs";
const cfg = mirrorConfig();
if (cfg) {
  try { const { files } = await pullAll(cfg); console.log(`[mirror] restored ${files} file(s) from gs://${cfg.bucket}/${cfg.prefix}`); }
  catch (e) { console.error("[mirror] could not restore the data: " + e.message); process.exit(1); }
}
