'use strict';
// Browser-level regression tests. No account, Instagram network, video decoder or userscript manager needed.
// npm install --no-save playwright && npx playwright install chromium
// node --test tests/browser-fixture.cjs
// Set USERSCRIPT and/or CHROMIUM_PATH to use a candidate file or a system Chromium.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const source=fs.readFileSync(process.env.USERSCRIPT || path.join(__dirname,'..','InstaDoomScroller.user.js'),'utf8');
const current='AAA00000001', following='BBB00000002', last='CCC00000003', fourth='DDD00000004', fifth='EEE00000005';
const domain='https://www.instagram.com';
let browser;
before(async()=>{browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:{}),headless:true})});
after(async()=>{await browser?.close()});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function markup(layout, code) {
  const others=[current,following,last].filter(k=>k!==code);
  const isDeck=layout==='deck'||layout==='replay';
  const items=isDeck?[code,...others,...(layout==='replay'?[fourth,fifth]:[])]:[code];
  const cards=items.map(k=>'<article data-code="'+k+'"><a href="/reel/'+k+'/"><video preload="none"></video></a></article>').join('');
  return '<!doctype html><meta charset="UTF-8"><style>*{box-sizing:border-box}html,body{padding:0;margin:0}body{background:black;color:white}main{height:470px}#deck{width:350px;height:470px;overflow-y:'+ (isDeck?'auto':'hidden')+';scroll-snap-type:y mandatory}article,a,video{display:block;width:350px;height:470px;scroll-snap-align:start}button{position:fixed;right:4px;top:10px}#decoy{height:'+(isDeck?'800px':'0')+'}</style><main><div id="deck" tabindex="0">'+cards+'</div>'+(layout==='dead'?'':'<button aria-label="Next reel" id="native">Down</button>')+'</main><div id="decoy"></div><script>window.nativeClicks=0;'+
  'window.media=new Map();function wire(v,k){const m={ended:false,paused:false,duration:12,currentTime:1,readyState:4,currentSrc:"https://media.invalid/"+k+".mp4",seeking:false,played:{length:0,start(){throw new DOMException("No range","IndexSizeError")},end(){throw new DOMException("No range","IndexSizeError")}}};window.media.set(v,m);for(const n of Object.keys(m))Object.defineProperty(v,n,{configurable:true,get(){return m[n]}})};'+
  'for(const v of document.querySelectorAll("video"))wire(v,v.closest("article").dataset.code);'+
  'window.endReel=(index=0)=>{const v=document.querySelectorAll("video")[index];Object.assign(media.get(v),{ended:true,paused:true,currentTime:media.get(v).duration});v.dispatchEvent(new Event("ended"))};'+
  'document.querySelector("#native")?.addEventListener("click",()=>{window.nativeClicks++;'+(layout==='button'?'const a=document.querySelector("article a");a.href="/reel/'+following+'/";a.closest("article").dataset.code="'+following+'";wire(a.querySelector("video"),"'+following+'")':'')+'});</script>';
}
async function run(t,{layout='deck',settings={},route='/reels/'+current+'/',extra='',fixture=null,viewport={width:430,height:500}}={}) {
  const context=await browser.newContext({viewport,serviceWorkers:'block'});t.after(()=>context.close());
  const page=await context.newPage();const docs=[],errors=[];const bad=[];
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(r.request().resourceType()==='document'&&url.origin===domain) {
      docs.push(url.pathname);const code=url.pathname.match(/^\/reels?\/([a-z0-9]+)\//i)?.[1]||current;
      return r.fulfill({contentType:'text/html',body:fixture?fixture(code):markup(layout,code)});
    }
    bad.push(url.host);return r.abort();
  });
  page.on('pageerror',e=>errors.push(String(e)));
  const pre='if(!sessionStorage.getItem("test-seed")){sessionStorage.setItem("test-seed","1");localStorage.setItem("igReelsAutoNext.v8.config",'+JSON.stringify(JSON.stringify({pollMs:250,...settings}))+');}';
  await page.addInitScript({content:pre+'\n'+extra+'\n'+source});
  await page.goto(domain+route);
  if(/^\/reels?\//.test(route))await page.waitForFunction(()=> document.querySelector('video')&&window.media&&[...document.querySelectorAll('div[id]')].some(e=>e.shadowRoot),{},{timeout:4000});
  await pause(450);
  t.after(()=>{assert.deepEqual(errors,[],'uncaught userscript error');assert.deepEqual(bad,[],'no external traffic')});
  return {page,docs};
}
async function assertDeck(page,docs){
 await page.waitForFunction(()=>document.querySelector('#deck').scrollTop>350,{},{timeout:5000});
 await pause(3100);
 const state=await page.evaluate(()=>({top:document.querySelector('#deck').scrollTop,outer:window.scrollY,clicks:window.nativeClicks}));
 assert.ok(state.top<650,'must not skip two cards');assert.equal(state.outer,0,'must not scroll outer window');assert.equal(state.clicks,0,'must not click button after successful scroll');assert.equal(docs.length,1,'must not reload after successful scroll');
}
test('real nested scroller advances once; no native Next click or document reload',async t=>{
 const {page,docs}=await run(t);await page.getByRole('button',{name:/settings$/i}).first().click();await page.getByRole('button',{name:'Next now',exact:true}).click();await assertDeck(page,docs);
});
test('existing v11 URL-first preference uses the new scroll-first path',async t=>{
 const {page,docs}=await run(t,{settings:{nextMode:'url'}});await page.keyboard.press('Alt+n');await assertDeck(page,docs);
});
test('ended visible reel advances once and repeated ended events do not overshoot',async t=>{
 const {page,docs}=await run(t);await page.evaluate(()=>{window.endReel();window.endReel()});await assertDeck(page,docs);
});
test('long playing reel advances; paused long reel remains in place',async t=>{
 const {page,docs}=await run(t);await page.evaluate(()=>{Object.assign(media.get(document.querySelector('video')),{duration:90,currentTime:4,paused:true})});await pause(1100);
 assert.equal(await page.locator('#deck').evaluate(x=>x.scrollTop),0);assert.equal(docs.length,1);
 await page.evaluate(()=>{media.get(document.querySelector('video')).paused=false});await assertDeck(page,docs);
});
test('an open dialog prevents an automatic long skip',async t=>{
 const {page,docs}=await run(t);await page.evaluate(()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.textContent='Comments';d.style='position:fixed;inset:0';document.body.append(d);Object.assign(media.get(document.querySelector('video')),{duration:120,currentTime:5})});
 await pause(1100);assert.equal(await page.locator('#deck').evaluate(x=>x.scrollTop),0);assert.equal(docs.length,1);
});
test('on a non-Reels route Alt+N leaves the page alone',async t=>{
 const {page,docs}=await run(t,{route:'/explore/'});await page.keyboard.press('Alt+n');await pause(700);assert.equal(docs.length,1);assert.equal(await page.locator('#deck').evaluate(x=>x.scrollTop),0);
});
test('native Next button before any document navigation when scrolling is unavailable',async t=>{
 const {page,docs}=await run(t,{layout:'button'});await page.keyboard.press('Alt+n');
 await page.waitForFunction(()=>window.nativeClicks>0,{},{timeout:5500});await pause(3400);
 assert.equal(docs.length,1);assert.equal(await page.evaluate(()=>window.nativeClicks),1);
});
test('a passive ended event on an offscreen reel must not skip the visible reel',async t=>{
 const {page,docs}=await run(t);await page.evaluate(()=>{const deck=document.querySelector('#deck');deck.scrollTo({top:470,behavior:'instant'});window.endReel(0)});
 await pause(1600);assert.equal(docs.length,1);assert.equal(await page.locator('#deck').evaluate(x=>x.scrollTop),470);
});
test('a disabled installation does not advance on an ended event',async t=>{
 const {page,docs}=await run(t,{settings:{enabled:false}});await page.evaluate(()=>window.endReel());await pause(1000);assert.equal(docs.length,1);assert.equal(await page.locator('#deck').evaluate(x=>x.scrollTop),0);
});

