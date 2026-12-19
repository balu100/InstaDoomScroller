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


function desktopReelsMarkup(kind,routeCode) {
 const ordered=[routeCode,...adCodes.filter(k=>k!==routeCode)].slice(0,kind==='toolbar'?1:3);
 const portal=['portal','plain-cta','rail','wrong-lane','split','organic','ambiguous','other-post'].includes(kind);
 const cta='<div class="desktop-cta"'+(kind==='plain-cta'?'':' role="button" aria-label="Book now"')+'><span>Book now</span></div>';
 const account='<div class="creator-block"><a href="/exampleairline/">exampleairline</a> <span>Follow</span></div>';
 const copy='<div class="caption-copy">Book your next flight with Example Airlines.</div>';
 const badge=kind==='organic'?'<p class="desktop-badge" data-caption>Ad</p>':'<div class="desktop-badge"><span dir="auto" style="--x---base-line-clamp-line-height:16px;--x-lineHeight:16px">Ad</span></div>';
 const targetLink=kind==='other-post'?'<a class="post-identity" href="/reel/'+ordered[1]+'/">View this Reel</a>':'';
 let pane='<div class="desktop-pane">'+cta+account+copy+badge+targetLink+'</div>';
 if(kind==='rail')pane='<nav class="ad-rail" aria-label="Suggestions">'+pane+'</nav>';
 if(kind==='split')pane='<div class="portal-half action-half">'+cta+account+'</div><div class="portal-half badge-half">'+copy+badge+'</div>';
 const cards=ordered.map((code,index)=>{
  const movie='<a class="media-anchor" href="/reel/'+code+'/"><video></video></a>';
  const shells=kind==='deep'?'<div class="frame-stack">'.repeat(10)+movie+'</div>'.repeat(10):movie;
  return '<div class="desktop-card" data-code="'+code+'">'+shells+(!portal&&kind!=='adjacent'&&index===0?pane:'')+
    (kind==='adjacent'&&index===1?pane:'')+'</div>';
 }).join('');
 const portalHtml=portal?'<div id="overlay-host" class="'+kind+'">'+pane+'</div>':'';
 const sideMovie=kind==='ambiguous'?'<div class="second-surface"><a href="/reel/'+ordered[1]+'/"><video></video></a></div>':'';
 const script=String.raw`window.nativeClicks=0;window.adCtaClicks=0;window.scrollCalls=[];window.media=new Map();
 const deck=document.querySelector('#deck');
 const scrollBy=deck.scrollBy.bind(deck);
 deck.scrollBy=(...args)=>{window.scrollCalls.push(deck.scrollTop);return scrollBy(...args)};
 for(const v of document.querySelectorAll('video')){
  const host=v.closest('.desktop-card'),m={ended:false,paused:false,duration:33,currentTime:5,readyState:4,currentSrc:'https://media.invalid/'+(host?.dataset.code||'rail')+'.mp4',seeking:false};
  media.set(v,m);for(const n of Object.keys(m))Object.defineProperty(v,n,{configurable:true,get(){return m[n]}});
 }
 const overlay=document.querySelector('#overlay-host');
 function watchCta(){for(const b of document.querySelectorAll('.desktop-cta'))b.onclick=()=>window.adCtaClicks++;}
 if(overlay?.classList.contains('portal')){
  overlay.remove();
  setTimeout(()=>{document.body.append(overlay);watchCta()},650);
 }else watchCta();
 const nativeNext=document.querySelector("#desktop-native");
 if(nativeNext)nativeNext.onclick=()=>{window.nativeClicks++;const card=document.querySelector(".desktop-card"),a=card.querySelector(".media-anchor"),v=a.querySelector("video");a.href="/reel/BBB00000002/";card.dataset.code="BBB00000002";media.get(v).currentSrc="https://media.invalid/BBB00000002.mp4";card.querySelector(".desktop-pane").remove()};`;
 return '<!doctype html><meta charset="UTF-8"><style>*{box-sizing:border-box}html,body{margin:0;background:#111;color:#fff;overflow:hidden;font:14px/1.35 Arial,sans-serif}main{width:1250px;height:908px}#deck{width:1250px;height:908px;overflow-y:auto;scroll-snap-type:y mandatory}.desktop-card{position:relative;width:1250px;height:908px;scroll-snap-align:start}.media-anchor{display:block;position:absolute;left:371px;top:7px;width:497px;height:892px}.media-anchor video{display:block;width:100%;height:100%;background:#272934}.desktop-pane,.portal-half{position:absolute;left:65px;bottom:0;width:280px;height:230px}.desktop-cta{position:absolute;top:20px;left:0;padding:8px 18px;background:#224584;border-radius:4px;cursor:pointer}.creator-block{position:absolute;top:102px;left:0;display:flex;gap:12px}.creator-block a,.post-identity{color:white}.caption-copy{position:absolute;top:147px;left:0}.desktop-badge{display:block;position:absolute;top:203px;left:0;width:100%;margin:0;font-size:12px}.post-identity{position:absolute;top:130px;left:0}#overlay-host{position:fixed;inset:0;pointer-events:none}#overlay-host .desktop-pane,#overlay-host .portal-half{pointer-events:auto}.wrong-lane .desktop-pane{left:1295px;width:240px}.portal-half{height:94px}.action-half{bottom:134px}.badge-half{bottom:0}.action-half .creator-block{top:68px}.badge-half .caption-copy{top:20px}.badge-half .desktop-badge{top:67px}.second-surface{position:fixed;left:420px;top:12px;width:290px;height:879px;pointer-events:none}.second-surface video{width:100%;height:100%;background:#494850}</style><main><div id="deck">'+cards+'</div></main>'+(kind==='toolbar'?'<div role="toolbar" aria-label="Reels navigation controls"><button id="desktop-native" aria-label="Navigate to next Reel" style="position:fixed;left:941px;top:445px;width:42px;height:42px">↓</button></div>':'')+sideMovie+portalHtml+'<script>'+script+'</script>';
}
function runDesktopAd(t,kind,settings={}) {
 return run(t,{fixture:code=>desktopReelsMarkup(kind,code),settings:{skipLong:false,nextOnEnd:false,nextMode:'scroll',...settings},viewport:{width:1563,height:908}});
}
async function waitForDesktopCard(page,index,timeout=4200) {
 await page.waitForFunction(i=>Math.abs(document.querySelector('#deck').scrollTop-i*908)<3,index,{timeout});
}
async function assertDesktopCardStable(page,index,ms) {
 const samples=await page.evaluate(ms=>new Promise(resolve=>{
  const deck=document.querySelector('#deck'),start=performance.now(),positions=[];
  function frame(){positions.push(deck.scrollTop);if(performance.now()-start<ms)requestAnimationFrame(frame);else resolve(positions)}
  requestAnimationFrame(frame);
 }),ms);
 assert.ok(samples.length>4,'must sample scrolling while page is foreground');
 assert.ok(samples.every(x=>Math.abs(x-index*908)<4),`must stay on desktop card ${index+1}; scroll range ${Math.min(...samples)}–${Math.max(...samples)}`);
}
for(const [kind,description] of [
 ['deep','ten nested wrappers in a non-article card'],
 ['portal','a late-mounted caption pane outside the feed subtree'],
 ['plain-cta','a detached visible Book now control with no ARIA role'],
])test('desktop ads: desktop-sized screenshot geometry with '+description,async t=>{
 const {page,docs}=await runDesktopAd(t,kind);
 await waitForDesktopCard(page,1);await assertDesktopCardStable(page,1,950);await assertAdSurface(page,docs,1);
});
for(const [kind,description] of [
 ['rail','unrelated suggestions rail'],
 ['wrong-lane','right sidebar far beyond the active video'],
 ['split','CTA and badge in different panes'],
 ['organic','organic caption with a lone Ad word plus a legitimate CTA'],
 ['ambiguous','second visibly aligned video with no badge-to-video association'],
 ['other-post','detached pane with a canonical link to another Reel'],
 ['adjacent','offscreen next card carrying its own badge'],
])test('desktop ads: do not skip a regular Reel on '+description,async t=>{
 const {page,docs}=await runDesktopAd(t,kind);
 await assertDesktopCardStable(page,0,1200);await assertAdSurface(page,docs,0);
});

