# Flowra Watcher — standalone, zero Muse credits

Boss architecture as code: **664 watchers**, har watcher ek hi direction
(platform × topic × region × language), sab connected ek **fast dedupe
worker** se jo warehouse ka single writer hai. Plain Node ≥18, zero deps,
koi LLM/Muse call nahi — server ya GitHub Actions par khud chalta hai.

## Watchers (664)
| Direction | Count | Source |
|---|---|---|
| YouTube search (topic×language) | 144 | Official Data API `search.list`, rotation, ≤90/day budget |
| YouTube mostPopular (region×category) | 120 | Official `videos.list?chart=mostPopular`, 1 unit/call |
| YouTube channel RSS | 88 | Official uploads feed, free, no key; metrics API se |
| Instagram verify (topic×language) | 144 | Candidate inbox + oEmbed verify (discovery Meta approval ke baad) |
| Facebook verify (topic×language) | 96 | Candidate inbox + oEmbed verify (discovery Meta approval ke baad) |
| Growth recheck (platform×topic) | 72 | 15–30 min baad metrics dobara, velocity/acceleration |

## Boss checklist — code me (`quality.mjs`)
Trending status, views/likes/comments + 15–30 min growth, published date/
freshness (trending ≤7d, viral ≤14d), original creator + original link,
duplicate check (code+URL+title hash), embed verification (official oEmbed),
no download/rehost, fake-engagement spike flag, missing metrics = `null`
(kabhi zero nahi), news reels banned, ek observation se viral declare nahi.
Labels: **TRENDING / VIRAL / BREAKOUT** sirf evidence par.

## Chalana
```bash
node watcher/test.mjs                 # offline tests
node watcher/run.mjs --list           # 664 directions
YOUTUBE_API_KEY=... node watcher/run.mjs --once          # ek rotation
WATCHER_PUSH=1 node watcher/run.mjs --once               # + catalog-only push (health 200 check ke baad, main kabhi nahi)
node watcher/run.mjs --daemon         # server par lagatar, hourly rotation
```
Scheduler: `github-actions.yml` (free, recommended) ya `crontab.example`.
State `watcher/state/` me: quota budget, metric snapshots, run log,
candidate inbox (`candidates.jsonl` — Meta Graph/creator partnership se
authorised candidates yahan aayenge), YouTube warehouse log.
Live YT ingest server par pehle se hai (mainEngine + `YOUTUBE_API_KEY`);
IG/FB accepted items seed files → catalog repo → server 2-min poll ingest.

## Kabhi band nahi (24/7)
- **Supervisor + watchdog** (`supervisor.mjs`): daemon crash/hang ho toh
  auto-restart (heartbeat 10 min stale = hang), crash-loop backoff.
- **Daemon infinite loop**: run fail ho toh exponential backoff, phir chalu;
  `uncaughtException/unhandledRejection` process ko nahi girate.
- **Watcher isolation**: ek watcher fail/hang (90s timeout) = sirf wohi
  rukta hai, baaki 663 chalu. Source calls: retry ×3 backoff+jitter
  (network/5xx/429), quota/auth 4xx par turant fail.
- **systemd** (`flowra-watcher.service`): `Restart=always`, reboot par
  khud chalu. GitHub Actions option me schedule hi restart hai.
- Chalana: `node watcher/supervisor.mjs` (recommended entry point).

## Alert: kuch hua toh Muse ko notification
- `watcher/state/status.json` — har run ke baad latest haal
  (`ok/degraded/down/restarting`, accepted, errors, warehouse, budget).
  **Muse hourly check yahi file padhe** (ya health endpoint).
- `watcher/state/alerts.jsonl` — har failure event: `run_failed`,
  `watcher_crashed_auto_restart`, `watcher_hang_heartbeat_stale`,
  `quota_budget_exhausted`.
- `WATCHER_ALERT_WEBHOOK=<url>` env set ho toh alert POST bhi hota hai
  (retry ×3) — kisi bhi webhook/notification service se jod sakte ho.
- Health endpoint: `GET http://localhost:8787/health`
  (`WATCHER_HEALTH_PORT` se badlo) — 200 zinda, 503 hang/down,
  body me heartbeat age + restarts + status.

## Honest volume
Quota hi ceiling hai: search 90/day × 50 = 4,500 candidates/day max,
mostPopular overlap-heavy. Dedupe+quality gate ke baad realistic
**~300–1,500 accepted/day YouTube se** (shuru me zyada, warehouse bharne
par duplicates badhenge), matlab **~15–60/hour average**, peak runs me
zyada. IG/FB discovery Meta App Review bina server-side official route se
**zero** hai — woh watchers abhi verify/recheck karte hain, scrape/bypass
nahi. 5,000/hour quality-verified is system se bhi nahi hoga; koi bhi
standalone system official quota se upar nahi ja sakta.

## LIVE STATUS 2026-12-28 (alag server)
Watcher code flowra-catalog repo me live hai (`watcher/` + config.json):
664 watchers, 24 parallel, priority order, circuit breaker, dedupe worker,
account-based IG hashtag top_media (@flowra.feed, META_ACCESS_TOKEN +
IG_USER_ID env), YT official API, 30-min schedule workflow ready
(`watcher/github-actions.yml`).
**Ek step bacha hai:** GitHub token me `workflow` scope nahi hai, isliye
`.github/workflows/flowra-watcher.yml` API se nahi bana (404). Boss/parent
ko GitHub UI me ek baar file banana hai (content = watcher/github-actions.yml)
ya gh auth ko workflow scope dena hai. Uske baad schedule khud 24/7 chalega,
catalog-only commit, app server pe zero load, Muse credits zero.
Secrets chahie (repo Settings > Secrets): YOUTUBE_API_KEY (orkestr wala hi),
META_ACCESS_TOKEN + IG_USER_ID (company account, Meta approval ke saath).
Bina secrets run hoga par accepted ~0 (RSS metrics nahi deta) — honest.
