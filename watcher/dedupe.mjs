// Fast duplicate worker: sab watchers connected isi se. Single writer —
// watchers candidates bhejte hain, sirf ye worker warehouse files likhta hai.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const codeOf = (url='') => {
  const m = url.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/) || url.match(/facebook\.com\/reel\/(\d+)/)
    || url.match(/[?&]v=([\w-]{6,})/) || url.match(/youtu\.be\/([\w-]{6,})/) || url.match(/shorts\/([\w-]{6,})/);
  return m ? m[1] : null;
};
export const titleHash = (t='') => createHash('sha1')
  .update(t.toLowerCase().replace(/[^\p{L}\p{N} ]/gu,'').replace(/\s+/g,' ').trim()).digest('hex').slice(0,16);

export class DedupeWorker {
  constructor(seedDir) {
    this.seedDir = seedDir; this.codes = new Set(); this.titles = new Set(); this.urls = new Set();
    this.files = {};
    for (const [name, key] of [['instagram_reels','reels'],['facebook_reels','reels'],['social_posts','posts']]) {
      const p = `${seedDir}/${name}.json`;
      const data = existsSync(p) ? JSON.parse(readFileSync(p,'utf8')) : { [key]: [] };
      this.files[name] = { path:p, data, key };
      for (const it of data[key] || []) {
        if (it.code) this.codes.add(it.code);
        if (it.url) { this.urls.add(it.url.split('?')[0]); const c = codeOf(it.url); if (c) this.codes.add(c); }
        if (it.title) this.titles.add(titleHash(it.title));
      }
    }
    this.stats = { seen:0, duplicates:0, accepted:0 };
  }
  isDuplicate(item) {
    const code = item.code || codeOf(item.url||'');
    if (code && this.codes.has(code)) return true;
    if (item.url && this.urls.has(item.url.split('?')[0])) return true;
    if (item.title && this.titles.has(titleHash(item.title))) return true;
    return false;
  }
  // Returns true if accepted into warehouse (in-memory; call flush()).
  offer(item) {
    this.stats.seen++;
    if (this.isDuplicate(item)) { this.stats.duplicates++; return false; }
    const code = item.code || codeOf(item.url||'');
    if (code) this.codes.add(code);
    if (item.url) this.urls.add(item.url.split('?')[0]);
    if (item.title) this.titles.add(titleHash(item.title));
    if (item.platform === 'youtube') {
      // Live YT ingest already runs server-side (mainEngine + YOUTUBE_API_KEY);
      // watcher YT finds are warehoused here for seed/audit, never fake-pushed.
      (this.yt ||= []).push(item); this.stats.accepted++; return true;
    }
    let f;
    if (item.platform === 'instagram') f = this.files.instagram_reels;
    else if (item.platform === 'facebook') f = this.files.facebook_reels;
    else f = this.files.social_posts;
    if (item.platform === 'instagram' || item.platform === 'facebook') {
      f.data.reels.push({ url:item.url, code, category:item.category||'viral',
        likes:item.likes ?? null, comments:item.comments ?? null,
        publishedAt:item.publishedAt||null, creatorName:item.creatorName||null,
        username:item.username ?? null, watcherLabel:item.label||null });
    } else {
      f.data.posts.push({ platform:item.platform, url:item.url, title:item.title||'',
        creatorHandle:item.creatorHandle||item.creatorName||null, category:item.category||'viral',
        publishedAt:item.publishedAt||null, watcherLabel:item.label||null });
    }
    this.stats.accepted++;
    return true;
  }
  flush() {
    for (const f of Object.values(this.files)) {
      if (f.data.harvestedAt !== undefined) f.data.harvestedAt = new Date().toISOString();
      writeFileSync(f.path, JSON.stringify(f.data, null, 1));
    }
  }
  counts() { return Object.fromEntries(Object.entries(this.files).map(([k,f])=>[k,(f.data[f.key]||[]).length])); }
}