test('desktop ads: when scrolling is unavailable, real Navigate to next Reel toolbar label works without a page load',async t=>{
 const {page,docs}=await runDesktopAd(t,'toolbar',{nextMode:'auto'});
 await page.waitForFunction(()=>window.nativeClicks===1,{},{timeout:4200});
 await page.waitForFunction(()=>JSON.parse(localStorage.getItem('igReelsAutoNext.v8.stats')||'{}').skippedAds===1,{},{timeout:3300});
 await assertDesktopCardStable(page,0,800);
 const seen=await page.evaluate(()=>({clicks:window.nativeClicks,cta:window.adCtaClicks,scroll:window.scrollCalls.length,code:document.querySelector('.desktop-card').dataset.code}));
 assert.deepEqual(seen,{clicks:1,cta:0,scroll:0,code:following});assert.equal(docs.length,1);
});


const promoImage='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22496%22 height=%22894%22%3E%3Crect width=%22496%22 height=%22894%22 fill=%22%233c284c%22/%3E%3C/svg%3E';
function staticAdMarkup(kinds,routeCode,portal=false) {
 const ordered=[routeCode,...adCodes.filter(k=>k!==routeCode)];
 const control='<div class="detail-cta" role="button" aria-label="See details"><span>See details</span></div>';
 const metadata=(ad,showControl=true)=>'<div class="static-meta">'+(showControl?control:'')+
   '<div class="static-account"><a href="/exampleairline/">exampleairline</a> <span>Follow</span></div>'+
   '<div class="static-caption">Offer details are in the caption.</div>'+
   (ad?'<div class="static-badge"><span dir="auto">Ad</span></div>':'')+'</div>';
 const cards=kinds.map((kind,index)=>{
  const photo='<img class="static-img" src="'+promoImage+'" aria-label="Creative preview">';
  const video='<video preload="none"></video>';
  const content=kind.startsWith('image')?photo:kind==='unready-ad'?photo+video:video;
  const details=(kind.endsWith('-ad')||kind==='image-organic')&&!(portal&&index===0)?metadata(kind.endsWith('-ad'),kind!=='image-badge-only-ad'):'';
  return '<div class="static-card" data-code="'+ordered[index]+'" data-media="'+kind+'">'+
    '<div class="static-stage"><a class="static-media" href="/reel/'+ordered[index]+'/">'+content+'</a></div>'+details+'</div>';
 }).join('');
 const instrumentation=String.raw`window.nativeClicks=0;window.adCtaClicks=0;window.scrollCalls=[];window.media=new Map();
 const deck=document.querySelector('#deck');
 const scrollBy=deck.scrollBy.bind(deck);
 deck.scrollBy=(...args)=>{window.scrollCalls.push(deck.scrollTop);return scrollBy(...args)};
 for(const btn of document.querySelectorAll('.detail-cta'))btn.addEventListener('click',()=>window.adCtaClicks++);
 for(const v of document.querySelectorAll('video')){
  const host=v.closest('.static-card'),pending=host.dataset.media==='unready-ad',stale=host.dataset.media==='stale-ended';
  const m={ended:stale,paused:pending||stale,duration:pending?NaN:18,currentTime:pending?0:stale?18:5,readyState:pending?1:4,currentSrc:pending?'':'https://media.invalid/'+host.dataset.code+'.mp4',seeking:false};
  media.set(v,m);for(const n of Object.keys(m))Object.defineProperty(v,n,{configurable:true,get(){return m[n]}});
 }
 window.endReel=(index=0)=>{const v=document.querySelectorAll('video')[index],m=media.get(v);Object.assign(m,{ended:true,paused:true,currentTime:m.duration});v.dispatchEvent(new Event('ended'))};
 `;
 return '<!doctype html><meta charset="UTF-8"><style>*{box-sizing:border-box}html,body{margin:0;overflow:hidden;background:#141417;color:#fff;font:14px/1.35 Arial,sans-serif}main,#deck,.static-card{width:1250px;height:908px}#deck{overflow-y:auto;scroll-snap-type:y mandatory}.static-card{scroll-snap-align:start;position:relative}.static-stage{position:absolute;left:386px;top:7px;width:496px;height:894px}.static-media{display:block;width:100%;height:100%;position:relative}.static-img,video{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.static-media video:only-child{background:#242532}.static-card[data-media="image-letterboxed-ad"] .static-img{top:122px;bottom:auto;height:624px;object-fit:fill}.static-meta{position:absolute;left:80px;bottom:25px;width:285px;height:228px}.detail-cta{position:absolute;top:23px;left:0;padding:8px 18px;background:#224584;border-radius:4px;cursor:pointer}.static-account{position:absolute;top:104px;left:0}.static-account a{color:white}.static-caption{position:absolute;top:146px;left:0}.static-badge{display:block;position:absolute;top:194px;left:0;width:100%;font-size:12px}#static-portal{position:fixed;inset:0;pointer-events:none}#static-portal .static-meta{pointer-events:auto}</style><main><div id="deck">'+cards+'</div></main>'+(portal?'<div id="static-portal">'+metadata(true)+'</div>':'')+'<script>'+instrumentation+'</script>';
}
function runStaticAd(t,kinds,settings={},portal=false) {
 return run(t,{fixture:code=>staticAdMarkup(kinds,code,portal),settings:{skipLong:false,nextOnEnd:false,nextMode:'scroll',...settings},viewport:{width:1563,height:908}});
}
async function assertDecodedImage(page,index=0) {
 await page.waitForFunction(i=>{
  const image=document.querySelectorAll('.static-card')[i].querySelector('img');
  return image?.complete&&image.naturalWidth===496&&image.naturalHeight===894;
 },index,{timeout:3500});
}
async function assertStaticAdOutcome(page,docs,scrolls,skipped,ended=0) {
 await assertOneLoadAndNoButton(page,docs);
 const observed=await page.evaluate(()=>{
  const s=JSON.parse(localStorage.getItem('igReelsAutoNext.v8.stats')||'{}');
  return {cta:window.adCtaClicks,scrolls:window.scrollCalls.map(x=>Math.round(x/908)),skipped:s.skippedAds||0,ended:s.autoNextEnd||0};
 });
 assert.deepEqual(observed,{cta:0,scrolls,skipped,ended},'each sponsored creative is skipped once using only the feed');
}
test('static ads: organic video → decoded labeled image → organic video, no ready-video timeout',async t=>{
 const {page,docs}=await runStaticAd(t,['video-organic','image-ad','video-organic'],{nextOnEnd:true,nextMode:'auto'});
 await assertDecodedImage(page,1);await finishReel(page,0);
 await waitForDesktopCard(page,2,6000);await assertDesktopCardStable(page,2,1000);
 await assertStaticAdOutcome(page,docs,[0,1],1,1);
});
test('static ads: an initially visible decoded image with exact Ad and See details advances once',async t=>{
 const {page,docs}=await runStaticAd(t,['image-ad','video-organic']);
 await assertDecodedImage(page);await waitForDesktopCard(page,1);await assertDesktopCardStable(page,1,950);
 await assertStaticAdOutcome(page,docs,[0],1);
});
test('static ads: a detached fixed Ad pane below a letterboxed image skips once, without reusing stale metadata',async t=>{
 const {page,docs}=await runStaticAd(t,['image-letterboxed-ad','video-organic','video-organic'],{},true);
 await assertDecodedImage(page);
 const distances=await page.evaluate(()=>({image:document.querySelector('.static-img').getBoundingClientRect().height,frame:document.querySelector('.static-stage').getBoundingClientRect().height}));
 assert.deepEqual(distances,{image:624,frame:894});
 await waitForDesktopCard(page,1);await assertDesktopCardStable(page,1,1050);
 await assertStaticAdOutcome(page,docs,[0],1);
});
test('static ads: an unready paused HTMLVideo with an overlapping image and See details badge is recognized',async t=>{
 const {page,docs}=await runStaticAd(t,['unready-ad','video-organic']);
 await assertDecodedImage(page);await waitForDesktopCard(page,1);await assertDesktopCardStable(page,1,950);
 await assertStaticAdOutcome(page,docs,[0],1);
});
test('static ads: a decoded organic photo with See details is not an ad',async t=>{
 const {page,docs}=await runStaticAd(t,['image-organic','video-organic']);
 await assertDecodedImage(page);await assertDesktopCardStable(page,0,1200);
 await assertStaticAdOutcome(page,docs,[],0);
});
test('static ads: a separate below-the-fold static ad does not move the current organic image',async t=>{
 const {page,docs}=await runStaticAd(t,['image-organic','image-ad','video-organic']);
 await assertDecodedImage(page);await assertDesktopCardStable(page,0,1200);
 await assertStaticAdOutcome(page,docs,[],0);
});
test('static ads: disabling the ad rule or all automation leaves an initial image ad intact',async t=>{
 const specific=await runStaticAd(t,['image-ad','video-organic'],{skipAds:false});
 const master=await runStaticAd(t,['image-ad','video-organic'],{enabled:false});
 for(const {page,docs} of [specific,master]){
  await page.bringToFront();await assertDecodedImage(page);await assertDesktopCardStable(page,0,900);
  await assertStaticAdOutcome(page,docs,[],0);
 }
});

