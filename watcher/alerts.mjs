// Alert hook: kuch hua toh Muse ko pata chale.
// 1) watcher/state/status.json  — hamesha latest haal (Muse hourly check yahi padhe)
// 2) watcher/state/alerts.jsonl — har failure event ek line
// 3) WATCHER_ALERT_WEBHOOK env  — set ho toh POST alert (retry x3), webhook-ready
// 4) supervisor health endpoint — GET /health (200 zinda, 503 hang/down)
import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const STATE = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'watcher', 'state');
mkdirSync(STATE, { recursive:true });

export function writeStatus(status) {
  try { writeFileSync(path.join(STATE,'status.json'),
    JSON.stringify({ updatedAt:new Date().toISOString(), ...status }, null, 1)); } catch {}
}

export async function alert(event, detail = {}) {
  const entry = { at:new Date().toISOString(), event, ...detail };
  try { appendFileSync(path.join(STATE,'alerts.jsonl'), JSON.stringify(entry)+'\n'); } catch {}
  console.error(`[ALERT] ${event}`, JSON.stringify(detail).slice(0,300));
  const url = process.env.WATCHER_ALERT_WEBHOOK;
  if (url) for (let i=0;i<3;i++) {
    try { const r = await fetch(url, { method:'POST', signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json'}, body:JSON.stringify({ source:'flowra-watcher', ...entry }) });
      if (r.ok) break; } catch {}
    await new Promise(res=>setTimeout(res, 1000*2**i));
  }
  return entry;
}
