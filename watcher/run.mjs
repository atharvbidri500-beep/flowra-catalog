#!/usr/bin/env node
// Flowra Watcher — standalone, zero Muse credits. Plain Node >=18, no deps.
//   node watcher/run.mjs --once [--dry-run] [--offline] [--max-watchers N]
//   node watcher/run.mjs --daemon            (har minute due watchers chalata hai)
// Env: YOUTUBE_API_KEY (official), META_OEMBED_TOKEN (optional),
//      WATCHER_PUSH=1 => catalog-only push after run (never main).
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildDirections } from './directions.mjs';
import { inspect, growth, classify } from './quality.mjs';
import { DedupeWorker } from './dedupe.mjs';
import { YoutubeSource, MetaAccountSource, verifyEmbed } from './sources.mjs';
import { alert, writeStatus } from './alerts.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STATE = path.join(ROOT, 'watcher', 'state'); mkdirSync(STATE, { recursive:true });
const args = process.argv.slice(2);
const opt = (n, d=null) => { const i=args.indexOf(n); return i>=0 ? (args[i+1] ?? true) : d; };
const DRY = args.includes('--dry-run'), OFFLINE = args.includes('--offline');
const CONFIG = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'config.json'),'utf8'));

// Daily quota budget (Pacific reset approx by UTC date): search <=90/day,
// units <=9000/day — official free quota ke andar, kabhi over nahi.
class Budget {
  constructor() { this.file = path.join(STATE,'budget.json');
    this.s = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : {};
    const today = new Date().toISOString().slice(0,10);
    if (this.s.day !== today) this.s = { day:today, search:0, units:0, rotation:0 }; }
  spend({ search=0, units=0 }) {
    if (this.s.search + search > 90) throw new Error('search_budget_exhausted_today');
    if (this.s.units + units > 9000) throw new Error('units_budget_exhausted_today');
    this.s.search += search; this.s.units += units; }
  save() { writeFileSync(this.file, JSON.stringify(this.s)); }
}

// Kabhi band nahi: koi bhi error process ko nahi gira sakta.
process.on('uncaughtException', e => console.error('[watcher] uncaught (chalu hai):', e?.message || e));
process.on('unhandledRejection', e => console.error('[watcher] unhandled (chalu hai):', e?.message || e));
const heartbeat = () => { try { writeFileSync(path.join(STATE,'heartbeat.json'),
  JSON.stringify({ at:new Date().toISOString(), pid:process.pid })); } catch {} };
// Watcher isolation: ek watcher hang/fail = sirf wohi rukta hai, baaki chalu.
const withTimeout = (p, ms=90000) => Promise.race([p,
  new Promise((_,rej)=>setTimeout(()=>rej(new Error('watcher_timeout')), ms))]);

const loadJson = (p, d) => existsSync(p) ? JSON.parse(readFileSync(p,'utf8')) : d;
const SEED_DIR = process.env.WATCHER_SEED_DIR || path.join(ROOT,'server/seed');
const channels = loadJson(process.env.WATCHER_CHANNEL_SOURCES || path.join(SEED_DIR,'channel_sources.json'), {channels:[]}).channels || [];
const directions = buildDirections(channels);