test('static ads: after a still image, a newly visible organic stale ended flag cannot cause a second skip',async t=>{
 const {page,docs}=await runStaticAd(t,['video-organic','image-ad','stale-ended','video-organic'],{nextOnEnd:true,nextMode:'auto'});
 await assertDecodedImage(page,1);await finishReel(page,0);
 await waitForDesktopCard(page,2,6200);await assertDesktopCardStable(page,2,3600);
 await assertStaticAdOutcome(page,docs,[0,1],1,1);
 await startPlayingReplay(page,1);await finishReel(page,1);
 await waitForDesktopCard(page,3,4800);await assertDesktopCardStable(page,3,950);
 await assertStaticAdOutcome(page,docs,[0,1,2],1,2);
});
test('static ads: an otherwise ordinary image and lone Ad text do not qualify without a corroborating CTA',async t=>{
 const {page,docs}=await runStaticAd(t,['image-badge-only-ad','video-organic']);
 await assertDecodedImage(page);await assertDesktopCardStable(page,0,1200);
 await assertStaticAdOutcome(page,docs,[],0);
});


function creatorReelsMarkup(kind,routeCode) {
 const ordered=[routeCode,...adCodes.filter(k=>k!==routeCode)].slice(0,3);
 const detached=['detached','competing','foreign','unrelated','bare','rail'].includes(kind);
 const creatorRow=(handle='examplecreator')=>'<div class="creator-row"><a href="/'+handle+'/" dir="auto">'+handle+'</a><button type="button" class="creator-follow">Follow</button></div>';
 const caption='<p class="creator-copy" dir="auto">A bright summer moment in a glass. Enjoy the rest of the summer holidays.</p>';
 const ad='<div class="creator-ad"><span dir="auto">Ad</span></div>';
 const account=creatorRow(kind==='foreign'?'anothercreator':'examplecreator');
 let pane='<div class="creator-meta">'+account+caption+ad+'</div>';
 if(kind==='typed-caption')pane='<div class="creator-meta">'+account+'<p class="creator-copy" data-caption>A note: this is <span dir="auto">Ad</span> text.</p><p class="creator-ad" data-caption><span dir="auto">Ad</span></p></div>';
 if(kind==='bare')pane='<div class="creator-meta">'+ad+'</div>';
 if(kind==='unrelated')pane='<div class="creator-meta">'+ad+'</div><aside class="outside-creator" aria-label="Suggested accounts">'+creatorRow('popularstars')+caption+'</aside>';
 if(kind==='comments')pane='<div class="creator-meta" role="dialog" aria-label="Comments">'+account+caption+ad+'</div>';
 if(kind==='foreign')pane='<div class="creator-meta">'+account+caption+ad+'<a class="creator-identity" href="/reel/'+ordered[1]+'/">View this Reel</a></div>';
 if(kind==='rail')pane='<nav aria-label="Suggested accounts">'+pane+'</nav>';
 const visibleMedia=(code,image)=>'<a class="creator-media" href="/reel/'+code+'/">'+(image?'<img src="'+promoImage+'" aria-label="Visual preview">':'<video preload="none"></video>')+'</a>';
 const cards=ordered.map((code,index)=>{
   const media=visibleMedia(code,kind==='image'&&index===0);
   const item=kind==='detached'?'<div class="creator-wrap">'.repeat(10)+media+'</div>'.repeat(10):media;
   return '<div class="creator-card" data-code="'+code+'">'+item+
     (((!detached&&kind!=='adjacent'&&index===0)||(kind==='adjacent'&&index===1))?pane:'')+'</div>';
 }).join('');
 const overlay=detached?'<div id="creator-portal">'+pane+'</div>':'';
 const other=kind==='competing'?'<div class="creator-other">'+visibleMedia(ordered[1],false)+'</div>':'';
 const script=String.raw`window.nativeClicks=0;window.adCtaClicks=0;window.scrollCalls=[];window.media=new Map();
 const deck=document.querySelector('#deck');
 const scrollBy=deck.scrollBy.bind(deck);
 deck.scrollBy=(...args)=>{window.scrollCalls.push(deck.scrollTop);return scrollBy(...args)};
 for(const btn of document.querySelectorAll('.creator-follow'))btn.addEventListener('click',()=>window.adCtaClicks++);
 for(const v of document.querySelectorAll('video')){
  const host=v.closest('.creator-card'),m={ended:false,paused:false,duration:19,currentTime:7,readyState:4,currentSrc:'https://media.invalid/'+(host?.dataset.code||'competing-video')+'.mp4',seeking:false};
  media.set(v,m);for(const n of Object.keys(m))Object.defineProperty(v,n,{configurable:true,get(){return m[n]}});
 }`;
 return '<!doctype html><meta charset="UTF-8"><style>*{box-sizing:border-box}html,body{margin:0;overflow:hidden;background:#151515;color:#fff;font:14px/1.35 Arial,sans-serif}main,#deck,.creator-card{width:1250px;height:893px}#deck{overflow-y:auto;scroll-snap-type:y mandatory}.creator-card{position:relative;scroll-snap-align:start}.creator-media{display:block;position:absolute;left:431px;top:3px;width:496px;height:887px}.creator-media video,.creator-media img{width:100%;height:100%;object-fit:cover;background:#37294a}.creator-meta{position:absolute;left:125px;bottom:0;width:285px;height:174px}.creator-row{position:absolute;top:7px;left:0;display:flex;align-items:center;gap:12px}.creator-row a{color:white;font-weight:600}.creator-follow{color:#fff;background:transparent;border:1px solid #bbb;padding:4px 10px;border-radius:4px}.creator-copy{position:absolute;top:64px;left:0;margin:0;width:270px}.creator-ad{position:absolute;top:139px;left:0;width:285px;margin:0;font-size:12px}.creator-identity{position:absolute;top:98px;left:0;color:white}#creator-portal{position:fixed;inset:0;pointer-events:none}#creator-portal .creator-meta,#creator-portal .outside-creator{pointer-events:auto}.outside-creator{position:absolute;left:126px;bottom:60px;width:264px;height:110px}.creator-other{position:fixed;left:472px;top:3px;width:488px;height:887px;pointer-events:none}.creator-other .creator-media{left:0;top:0;width:100%;height:100%}</style><main><div id="deck">'+cards+'</div></main>'+other+overlay+'<script>'+script+'</script>';
}
function runCreatorAd(t,kind,settings={}) {
 return run(t,{fixture:code=>creatorReelsMarkup(kind,code),settings:{skipLong:false,nextOnEnd:false,nextMode:'auto',...settings},viewport:{width:1618,height:893}});
}
async function waitForCreatorCard(page,index,timeout=4200) {
 await page.waitForFunction(i=>Math.abs(document.querySelector('#deck').scrollTop-i*893)<3,index,{timeout});
}
async function assertCreatorCardStable(page,index,ms) {
 const samples=await page.evaluate(ms=>new Promise(resolve=>{
  const deck=document.querySelector('#deck'),start=performance.now(),positions=[];
  function frame(){positions.push(deck.scrollTop);if(performance.now()-start<ms)requestAnimationFrame(frame);else resolve(positions)}
  requestAnimationFrame(frame);
 }),ms);
 assert.ok(samples.length>4,'must sample scrolling while page is foreground');
 assert.ok(samples.every(x=>Math.abs(x-index*893)<4),`must stay on creator card ${index+1}; scroll range ${Math.min(...samples)}–${Math.max(...samples)}`);
}
for(const [kind,description] of [
 ['scoped','a common video card'],
 ['detached','a separate fixed creator pane over deeply nested media'],
])test('creator ads: a playing 19s video with separate Ad and creator+Follow+caption but no CTA, '+description,async t=>{
 const {page,docs}=await runCreatorAd(t,kind);
 await waitForCreatorCard(page,1);await assertCreatorCardStable(page,1,1000);await assertAdSurface(page,docs,1);
});
for(const [kind,description] of [
 ['typed-caption','an exact Ad nested inside a caption paragraph'],
 ['bare','a bare detached Ad with no creator structure'],
 ['comments','an exact Ad in comments while comment pausing is off'],
 ['unrelated','a popular unrelated account and Follow in a neighboring pane'],
 ['rail','an unrelated creator rail with a full account row'],
 ['foreign','a detached creator pane explicitly tied to a different Reel'],
 ['adjacent','an unseen next card with its own creator and Ad'],
 ['competing','two substantially equal, visibly aligned videos'],
 ['image','a decoded static creative, even with Ad and a full creator row, without CTA'],
])test('creator ads: no skip for '+description,async t=>{
 const {page,docs}=await runCreatorAd(t,kind,{pauseOnDialogs:false});
 if(kind==='image')await page.waitForFunction(()=>document.querySelector('.creator-media img').naturalWidth===496,{},{timeout:2000});
 await assertCreatorCardStable(page,0,1200);await assertAdSurface(page,docs,0);
});


