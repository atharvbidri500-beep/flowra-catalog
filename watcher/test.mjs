// node watcher/test.mjs — offline tests, no network, no Muse.
import assert from 'node:assert';
import { buildDirections } from './directions.mjs';
import { inspect, growth, classify } from './quality.mjs';
import { DedupeWorker, codeOf } from './dedupe.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const dirs = buildDirections(Array.from({length:88},(_,i)=>({channelId:'UC'+i,name:'ch'+i})));
assert.ok(dirs.length >= 500, `watchers ${dirs.length} >= 500`);
assert.equal(new Set(dirs.map(d=>d.id)).size, dirs.length, 'unique watcher ids');
console.log('watchers:', dirs.length);

const now = Date.now();
const good = { platform:'instagram', kind:'reel', url:'https://www.instagram.com/reel/ABC123/', code:'ABC123',
  creatorName:'Real Creator', username:'real.creator', category:'comedy', likes:50000, comments:300,
  views:null, publishedAt:new Date(now-864e5).toISOString(), trendingEvidence:true, embedVerified:true };
assert.equal(inspect(good, now).pass, true);
assert.equal(inspect({...good, likes:100}, now).pass, false, 'likes gate');
assert.equal(inspect({...good, publishedAt:new Date(now-30*864e5).toISOString()}, now).pass, false, 'freshness');
assert.equal(inspect({...good, category:'news'}, now).pass, false, 'news reel banned');
assert.equal(inspect({...good, likes:null, comments:null, trendingEvidence:false}, now).pass, false, 'missing metrics != evidence');
assert.equal(inspect(good, now).metrics.views, null, 'missing views stay null, not zero');

const g = growth({at:now-30*60e3,views:100000,likes:5000,comments:100},
                 {at:now,views:160000,likes:8000,comments:200});
assert.equal(Math.round(g.viewsPerHour), 120000);
assert.equal(classify(good, g, 1).label, 'VIRAL');
assert.equal(classify(good, null, 1).label, 'TRENDING'); // trendingEvidence
assert.equal(classify({...good,trendingEvidence:false}, null, 1).label, null, 'one observation != viral');
const fake = growth({at:now-30*60e3,views:1000,likes:10,comments:0},{at:now,views:200000,likes:50,comments:1});
assert.equal(fake.fakeSuspect, true); assert.equal(classify(good, fake, 1).label, null);

const tmp = mkdtempSync(path.join(os.tmpdir(),'watcher-'));
writeFileSync(path.join(tmp,'instagram_reels.json'), JSON.stringify({harvestedAt:'',reels:[{url:good.url,code:'ABC123'}]}));
writeFileSync(path.join(tmp,'facebook_reels.json'), JSON.stringify({harvestedAt:'',reels:[]}));
writeFileSync(path.join(tmp,'social_posts.json'), JSON.stringify({posts:[]}));
const dw = new DedupeWorker(tmp);
assert.equal(dw.offer(good), false, 'duplicate code rejected by worker');
assert.equal(dw.offer({...good, code:'XYZ789', url:'https://www.instagram.com/reel/XYZ789/'}), true);
assert.equal(codeOf('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
console.log('ALL TESTS PASS');