async function addFixtureLinks(page){
 await page.evaluate(({good})=>{
  for(const href of ['https://outside.invalid/reel/ZZZ00000000/','/reel/'+good+'/']) {
   const a=document.createElement('a');a.textContent='Rendered Reel';a.href=href;a.style='position:fixed;top:3px;left:1px;height:20px;width:50px';document.querySelector('main').append(a);
  }
 },{good:following});
}
test('Auto uses a rendered same-origin Reel URL only after native Next fails and confirms the destination',async t=>{
 // No scrollable area. The visible native button records an attempt but does not advance this fixture.
 const {page,docs}=await run(t,{layout:'button-noop'});await addFixtureLinks(page);
 await page.evaluate(()=>document.querySelector('#native').addEventListener('click',()=>sessionStorage.setItem('test-native-at',String(Date.now()))));
 await page.keyboard.press('Alt+n');
 await page.waitForFunction(()=>!!sessionStorage.getItem('test-native-at'),{},{timeout:2000});assert.equal(docs.length,1);
 await page.waitForURL(domain+'/reel/'+following+'/',{timeout:8000});await pause(1600);
 assert.equal(await page.evaluate(()=>document.querySelector('article').dataset.code),following);
 assert.equal(docs.length,2,'only one URL navigation');assert.ok(await page.evaluate(()=>Number(sessionStorage.getItem('test-native-at'))>0));
 await page.waitForFunction(()=>JSON.parse(localStorage.getItem('igReelsAutoNext.v8.stats')||'{}').manualNext===1,{},{timeout:7000});
});
test('Scroll only: no URL navigation and no native button, even if a rendered Reel link exists',async t=>{
 const {page,docs}=await run(t,{layout:'button',settings:{nextMode:'scroll'}});await addFixtureLinks(page);await page.keyboard.press('Alt+n');await pause(3400);
 assert.equal(docs.length,1);assert.equal(await page.evaluate(()=>window.nativeClicks),0);assert.equal(await page.locator('article').getAttribute('data-code'),current);
});