async function runOnce() {
  const budget = new Budget();
  const dedupe = new DedupeWorker(SEED_DIR);
  const yt = new YoutubeSource(process.env.YOUTUBE_API_KEY || '', budget);
  const meta = new MetaAccountSource(process.env.META_ACCESS_TOKEN || '',
    process.env.IG_USER_ID || '', process.env.FB_PAGE_ID || '');
  // IG official limit: 30 unique hashtags / account / rolling 7 days.
  const metaBudgetFile = path.join(STATE,'meta-budget.json');
  const metaBudget = loadJson(metaBudgetFile, { hashtags:{} });
  const hashtagAllowed = (tag) => {
    const cutoff = Date.now() - 7*864e5;
    for (const [t,at] of Object.entries(metaBudget.hashtags)) if (at < cutoff) delete metaBudget.hashtags[t];
    if (metaBudget.hashtags[tag]) return true;
    if (Object.keys(metaBudget.hashtags).length >= 30) return false;
    metaBudget.hashtags[tag] = Date.now(); return true;
  };
  const snapshots = loadJson(path.join(STATE,'snapshots.json'), {}); // code -> [obs]
  const report = { at:new Date().toISOString(), watchersTotal:directions.length, watchersRun:0,
    candidates:0, accepted:0, duplicates:0, rejected:{}, labels:{}, errors:{} };
  const maxW = +(opt('--max-watchers', 500));
  // Rotation: har run agle watchers, taaki quota sab directions me bante.
  const start = (budget.s.rotation || 0) % directions.length;
  const prio = (d) => { const k = d.kind==='meta-verify' ? `meta-verify-${d.platform}` : d.kind;
    const i = CONFIG.priority.indexOf(k); return i<0 ? 99 : i; };
  const due = [...directions.slice(start), ...directions.slice(0,start)].slice(0, maxW)
    .sort((a,b) => prio(a)-prio(b)); // smart: sabse zyada trending-value wale pehle
  const circuitFile = path.join(STATE,'circuit.json');
  const circuit = loadJson(circuitFile, {}); // dirId -> {fails, until}
  budget.s.rotation = start + due.length;

  const consider = async (item) => {
    report.candidates++;
    const snap = { at:Date.now(), views:item.views??null, likes:item.likes??null,
                   comments:item.comments??null, shares:item.shares??null };
    const prev = (snapshots[item.code] || []).at(-1);
    const g = growth(prev, snap);
    (snapshots[item.code] ||= []).push(snap);
    if (snapshots[item.code].length > 24) snapshots[item.code] = snapshots[item.code].slice(-24);
    const gate = inspect(item);
    if (!gate.pass) { for (const r of gate.reasons) report.rejected[r]=(report.rejected[r]||0)+1; return; }
    if (item.embedVerified === null && !OFFLINE)
      item.embedVerified = await verifyEmbed(item, process.env.META_OEMBED_TOKEN || '');
    if (item.embedVerified === false) { report.rejected.embed_not_working=(report.rejected.embed_not_working||0)+1; return; }
    const { label, flag } = classify(item, g, gate.ageDays);
    if (!label) { report.rejected[flag||'unclassified']=(report.rejected[flag||'unclassified']||0)+1; return; }
    item.label = label; item.growth = g; // evidence warehouse ke saath
    if (dedupe.offer(item)) { report.accepted++; report.labels[label]=(report.labels[label]||0)+1; }
    else report.duplicates++;
  };

  // Candidate inbox: koi bhi authorised source (Meta approval ke baad Graph
  // API, creator partnerships) yahan JSONL daale; IG/FB watchers verify karte hain.
  const inbox = path.join(STATE,'candidates.jsonl');
  if (existsSync(inbox)) {
    for (const line of readFileSync(inbox,'utf8').split('\n').filter(Boolean)) {
      try { await consider(JSON.parse(line)); } catch(e){ report.errors.inbox=(report.errors.inbox||0)+1; }
    }
    if (!DRY) writeFileSync(inbox,'');
  }

  const runWatcher = async (dir) => {
    const cb = circuit[dir.id];
    if (cb && cb.until > Date.now()) { report.errors.circuit_open=(report.errors.circuit_open||0)+1; return; }
    report.watchersRun++; heartbeat();
    try {
      let items = [];
      if (dir.kind === 'yt-mostpopular') items = await withTimeout(yt.mostPopular(dir));
      else if (dir.kind === 'yt-search') items = await withTimeout(yt.search(dir));
      else if (dir.kind === 'yt-channel-rss') {
        items = await withTimeout(yt.channelRss(dir));
        const fresh = items.filter(i => !dedupe.isDuplicate(i));
        if (fresh.length && process.env.YOUTUBE_API_KEY) { // metrics sirf API se
          const stats = await yt.stats(fresh.map(i=>i.code));
          for (const s of stats) { const it = fresh.find(i=>i.code===s.code); Object.assign(it, s); }
        }
        items = fresh;
      }
      else if (dir.kind === 'growth-recheck') {
        const codes = Object.entries(snapshots)
          .filter(([,v]) => v.length && Date.now()-v.at(-1).at > 15*60e3 && Date.now()-v.at(-1).at < 6*36e5)
          .map(([c])=>c).slice(0,50);
        if (codes.length && dir.platform==='youtube' && process.env.YOUTUBE_API_KEY)
          for (const s of await yt.stats(codes)) (snapshots[s.code] ||= []).push(s);
        return;
      }
      else if (dir.kind === 'meta-verify' && dir.platform === 'instagram') {
        // Account-based trend check: @flowra.feed account se hashtag top_media.
        if (!meta.configured) { report.errors.meta_account_not_configured=(report.errors.meta_account_not_configured||0)+1; return; }
        if (!hashtagAllowed(meta.hashtagFor(dir))) { report.errors.ig_hashtag_weekly_budget=(report.errors.ig_hashtag_weekly_budget||0)+1; return; }
        items = await withTimeout(meta.igHashtagTop(dir));
      }
      else return; // FB meta-verify: inbox upar process ho gaya (FB discovery API nahi hai)
      for (const item of items) await consider(item);
      delete circuit[dir.id]; // success: circuit reset
    } catch (e) {
      const k = String(e.message||e).slice(0,60); report.errors[k]=(report.errors[k]||0)+1;
      if (!k.includes('budget_exhausted') && !k.includes('not_configured')) {
        const c = circuit[dir.id] = circuit[dir.id] || { fails:0, until:0 };
        c.fails++;
        if (c.fails >= CONFIG.circuitBreaker.failThreshold)
          c.until = Date.now() + Math.min(CONFIG.circuitBreaker.baseBackoffMinutes*2**(c.fails-3),
                                           CONFIG.circuitBreaker.maxBackoffMinutes)*60e3;
      }
    }
  };
  // Max parallelism: 24 watchers ek saath (config), dedupe worker single-writer.
  if (!OFFLINE) {
    const queue = [...due];
    const workers = Array.from({length: Math.min(CONFIG.concurrency, queue.length)}, async () => {
      while (queue.length) await runWatcher(queue.shift());
    });
    await Promise.all(workers);
  }

  report.warehouse = dedupe.counts(); report.ytWarehouse = (dedupe.yt||[]).length;
  report.budget = budget.s;
  if (!DRY) {
    dedupe.flush(); budget.save(); writeFileSync(metaBudgetFile, JSON.stringify(metaBudget)); writeFileSync(circuitFile, JSON.stringify(circuit));
    writeFileSync(path.join(STATE,'snapshots.json'), JSON.stringify(snapshots));
    if (dedupe.yt?.length) appendFileSync(path.join(STATE,'youtube_warehouse.jsonl'),
      dedupe.yt.map(x=>JSON.stringify(x)).join('\n')+'\n');
    appendFileSync(path.join(STATE,'runs.jsonl'), JSON.stringify(report)+'\n');
    if (process.env.WATCHER_PUSH === '1' && report.accepted > 0) {
      const health = await fetch('https://flowra.nx.kg/v1/health').then(r=>r.status).catch(()=>0);
      if (health === 200) execSync(`scripts/push-catalog.sh "watcher: +${report.accepted} verified (catalog only)"`,
        { cwd:ROOT, stdio:'inherit' }); // catalog repo only, main kabhi nahi
      else console.error('health not 200, push skipped');
    }
  }
  writeStatus({ state: Object.keys(report.errors).length ? 'degraded' : 'ok',
    lastRunAt: report.at, accepted: report.accepted, candidates: report.candidates,
    duplicates: report.duplicates, errors: report.errors, warehouse: report.warehouse,
    budget: report.budget, watchersTotal: report.watchersTotal });
  if (report.errors.search_budget_exhausted_today || report.errors.units_budget_exhausted_today)
    await alert('quota_budget_exhausted', { budget: report.budget });
  console.log(JSON.stringify(report, null, 1));
  return report;
}

if (args.includes('--daemon')) {
  console.log(`watcher daemon: ${directions.length} directions, 24/7, kabhi band nahi, no Muse credits`);
  let failures = 0;
  for (;;) { // infinite loop: error aaye toh backoff ke baad phir chalu
    heartbeat();
    try { await runOnce(); failures = 0; }
    catch (e) { failures++; console.error(`[watcher] run fail #${failures} (restart hoga):`, e?.message || e); writeStatus({ state:'down', failures, lastError:String(e?.message||e) }); await alert('run_failed', { failures, error:String(e?.message||e) }); }
    const wait = failures ? Math.min(60e3 * 2**failures, 15*60e3) : 30*60e3; // 30min cycle: growth recheck window
    // wait ke dauraan bhi heartbeat, taaki watchdog galat restart na kare
    for (let t = 0; t < wait; t += 60e3) { heartbeat(); await new Promise(r => setTimeout(r, Math.min(60e3, wait-t))); }
  }
} else if (args.includes('--list')) {
  const by = {}; for (const d of directions) by[`${d.platform}/${d.kind}`]=(by[`${d.platform}/${d.kind}`]||0)+1;
  console.log(JSON.stringify({ total:directions.length, by }, null, 1));
} else await runOnce();
