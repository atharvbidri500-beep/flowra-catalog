// Official/free sources only. No scraping, no login-wall bypass, no
// download/rehost — sirf original link + metrics + embed verification.
// Retry with exponential backoff + jitter: network/5xx/429 par 3 try,
// 4xx (quota/auth) par turant fail — watcher fail hoga, system nahi.
const j = async (url, opts={}) => {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000),
        headers: { 'user-agent':'FlowraWatcher/1.0 (+https://flowra.nx.kg)', ...(opts.headers||{}) } });
      if (r.ok) return r;
      if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(`HTTP ${r.status} ${String(url).split('?')[0]}`), { noRetry:true });
      last = new Error(`HTTP ${r.status}`);
    } catch (e) { if (e.noRetry) throw e; last = e; }
    await new Promise(res => setTimeout(res, 1000 * 2**attempt + Math.random()*500));
  }
  throw last;
};
const isoDur = (s='') => { const m=s.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/); return m? (+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0) : null; };
const ytItem = (v, dir, evidence) => ({
  platform:'youtube', kind: (isoDur(v.contentDetails?.duration) ?? 999) <= 60 ? 'reel' : 'video',
  url:`https://www.youtube.com/watch?v=${v.id}`, code:v.id, title:v.snippet?.title||'',
  creatorName:v.snippet?.channelTitle||null, category:dir.topic,
  views: v.statistics?.viewCount!=null ? +v.statistics.viewCount : null,
  likes: v.statistics?.likeCount!=null ? +v.statistics.likeCount : null,
  comments: v.statistics?.commentCount!=null ? +v.statistics.commentCount : null,
  shares:null, publishedAt:v.snippet?.publishedAt||null, trendingEvidence:!!evidence,
  embedVerified: v.status ? v.status.embeddable !== false : null,
});

export class YoutubeSource {
  constructor(apiKey, budget) { this.key = apiKey; this.budget = budget; }
  async api(path, params, cost) {
    if (!this.key) throw new Error('YOUTUBE_API_KEY not set');
    this.budget.spend(cost); // throws when daily quota budget exhausted
    const u = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
    for (const [k,v] of Object.entries({ ...params, key:this.key })) u.searchParams.set(k,v);
    return (await j(u)).json();
  }
  async mostPopular(dir) { // 1 unit/call
    const d = await this.api('videos', { part:'snippet,statistics,contentDetails,status',
      chart:'mostPopular', regionCode:dir.region, videoCategoryId:dir.categoryId, maxResults:50 }, { units:1 });
    return (d.items||[]).map(v => ytItem(v, dir, true));
  }
  async search(dir) { // search bucket: 100 calls/day hard cap in budget
    const after = new Date(Date.now() - 7*864e5).toISOString();
    const d = await this.api('search', { part:'snippet', q:dir.query, type:'video', order:'viewCount',
      regionCode:'IN', relevanceLanguage:dir.language||'hi', publishedAfter:after, maxResults:50 }, { search:1 });
    const ids = (d.items||[]).map(i=>i.id?.videoId).filter(Boolean);
    if (!ids.length) return [];
    const v = await this.api('videos', { part:'snippet,statistics,contentDetails,status', id:ids.join(',') }, { units:1 });
    return (v.items||[]).map(x => ytItem(x, dir, false));
  }
  async stats(ids) { // growth recheck, 1 unit per 50
    const out = [];
    for (let i=0;i<ids.length;i+=50) {
      const v = await this.api('videos', { part:'statistics', id:ids.slice(i,i+50).join(',') }, { units:1 });
      for (const x of v.items||[]) out.push({ code:x.id, at:Date.now(),
        views:x.statistics?.viewCount!=null?+x.statistics.viewCount:null,
        likes:x.statistics?.likeCount!=null?+x.statistics.likeCount:null,
        comments:x.statistics?.commentCount!=null?+x.statistics.commentCount:null, shares:null });
    }
    return out;
  }
  async channelRss(dir) { // free, no key: official uploads feed
    if (!dir.channelId) return [];
    const xml = await (await j(`https://www.youtube.com/feeds/videos.xml?channel_id=${dir.channelId}`)).text();
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(m => {
      const g = (re) => m[1].match(re)?.[1] || null;
      const id = g(/<yt:videoId>([\w-]+)</);
      return { platform:'youtube', kind:'video', url:`https://www.youtube.com/watch?v=${id}`, code:id,
        title:g(/<title>([^<]+)</)||'', creatorName:g(/<name>([^<]+)</)||dir.channel,
        category:dir.topic, views:null, likes:null, comments:null, shares:null,
        publishedAt:g(/<published>([^<]+)</), trendingEvidence:false, embedVerified:null };
    }).filter(x=>x.code);
  }
}

// Embed verification via official oEmbed. YT oEmbed is public; IG/FB oEmbed
// needs META_OEMBED_TOKEN (app token) — without it: null (unknown), never guess.
export async function verifyEmbed(item, metaToken) {
  try {
    if (item.platform === 'youtube')
      await j(`https://www.youtube.com/oembed?url=${encodeURIComponent(item.url)}&format=json`);
    else if (metaToken)
      await j(`https://graph.facebook.com/v21.0/${item.platform==='instagram'?'instagram_oembed':'oembed_post'}?url=${encodeURIComponent(item.url)}&access_token=${metaToken}`);
    else return null;
    return true;
  } catch { return false; }
}

