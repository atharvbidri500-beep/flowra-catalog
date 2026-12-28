// 500+ watcher directions: platform x topic x region x language.
// Each watcher = one scheduled job with ONE direction only (Boss rule).
// Watchers never write the warehouse directly; all candidates go to the
// shared dedupe worker (dedupe.mjs) which is the single writer.
export const TOPICS = ['comedy','memes','dance','cricket','fashion','tech','animals','food','motivation','festivals','music','film','gaming','travel','fitness','family','regional','devotional','education','business','automobile','nature','sports','viral'];
export const LANGUAGES = [
  { code:'hi', label:'Hindi', query:'hindi' }, { code:'mr', label:'Marathi', query:'marathi' },
  { code:'pa', label:'Punjabi', query:'punjabi' }, { code:'ta', label:'Tamil', query:'tamil' },
  { code:'te', label:'Telugu', query:'telugu' }, { code:'bn', label:'Bengali', query:'bengali' },
  { code:'en', label:'English', query:'' },
];
export const REGIONS = ['IN','US','GB','AE','PK','BD','NP','LK','SG','AU','CA','ID'];
// YouTube videoCategoryId (official)
export const YT_CATEGORIES = { film:1, automobile:2, music:10, animals:15, sports:17, gaming:20, comedy:23, entertainment:24, news:25, education:27, tech:28 };

export function buildDirections(channelSources = []) {
  const dirs = []; let n = 0;
  const add = (d) => dirs.push({ id:`w${String(++n).padStart(3,'0')}`, minuteOffset: n % 60, ...d });
  // YouTube search watchers: topic x language (search.list, quota-capped rotation)
  for (const topic of TOPICS) for (const lang of LANGUAGES.slice(0,6))
    add({ platform:'youtube', kind:'yt-search', topic, language:lang.code, region:'IN',
          query:`${topic} ${lang.query} shorts`.trim(), quotaClass:'search' });
  // YouTube mostPopular watchers: region x category (videos.list chart, 1 unit)
  for (const region of REGIONS) for (const [topic,cat] of Object.entries(YT_CATEGORIES))
    if (topic !== 'news') add({ platform:'youtube', kind:'yt-mostpopular', topic, language:null, region, categoryId:cat, quotaClass:'units' });
  // YouTube channel RSS watchers: one per curated channel (free, no key)
  for (const ch of channelSources)
    add({ platform:'youtube', kind:'yt-channel-rss', topic:ch.category||'viral', language:null, region:'IN',
          channelId:ch.channelId||ch.id||null, channel:ch.name||ch.channel||null, quotaClass:'free' });
  // Instagram / Facebook watchers: topic x language. NOTE (honest): Meta gives
  // no public discovery API without App Review, so these watchers verify
  // candidates from the shared inbox (candidates.jsonl) + oEmbed-verify and
  // growth-recheck existing warehouse items in their direction. They do NOT
  // scrape and do NOT bypass login walls.
  for (const topic of TOPICS) for (const lang of LANGUAGES.slice(0,6))
    add({ platform:'instagram', kind:'meta-verify', topic, language:lang.code, region:'IN', quotaClass:'free' });
  for (const topic of TOPICS) for (const lang of LANGUAGES.slice(0,4))
    add({ platform:'facebook', kind:'meta-verify', topic, language:lang.code, region:'IN', quotaClass:'free' });
  // Growth-recheck watchers: re-observe metrics 15-30 min after first sighting
  for (const platform of ['youtube','instagram','facebook'])
    for (const topic of TOPICS)
      add({ platform, kind:'growth-recheck', topic, language:null, region:'IN', quotaClass:'units' });
  return dirs;
}