test('a video fully clipped by its feed cannot beat the actually visible smaller card',async t=>{
 const {page,docs}=await run(t);
 await page.setViewportSize({width:1000,height:1000});
 await page.addStyleTag({content:'#deck{position:fixed;left:250px;top:60px;width:500px;height:450px;overflow:auto;scroll-snap-type:none}#deck article,#deck a{width:500px;height:460px}#deck video{width:500px;height:450px}#deck article:first-child video{width:330px;height:385px;margin-left:85px;transform:translateY(40px)}'});
 await page.evaluate(()=>{const vs=document.querySelectorAll('video');Object.assign(media.get(vs[0]),{currentTime:2,duration:12});Object.assign(media.get(vs[1]),{currentTime:4,duration:21})});
 const pillProgress=page.locator('.pill-progress');await pause(900);
 assert.equal(await pillProgress.textContent(),'2/12s','must report playback of the visible first card');assert.equal(docs.length,1);
});
test('when the nearest scroll box is already at its bottom, use the outer feed',async t=>{
 const {page,docs}=await run(t);
 await page.evaluate(()=>{const v=document.querySelector('video');const inner=document.createElement('div');inner.style='height:385px;overflow:auto;';v.replaceWith(inner);inner.append(v);v.style.height='385px';const fill=document.createElement('div');fill.style.height='4px';inner.append(fill);inner.scrollTop=4;if(inner.scrollTop!==4)throw Error('fixture did not exhaust inner scroller')});
 await page.keyboard.press('Alt+n');await assertDeck(page,docs);
});