// Account-based IG/FB trend checking (Boss order 2026-12-28: "mere account
// se trends check karo fir link se IG/FB player se dikhao").
// Official Graph API only, company accounts: IG @flowra.feed (Business/
// Creator, linked to FB Page), FB Page facebook.com/trivenra.
// Env: META_ACCESS_TOKEN (long-lived user/page token, company account),
//      IG_USER_ID (IG business account id of @flowra.feed),
//      FB_PAGE_ID (default known Page id below).
// IG hashtag top_media = platform's own trending-by-hashtag surface, seen
// through OUR account; items carry original permalink -> app plays via
// official IG/FB embed player. No scraping, no login-wall bypass, no
// download/rehost. Without token/App Review this throws a clear error and
// the watcher is isolated (baaki watchers chalu rehte hain).
// Official limit: max 30 unique hashtags per IG account per rolling 7 days
// — budget enforced in run.mjs (state/meta-budget.json).
export class MetaAccountSource {
  constructor(token, igUserId, fbPageId) {
    this.token = token || ''; this.igUserId = igUserId || '';
    this.fbPageId = fbPageId || '61597655322027'; // Flowra FB Page
    this.hashtagIds = new Map();
  }
  get configured() { return !!(this.token && this.igUserId); }
  async graph(path, params = {}) {
    if (!this.token) throw new Error('META_ACCESS_TOKEN not set (company account token chahie)');
    const u = new URL(`https://graph.facebook.com/v21.0/${path}`);
    for (const [k, v] of Object.entries({ ...params, access_token: this.token })) u.searchParams.set(k, v);
    return (await j(u)).json();
  }
  hashtagFor(dir) {
    const lang = { hi:'hindi', mr:'marathi', pa:'punjabi', ta:'tamil', te:'telugu', bn:'bengali' }[dir.language] || '';
    return `${lang}${dir.topic}reels`.replace(/[^a-z0-9]/g, '');
  }
  async igHashtagTop(dir) { // trending reels for topic x language, via our account
    if (!this.igUserId) throw new Error('IG_USER_ID not set (@flowra.feed business id chahie)');
    const tag = this.hashtagFor(dir);
    if (!this.hashtagIds.has(tag)) {
      const s = await this.graph('ig_hashtag_search', { user_id: this.igUserId, q: tag });
      const id = s.data?.[0]?.id;
      if (!id) return [];
      this.hashtagIds.set(tag, id);
    }
    const d = await this.graph(`${this.hashtagIds.get(tag)}/top_media`, {
      user_id: this.igUserId,
      fields: 'id,permalink,media_type,media_product_type,caption,like_count,comments_count,timestamp,username',
      limit: 50 });
    return (d.data || []).filter(m => m.permalink).map(m => ({
      platform: 'instagram',
      kind: m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'reel' : 'post',
      url: m.permalink, code: (m.permalink.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/) || [])[1] || m.id,
      title: (m.caption || '').slice(0, 200), creatorName: m.username || null,
      username: m.username || null, category: dir.topic,
      views: null, // Graph hashtag media has no views -> null, kabhi guess nahi
      likes: m.like_count != null ? +m.like_count : null,
      comments: m.comments_count != null ? +m.comments_count : null,
      shares: null, publishedAt: m.timestamp || null,
      trendingEvidence: true, // IG top_media = platform-ranked top for hashtag
      embedVerified: null }));
  }
  async igBusinessDiscovery(username, topic) { // creator ke recent media, official
    if (!this.igUserId) throw new Error('IG_USER_ID not set');
    const d = await this.graph(this.igUserId, {
      fields: `business_discovery.username(${username}){username,media.limit(25){id,permalink,media_type,media_product_type,caption,like_count,comments_count,timestamp}}` });
    const media = d.business_discovery?.media?.data || [];
    return media.filter(m => m.permalink).map(m => ({
      platform: 'instagram', kind: m.media_product_type === 'REELS' ? 'reel' : 'post',
      url: m.permalink, code: (m.permalink.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/) || [])[1] || m.id,
      title: (m.caption || '').slice(0, 200), creatorName: username, username,
      category: topic || 'viral', views: null,
      likes: m.like_count != null ? +m.like_count : null,
      comments: m.comments_count != null ? +m.comments_count : null,
      shares: null, publishedAt: m.timestamp || null,
      trendingEvidence: false, embedVerified: null }));
  }
  // FB honest limit: Graph API has NO public trending/reels discovery for
  // other Pages (Page Public Content Access + App Review ke baad bhi sirf
  // approved Pages). FB watchers isliye candidate inbox + oEmbed verify +
  // growth recheck karte hain; discovery ka jhootha daava nahi.
  async fbPageInfo() {
    return this.graph(this.fbPageId, { fields: 'id,name,username,fan_count' });
  }
}
