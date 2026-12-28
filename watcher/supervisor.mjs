#!/usr/bin/env node
// Health watchdog + auto-restart: watcher daemon kabhi band nahi hoga.
//   node watcher/supervisor.mjs
// Child crash ho ya heartbeat 10 min se purana (hang) => kill + restart,
// backoff ke saath. Supervisor khud bhi error par nahi rukta.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'node:http';
import { alert, writeStatus } from './alerts.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HEARTBEAT = path.join(ROOT, 'watcher', 'state', 'heartbeat.json');
process.on('uncaughtException', e => console.error('[supervisor] uncaught (chalu hai):', e?.message || e));
process.on('unhandledRejection', e => console.error('[supervisor] unhandled (chalu hai):', e?.message || e));

let child = null, restarts = 0, startedAt = 0;
function start() {
  startedAt = Date.now();
  child = spawn(process.execPath, [path.join(ROOT,'watcher','run.mjs'),'--daemon'],
    { cwd: ROOT, stdio: 'inherit', env: process.env });
  console.log(`[supervisor] watcher start pid=${child.pid} restarts=${restarts}`);
  child.on('exit', (code, signal) => {
    restarts++;
    const lived = Date.now() - startedAt;
    const backoff = lived > 10*60e3 ? 1000 : Math.min(5000 * restarts, 5*60e3); // crash-loop guard
    console.error(`[supervisor] watcher exit code=${code} signal=${signal} — ${backoff/1000}s me auto-restart`);
    writeStatus({ state:'restarting', restarts, lastExit:{ code, signal } });
    alert('watcher_crashed_auto_restart', { code, signal, restarts, backoffSec: backoff/1000 });
    setTimeout(start, backoff);
  });
  child.on('error', e => console.error('[supervisor] spawn error (retry hoga):', e.message));
}
start();

// Watchdog: har minute heartbeat check; 10 min stale = hang => restart.
setInterval(() => {
  try {
    if (!child || child.exitCode !== null) return;
    if (Date.now() - startedAt < 10*60e3) return; // start grace
    const hb = existsSync(HEARTBEAT) ? JSON.parse(readFileSync(HEARTBEAT,'utf8')) : null;
    const age = hb ? Date.now() - Date.parse(hb.at) : Infinity;
    if (age > 10*60e3) {
      console.error(`[supervisor] heartbeat ${Math.round(age/60e3)}min purana — hang maana, restart`);
      alert('watcher_hang_heartbeat_stale', { heartbeatAgeMin: Math.round(age/60e3) });
      child.kill('SIGKILL'); // exit handler auto-restart karega
    }
  } catch (e) { console.error('[supervisor] watchdog error (chalu hai):', e.message); }
}, 60e3);

// Health endpoint: Muse hourly check / uptime monitor ke liye.
// GET http://localhost:8787/health -> 200 {state:ok,...} | 503 hang/down
const PORT = +(process.env.WATCHER_HEALTH_PORT || 8787);
createServer((req, res) => {
  let hbAgeSec = null, status = null;
  try { const hb = JSON.parse(readFileSync(HEARTBEAT,'utf8'));
    hbAgeSec = Math.round((Date.now()-Date.parse(hb.at))/1000); } catch {}
  try { status = JSON.parse(readFileSync(path.join(ROOT,'watcher','state','status.json'),'utf8')); } catch {}
  const alive = hbAgeSec !== null && hbAgeSec < 600 && child && child.exitCode === null;
  res.writeHead(alive ? 200 : 503, { 'content-type':'application/json' });
  res.end(JSON.stringify({ state: alive ? (status?.state || 'ok') : 'down',
    heartbeatAgeSec: hbAgeSec, restarts, status }));
}).listen(PORT, () => console.log(`[supervisor] health endpoint http://localhost:${PORT}/health`));