test('mode help works without hover and a failed advance is visible with the panel closed',async t=>{
 const {page,docs}=await run(t,{layout:'dead'});
 const pill=page.getByRole('button',{name:/settings$/i}).first();
 await pill.click();
 const modes=page.getByRole('group',{name:'Next Reel method'});
 await modes.getByRole('button',{name:'Scroll only',exact:true}).click();
 assert.match(await page.locator('#ir-mode-help').textContent(),/No button or page load/i);
 await page.getByRole('button',{name:'Next now',exact:true}).click();
 await pill.click();
 assert.equal(await page.locator('.pill-progress').textContent(),'Next failed');
 assert.equal(docs.length,1);
});
test('reset confirmation focuses Cancel and restores focus to Reset statistics',async t=>{
 const {page}=await run(t);
 await page.getByRole('button',{name:/settings$/i}).first().click();
 await page.getByRole('tab',{name:'Statistics',exact:true}).click();
 await page.getByRole('button',{name:'Reset statistics',exact:true}).click();
 const focusText=()=>page.evaluate(()=>document.querySelector('#insta-doom-scroller').shadowRoot.activeElement?.textContent.trim());
 assert.equal(await focusText(),'Cancel');
 await page.keyboard.press('Enter');
 assert.equal(await focusText(),'Reset statistics');
});

async function waitForCard(page,index,timeout=5000) {
 await page.waitForFunction(i=>Math.abs(document.querySelector('#deck').scrollTop-i*470)<3,index,{timeout});
}
async function setMedia(page,index,values,events=[]) {
 await page.evaluate(({index,values,events})=>{
  const v=document.querySelectorAll('video')[index];Object.assign(media.get(v),values);
  for(const name of events)v.dispatchEvent(new Event(name));
 },{index,values,events});
}
async function finishReel(page,index) {
 await page.evaluate(i=>{
  const v=document.querySelectorAll('video')[i],m=media.get(v);
  m.played={length:1,start:()=>0,end:()=>m.duration};
  window.endReel(i);
 },index);
}
async function replayInput(page,kind='wheel') {
 if(kind==='keyboard'){
  await page.locator('#deck').focus();await page.keyboard.press('PageUp');
 } else {
  await page.mouse.move(155,215);await page.mouse.wheel(0,-470);
 }
}
async function assertStillOn(page,index,ms) {
 // Position samples catch transient double-advances as well as a changed final card.
 const positions=await page.evaluate(ms=>new Promise(resolve=>{
  const deck=document.querySelector('#deck'),start=performance.now(),samples=[];
  function frame(){samples.push(deck.scrollTop);if(performance.now()-start<ms)requestAnimationFrame(frame);else resolve(samples)}
  requestAnimationFrame(frame);
 }),ms);
 assert.ok(positions.length>4,'fixture must sample while foreground');
 assert.ok(positions.every(top=>Math.abs(top-index*470)<4),`expected to stay on Reel ${index+1}; scroll range ${Math.min(...positions)}–${Math.max(...positions)}`);
}
async function assertOneLoadAndNoButton(page,docs) {
 assert.equal(docs.length,1,'must stay on the original document');
 assert.equal(await page.evaluate(()=>window.nativeClicks),0,'must not use a native Next/Suggested action');
}
async function startPlayingReplay(page,index){
 await setMedia(page,index,{ended:false,paused:false,currentTime:0.1},['playing','timeupdate']);
 for(const time of [0.26,0.42,0.58,0.74,0.9,1.06,1.22]){
  await pause(165);await setMedia(page,index,{currentTime:time},['timeupdate']);
 }
}
test('replay: trusted wheel into a completed card ignores its stale ended flag, then returns to the partial card',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,skipLong:false,nextMode:'scroll'}});
 await finishReel(page,0);await waitForCard(page,1);await pause(750);
 await setMedia(page,1,{currentTime:3.5},['timeupdate']);
 await replayInput(page);await waitForCard(page,0);
 await assertStillOn(page,0,1100);
 await startPlayingReplay(page,0);await assertStillOn(page,0,650);
 await finishReel(page,0);await waitForCard(page,1);await assertStillOn(page,1,1000);
 await assertOneLoadAndNoButton(page,docs);
});
test('replay: a real PageUp into a long Reel holds past the skip threshold; a fresh finish still resumes',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,nextMode:'scroll'}});
 await setMedia(page,0,{duration:90,currentTime:4});
 await waitForCard(page,1);await pause(750);
 await replayInput(page,'keyboard');await waitForCard(page,0);
 await assertStillOn(page,0,1100);
 await startPlayingReplay(page,0);
 await setMedia(page,0,{currentTime:6},['timeupdate']);await assertStillOn(page,0,850);
 await finishReel(page,0);await waitForCard(page,1);await assertStillOn(page,1,1000);
 await assertOneLoadAndNoButton(page,docs);
});
test('replay: fresh natural loop after rewind passes contiguous finished Reels, not the next partially watched Reel',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,skipLong:false,nextMode:'scroll'}});
 await finishReel(page,0);await waitForCard(page,1);await pause(650);
 await finishReel(page,1);await waitForCard(page,2);await pause(650);
 await setMedia(page,2,{currentTime:6.5},['timeupdate']);
 await page.evaluate(()=>{const v=document.querySelectorAll('video')[2];media.get(v).played={length:1,start:()=>0,end:()=>6.5}});
 await replayInput(page);await waitForCard(page,1);await assertStillOn(page,1,400);
 await replayInput(page);await waitForCard(page,0);await assertStillOn(page,0,600);
 await startPlayingReplay(page,0);
 await page.evaluate(()=>{const v=document.querySelector('video');media.get(v).played={length:1,start:()=>0,end:()=>12}});
 await setMedia(page,0,{currentTime:11.92},['timeupdate']);await pause(220);
 await setMedia(page,0,{currentTime:0.05},['timeupdate']);
 await waitForCard(page,2);await assertStillOn(page,2,1100);
 await assertOneLoadAndNoButton(page,docs);
});
test('replay: timed pause prevents natural replay completion from moving the deck; explicit next still works',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,skipLong:false,nextMode:'scroll'}});
 await finishReel(page,0);await waitForCard(page,1);await pause(750);
 await replayInput(page);await waitForCard(page,0);await startPlayingReplay(page,0);
 const pill=page.getByRole('button',{name:/settings$/i}).first();await pill.click();
 await page.getByRole('button',{name:'Pause automation',exact:true}).click();
 await finishReel(page,0);await assertStillOn(page,0,1000);
 await page.getByRole('button',{name:'Next now',exact:true}).click();
 await waitForCard(page,1);await assertStillOn(page,1,1000);await assertOneLoadAndNoButton(page,docs);
});