const diagSecrets=[
 'CaptionPrivateZZ7336','CreatorPrivateZX4291','QuerySignaturePrivateYP8218',
 'MetaPayloadPrivatePV9231','ClassPrivateTP2862','TitlePrivateLA1911',
 'AltPrivateOY7162','CookiePrivateRX2853','StoragePrivateLP4531',
 'https://media-identity.invalid/signed/VideoPrivateCC521','UntrustedTextGU7426',
 'AAA00000001','BBB00000002','CCC00000003', 'exampleairline',
];
function adDiagMarkup(kind,code) {
 const html=desktopReelsMarkup(kind,code)
   .replaceAll('Book now','Learn more')
   .replaceAll('exampleairline','CreatorPrivateZX4291')
   .replaceAll('Book your next flight with Example Airlines.','CaptionPrivateZZ7336 <strong>UntrustedTextGU7426</strong>')
   .replace('class="desktop-pane"','class="desktop-pane ClassPrivateTP2862" data-user-value="MetaPayloadPrivatePV9231" title="TitlePrivateLA1911"')
   .replace('<video>','<video aria-label="AltPrivateOY7162" data-auth-id="MetaPayloadPrivatePV9231">');
 return html+'<script>document.cookie="diagnostic-test=CookiePrivateRX2853";sessionStorage.setItem("fixture-private-value","StoragePrivateLP4531");'+
 'const first=document.querySelector("video");Object.assign(window.media.get(first),{paused:true,currentSrc:"https://media-identity.invalid/signed/VideoPrivateCC521"});</script>';
}
function runAdDiag(t,kind,options={}) {
 const {debug=false,denied=false}=options;
 const setup='window.fixtureClipboard=[];window.fixtureLegacyCopies=0;'+
   'Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText(value){window.fixtureClipboard.push(String(value));'+
   (denied?'return Promise.reject(new Error("FixtureDenied"));':'return Promise.resolve();')+'}}});'+
   'document.execCommand=()=>{window.fixtureLegacyCopies++;return false};'+
   'sessionStorage.setItem("igReelsAutoNext.v11.controls",JSON.stringify({pausedUntil:Date.now()+60000}));';
 return run(t,{fixture:code=>adDiagMarkup(kind,code),settings:{skipLong:false,nextOnEnd:false,nextMode:'scroll',debug},
   route:'/reels/'+current+'/?sig=QuerySignaturePrivateYP8218',extra:setup,viewport:{width:1563,height:908}});
}
async function openAdDiag(page) {
 await page.getByRole('button',{name:/settings$/i}).first().click();
 await page.getByRole('tab',{name:'Diagnostics',exact:true}).click();
}
const diagButton=page=>page.getByRole('button',{name:/^copy ad diagnostics$/i});
const diagCopies=page=>page.evaluate(()=>window.fixtureClipboard.slice());
const diagSnapshot=page=>page.evaluate(()=>{
 const details=document.querySelector('.desktop-pane'),feed=document.querySelector('main');
 return {url:location.href,scroll:document.querySelector('#deck').scrollTop,native:window.nativeClicks,
  cta:window.adCtaClicks,feed:feed.outerHTML,decor:details?.outerHTML||null};
});
function assertSanitizedAdDiagnostics(report) {
 assert.equal(typeof report,'string');assert.ok(report.length>60&&report.length<7000,'report is useful and bounded');
 assert.match(report,/12\.0\.6/,'include current script version');
 assert.match(report,/viewport|geometry|rect/i,'bounded geometry or viewport is reported');
 const viewport=report.split(/\r?\n/).find(line=>/^Viewport\b/i.test(line));
 const bucket=viewport?.match(/\b(\d{3,4})\s*[x×,]\s*(\d{3,4})\b/i);
 assert.ok(bucket&&Number(bucket[1])>=1400&&Number(bucket[1])<=1750&&Number(bucket[2])>=800&&Number(bucket[2])<=1000,'includes plausible coarse viewport dimensions');
 assert.equal(Number(bucket[1]) % 100,0);assert.equal(Number(bucket[2]) % 100,0);
 const rects=[...report.matchAll(/x (-?\d+)%, y (-?\d+)%, width (-?\d+)%, height (-?\d+)%/g)];
 assert.ok(rects.length>0,'report contains quantized media/label geometry');
 assert.ok(rects.flatMap(rect=>rect.slice(1).map(Number)).every(n=>n>=-100&&n<=200&&n%2===0),'all exported coordinates are bounded coarse percentages');
 assert.doesNotMatch(report,/https?:\/\/|<\/?(?:div|span|video|script|iframe)\b/i,'no raw URLs or markup');
 for(const secret of diagSecrets) assert.ok(!report.toLowerCase().includes(secret.toLowerCase()),'redacts '+secret);
}
test('ad diagnostics: opening Diagnostics with debug off makes no clipboard write',async t=>{
 const {page,docs}=await runAdDiag(t,'rail',{debug:false});
 assert.deepEqual(await diagCopies(page),[]);
 await openAdDiag(page);await pause(500);
 assert.equal(await diagButton(page).isVisible(),true,'explicit copy is available without enabling console debugging');
 await diagButton(page).evaluate(el=>el.click());
 await pause(250);
 assert.deepEqual(await diagCopies(page),[],'opening or a synthetic click cannot write the clipboard');
 assert.equal(await page.evaluate(()=>window.fixtureLegacyCopies),0);
 await assertAdSurface(page,docs,0);
});
test('ad diagnostics: manually copies bounded, sanitized rejected-scope report without modifying the feed',async t=>{
 const {page,docs}=await runAdDiag(t,'rail');
 await openAdDiag(page);assert.deepEqual(await diagCopies(page),[]);
 const before=await diagSnapshot(page);
 await diagButton(page).click();await page.waitForFunction(()=>window.fixtureClipboard.length===1,{},{timeout:2000});
 const [report]=await diagCopies(page);
 assertSanitizedAdDiagnostics(report);
 assert.match(report,/^Result: No confirmed badge in the bounded probe\.$/m);
 assert.match(report,/^(?:Side badge|Side CTA): .*excluded host/im,'report contains detector-rejection reasons');
 assert.match(report,/scope|navigation|context|pane|rail|nav\b/i,'report contains the useful scope/context reason');
 assert.deepEqual(await diagSnapshot(page),before);
 await assertAdSurface(page,docs,0);
});
test('ad diagnostics: a known positive reports a match but does not advance, open a CTA, or copy until clicked',async t=>{
 const {page,docs}=await runAdDiag(t,'deep');
 await openAdDiag(page);assert.deepEqual(await diagCopies(page),[]);
 const before=await diagSnapshot(page);
 await diagButton(page).click();await page.waitForFunction(()=>window.fixtureClipboard.length===1,{},{timeout:2000});
 const [report]=await diagCopies(page);
 assertSanitizedAdDiagnostics(report);
 assert.match(report,/^Result:\s*Confirmed by (?:Card badge|Side badge \+ CTA)\s*$/im,'report explicitly matches a supported ad method');
 assert.deepEqual(await diagSnapshot(page),before);
 assert.equal(await page.evaluate(()=>window.fixtureLegacyCopies),0);
 await assertAdSurface(page,docs,0);
});
test('ad diagnostics: clipboard denial exposes same private-safe report in a readable manual fallback',async t=>{
 const {page,docs}=await runAdDiag(t,'rail',{denied:true});
 await openAdDiag(page);assert.deepEqual(await diagCopies(page),[]);
 const before=await diagSnapshot(page);
 await diagButton(page).click();await page.waitForFunction(()=>window.fixtureClipboard.length===1,{},{timeout:2000});
 const [report]=await diagCopies(page);
 assertSanitizedAdDiagnostics(report);
 const fallback=page.getByRole('textbox',{name:'Ad diagnostics report'});
 await fallback.waitFor({state:'visible',timeout:3300});
 assert.equal(await fallback.inputValue(),report);
 assert.equal(await fallback.evaluate(el=>el.readOnly),true);
 assert.ok(await fallback.evaluate(el=>el.selectionEnd>el.selectionStart||document.activeElement===el||el.getRootNode().activeElement===el),'manual report can be focused and selected');
 assert.deepEqual(await diagSnapshot(page),before);
 await assertAdSurface(page,docs,0);
});

