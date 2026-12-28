// Boss checklist as code. Strict: har discovered content warehouse me NAHI.
// Missing metrics = null, kabhi zero nahi. Ek observation se viral declare nahi.
export const GATE = {
  maxAgeDaysTrending: 7, maxAgeDaysViral: 14,
  minLikesIgFb: 1500, minCommentsIgFb: 4,
  minViewsYt: 50000, minLikesYt: 1000,
  breakoutViewsPerHour: 20000, viralViewsPerHour: 100000,
  fakeSpikeRatio: 50, // views jump >50x in one interval + likes/views <0.1% => flag
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function inspect(item, now = Date.now()) {
  const reasons = [];
  if (!item.url || !/^https:\/\//.test(item.url)) reasons.push('no_original_link');
  if (!item.creatorName && !item.username && !item.creatorHandle) reasons.push('no_original_creator');
  const pub = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
  const ageDays = Number.isFinite(pub) ? (now - pub) / 864e5 : null;
  if (ageDays === null) reasons.push('published_date_unknown');
  else if (ageDays > GATE.maxAgeDaysViral) reasons.push('too_old_not_fresh');
  if (item.category === 'news' && item.kind === 'reel') reasons.push('news_reel_banned');
  const views = num(item.views), likes = num(item.likes), comments = num(item.comments);
  if (item.platform === 'youtube') {
    if (views !== null && views < GATE.minViewsYt && !item.trendingEvidence) reasons.push('views_below_gate');
  } else if (item.platform === 'instagram' || item.platform === 'facebook') {
    if (likes !== null && likes < GATE.minLikesIgFb) reasons.push('likes_below_gate');
    if (comments !== null && comments < GATE.minCommentsIgFb) reasons.push('comments_below_gate');
    if (likes === null && comments === null && !item.trendingEvidence) reasons.push('no_metric_evidence');
  }
  if (item.embedVerified === false) reasons.push('embed_not_working');
  if (item.privateOrRestricted) reasons.push('private_or_login_wall');
  return { pass: reasons.length === 0, reasons, ageDays,
           metrics: { views, likes, comments, shares: num(item.shares) } };
}

// Growth from two timestamped observations (15-30 min apart target).
export function growth(prev, curr) {
  if (!prev || !curr) return null;
  const hours = (curr.at - prev.at) / 36e5;
  if (hours <= 0) return null;
  const d = (a,b) => (num(a)!==null && num(b)!==null ? b - a : null);
  const dv = d(prev.views, curr.views), dl = d(prev.likes, curr.likes), dc = d(prev.comments, curr.comments);
  const fakeSuspect = dv !== null && prev.views > 0 && curr.views / prev.views > GATE.fakeSpikeRatio
    && num(curr.likes) !== null && curr.views > 0 && curr.likes / curr.views < 0.001;
  return { hours, viewsPerHour: dv===null?null:dv/hours, likesPerHour: dl===null?null:dl/hours,
           commentsPerHour: dc===null?null:dc/hours, fakeSuspect: !!fakeSuspect };
}

// TRENDING = platform popular + real engagement. VIRAL = sustained high
// growth. BREAKOUT = naya + age ke hisaab se unusually fast growth.
export function classify(item, g, ageDays) {
  if (g?.fakeSuspect) return { label:null, flag:'fake_engagement_suspect' };
  const vph = g?.viewsPerHour ?? null;
  if (vph !== null && vph >= GATE.viralViewsPerHour) return { label:'VIRAL' };
  if (vph !== null && vph >= GATE.breakoutViewsPerHour && ageDays !== null && ageDays <= 3) return { label:'BREAKOUT' };
  if (item.trendingEvidence || vph !== null) return { label:'TRENDING' };
  return { label:null, flag:'needs_growth_recheck' }; // ek observation kaafi nahi
}