test('replay: historical pending end is ignored even if the returned video has already restarted',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,skipLong:false,nextMode:'scroll'}});
 await finishReel(page,0);await waitForCard(page,1);await pause(750);
 await setMedia(page,0,{ended:false,paused:false,currentTime:1});
 await replayInput(page);await waitForCard(page,0);await assertStillOn(page,0,1100);
 await startPlayingReplay(page,0);await finishReel(page,0);
 await waitForCard(page,1);await assertStillOn(page,1,1000);await assertOneLoadAndNoButton(page,docs);
});
test('replay: do not skip a partial Reel merely because it once emitted ended',async t=>{
 const {page,docs}=await run(t,{layout:'replay',settings:{cooldownMs:0,skipLong:false,nextMode:'scroll',watchedAfterSeconds:0}});
 await finishReel(page,0);await waitForCard(page,1);await pause(650);
 await page.evaluate(()=>{
  const v=document.querySelectorAll('video')[1];media.get(v).played={length:2,start:i=>i?11.8:0,end:i=>i?12:2};
  window.endReel(1);
 });
 await waitForCard(page,2);await pause(650);
 await replayInput(page);await waitForCard(page,1);await assertStillOn(page,1,400);
 await replayInput(page);await waitForCard(page,0);await assertStillOn(page,0,650);
 await startPlayingReplay(page,0);await finishReel(page,0);
 await waitForCard(page,1);await assertStillOn(page,1,1000);
 await assertOneLoadAndNoButton(page,docs);
});


const adCodes=[current,following,last,fourth,fifth];
function advertMarkup(kinds,routeCode) {
 const ordered=[routeCode,...adCodes.filter(k=>k!==routeCode)];
 const adBadges={ad:'Ad',sponsored:'Sponsored',hungarian:'Hirdetés',forced:'Ad'};
 const cta='<a class="promo-action" href="https://landing.invalid/ad">Learn more</a>';
 const html=kinds.map((kind,index)=>{
  const badge=adBadges[kind]||'';
  const note=badge?'<span class="badge">'+badge+'</span>':
   kind==='hidden'?'<span class="badge" aria-hidden="true">Sponsored</span>':
   kind==='organic-cta'?'<p class="badge">Sponsored by my fans? This is not an ad.</p>':
   kind==='comment'?'<div class="comment" role="dialog" aria-label="Comments"><span>Ad</span></div>':
   kind==='organic-caption'?'<p class="caption-copy">Ad</p>':'';
  return '<article data-code="'+ordered[index]+'" data-kind="'+kind+'">'+
    '<div class="surface">'+(kind==='forced'?'<video preload="none"></video>':'<a href="/reel/'+ordered[index]+'/"><video preload="none"></video></a>')+'</div>'+
    '<aside class="details"><div class="handle"><a href="/exampleuser/">exampleuser</a></div>'+
    ((kind==='ad'||kind==='organic-cta')?cta:kind==='forced'?'<button class="promo-action" aria-label="Next Reel">Learn more</button>':'')+
    (kind!=='organic-caption'?'<p class="caption-copy">Some sample text for position.</p>':'')+note+'</aside></article>';
 }).join('');
 const instrumentation=String.raw`window.nativeClicks=0;window.adCtaClicks=0;window.scrollCalls=[];window.media=new Map();
 for(const a of document.querySelectorAll('.promo-action'))a.addEventListener('click',e=>{window.adCtaClicks++;e.preventDefault()});
 const deck=document.querySelector('#deck');
 const scrollBy=deck.scrollBy.bind(deck);
 deck.scrollBy=(...args)=>{window.scrollCalls.push(deck.scrollTop);return scrollBy(...args)};
 for(const v of document.querySelectorAll('video')){
  const a=v.closest('article'), m={ended:false,paused:['ad','sponsored','hungarian'].includes(a.dataset.kind),duration:4,currentTime:0.15,readyState:['ad','sponsored','hungarian','forced'].includes(a.dataset.kind)?1:4,currentSrc:'https://media.invalid/'+a.dataset.code+'.mp4',seeking:false};
  media.set(v,m);for(const n of Object.keys(m))Object.defineProperty(v,n,{configurable:true,get(){return m[n]}});
 }`;
 return '<!doctype html><meta charset="UTF-8"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;background:#171719;color:#fff}#deck{width:660px;height:470px;overflow-y:auto;scroll-snap-type:y mandatory}article{width:660px;height:470px;position:relative;scroll-snap-align:start}.surface{position:absolute;left:300px;top:0;width:310px;height:470px}.surface a,video{display:block;width:310px;height:470px;background:#282c32}.details{position:absolute;box-sizing:border-box;left:10px;bottom:20px;width:280px;font:14px/1.35 Arial,sans-serif}.details a{color:white}.promo-action{display:block;width:200px;background:#443c64;margin-top:12px;padding:8px}.badge{display:block;font-size:12px;margin:0}.caption-copy{margin:10px 0}.comment{border:1px solid #444;margin-top:5px;padding:5px}</style><main><div id="deck">'+html+'</div></main><script>'+instrumentation+'</script>';
}
function runAd(t,kinds,settings={},extra='') {
 return run(t,{fixture:code=>advertMarkup(kinds,code),settings:{skipLong:false,nextOnEnd:false,nextMode:'scroll',...settings},extra,viewport:{width:700,height:500}});
}
async function assertAdSurface(page,docs,count) {
 await assertOneLoadAndNoButton(page,docs);
 const observed=await page.evaluate(()=>({cta:window.adCtaClicks,attempts:window.scrollCalls.length,confirmed:JSON.parse(localStorage.getItem('igReelsAutoNext.v8.stats')||'{}').skippedAds||0}));
 assert.equal(observed.cta,0,'must not click promo CTA');
 assert.equal(observed.attempts,count,'at most one scroll dispatch per observed active ad');
 assert.equal(observed.confirmed,count,'only confirmed advertised exits count as sponsored skips');
}
test('ads: short paused unready Reel with exact Ad badge and sibling caption/creator panel skips without CTA or URL',async t=>{
 const {page,docs}=await runAd(t,['ad','organic']);
 await waitForCard(page,1,3500);await assertStillOn(page,1,800);await assertAdSurface(page,docs,1);
});
test('ads: two labeled ads in order get exactly one gesture each and stop at first organic Reel',async t=>{
 const {page,docs}=await runAd(t,['sponsored','hungarian','organic','organic']);
 await waitForCard(page,2,5000);await assertStillOn(page,2,800);await assertAdSurface(page,docs,2);
});
test('ads: organic Learn more link, caption text about sponsorship, and adjacent hidden ad do not qualify',async t=>{
 const {page,docs}=await runAd(t,['organic-cta','ad','organic']);
 await assertStillOn(page,0,1250);await assertAdSurface(page,docs,0);
});
test('ads: Ad text in comments does not cause a skip even when comment/modal pausing is disabled',async t=>{
 const {page,docs}=await runAd(t,['comment','organic'],{pauseOnDialogs:false});
 await assertStillOn(page,0,1000);await assertAdSurface(page,docs,0);
});
test('ads: lone exact Ad caption and aria-hidden Sponsored text are not visible ad badges',async t=>{
 const {page,docs}=await runAd(t,['organic-caption','hidden','organic']);
 await assertStillOn(page,0,850);await assertAdSurface(page,docs,0);
 await page.mouse.move(380,200);await page.mouse.wheel(0,470);await waitForCard(page,1);
 await assertStillOn(page,1,1050);await assertAdSurface(page,docs,0);
});
test('ads: master switch off and explicit Skip ads off each keep a labeled Reel in place',async t=>{
 const master=await runAd(t,['ad','organic'],{enabled:false});
 const adSwitch=await runAd(t,['ad','organic'],{skipAds:false});
 for(const {page,docs} of [master,adSwitch]) {
  await page.bringToFront();await assertStillOn(page,0,850);await assertAdSurface(page,docs,0);
 }
});
test('ads: timed pause keeps a labeled Reel visible, Resume applies the ad rule again',async t=>{
 const seed='if(!sessionStorage.getItem("ad-paused")){sessionStorage.setItem("ad-paused","1");sessionStorage.setItem("igReelsAutoNext.v11.controls",JSON.stringify({pausedUntil:Date.now()+60000}));}';
 const {page,docs}=await runAd(t,['ad','organic'],{},seed);
 await assertStillOn(page,0,900);await assertAdSurface(page,docs,0);
 await page.getByRole('button',{name:/settings$/i}).first().click();
 await page.getByRole('button',{name:/^Resume/}).click();
 await waitForCard(page,1,3500);await assertStillOn(page,1,800);await assertAdSurface(page,docs,1);
});
test('ads: ad-only layout in Scroll only cannot loop, touch the CTA, or load a fallback URL',async t=>{
 const {page,docs}=await runAd(t,['ad']);
 await assertStillOn(page,0,3300);await assertAdSurface(page,docs,0);
});

test('ads: a forced ad without its own Reel link never guesses an URL or clicks a next-looking CTA',async t=>{
 const {page,docs}=await runAd(t,['forced'],{nextMode:'auto'});
 await assertStillOn(page,0,2900);await assertAdSurface(page,docs,0);
 assert.equal(await page.locator('.pill-progress').textContent(),'Next failed','reel was detected but correctly had no safe way to advance');
});

