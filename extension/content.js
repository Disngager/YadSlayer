// YAdSlayer v1.4.4 — content script · EMPYREAN LABS
(function(){
  'use strict';
  // Skip only if a copy that is still connected to the extension is running
  // here. An orphaned copy (extension was reloaded) reports false, so the
  // fresh one starts and takes over.
  if(typeof window.__yadslayer__==='function'&&window.__yadslayer__())return;
  window.__yadslayer__=()=>{try{return !!chrome.runtime.id;}catch(e){return false;}};

  // Takeover: after an extension update, background.js injects a fresh copy
  // into already-open YouTube tabs. The fresh copy announces itself on the
  // shared DOM; any older copy (orphaned, can't reach the extension) stops.
  const INST=Math.random().toString(36).slice(2);
  let dead=false;
  document.addEventListener('yadslayer-takeover',e=>{
    if(e.detail!==INST){dead=true;try{mo&&mo.disconnect();}catch(_){}}
  });
  document.dispatchEvent(new CustomEvent('yadslayer-takeover',{detail:INST}));

  // ── Config ──────────────────────────────────────────────────────────────
  const SSAI_MAX_AD_SEC=240;   // longer "ad" video = probably stitched (SSAI): never seek-to-end
  const OS_CLICK_GAP=700;      // ms between OS-click requests (don't spam the click server)
  const HUNT_TRIES=25, HUNT_GAP=120;

  const AD_SEL=[
    '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-layout',
    '.ytp-ad-progress',
    '.ytp-ad-simple-ad-badge',
    '.ytp-ad-preview-container',
  ];
  const SKIP_SEL=[
    '.ytp-skip-ad-button',            // current (2026)
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button',
    'button[id^="skip-button"]',
    '.ytp-ad-skip-button-container button',
  ];

  // ── State ───────────────────────────────────────────────────────────────
  let slain=0, osClicks=0;
  let busy=false;          // a seek/blast is in flight
  let engaged=false;       // we acted on the current ad break
  let wasAd=false;         // ad state on the previous check
  let blasting=false;      // we set playbackRate=16
  let lastOsClick=0;
  // Back-to-back ads ("pod") keep .ad-showing on the player the whole time, so
  // the break never ends between them. adGen identifies the ad currently
  // playing inside the break; timers from an earlier ad check it and bail.
  let adGen=0, adSig='', adSigDur=false, lastCT=0;
  let lastKick=0, kicksThisAd=0, pausedSince=0;
  let progAt=0, progCT=-1, unsticks=0, lastUnstick=0;

  try{
    chrome.storage.local.get({slain:0,osClicks:0,savedSec:0},d=>{slain=d.slain;osClicks=d.osClicks;savedSec=d.savedSec;updateHUD();});
  }catch(e){}
  function log(ev,data){
    try{chrome.runtime.sendMessage({type:'log',ev,data:data||{},t:Date.now()},()=>void chrome.runtime.lastError);}catch(e){}
  }
  function persist(){try{chrome.storage.local.set({slain,osClicks,savedSec});}catch(e){}}
  // Time saved: sum of the distinct ad lengths seen in a break, minus the
  // wall-clock time the break actually took. SSAI-length videos are ignored.
  let savedSec=0, breakStart=0, breakTotal=0, curAdDur=0;
  function noteAdDur(v){
    if(v&&isFinite(v.duration)&&v.duration>0&&v.duration<=SSAI_MAX_AD_SEC)curAdDur=Math.round(v.duration);
  }

  const player=()=>document.querySelector('.html5-video-player');
  const video =()=>document.querySelector('.html5-video-player video')||document.querySelector('video');

  function adPresent(){
    const p=player();
    if(p&&(p.classList.contains('ad-showing')||p.classList.contains('ad-interrupting')))return true;
    return AD_SEL.some(s=>!!document.querySelector(s));
  }

  let lastSel='';
  function ready(btn){
    if(!btn||btn.disabled||btn.offsetParent===null)return false;
    const r=btn.getBoundingClientRect();
    if(r.width<20||r.height<12)return false;
    if(r.right<=0||r.bottom<=0||r.left>=innerWidth||r.top>=innerHeight)return false;
    for(let el=btn;el&&el!==document.body;el=el.parentElement){
      const cs=getComputedStyle(el);
      if(cs.visibility==='hidden'||cs.display==='none'||parseFloat(cs.opacity)<0.5)return false;
    }
    const txt=(btn.innerText||btn.getAttribute('aria-label')||'').trim();
    if(!/skip/i.test(txt)||/\d/.test(txt))return false;     // must say Skip, not a countdown
    return true;
  }
  // Centre point must actually hit the button (not the video / ad link on top)
  function hitTest(btn){
    const r=btn.getBoundingClientRect();
    const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return !!el&&(el===btn||btn.contains(el));
  }
  function findSkipBtn(){
    for(const sel of SKIP_SEL){
      for(const btn of document.querySelectorAll(sel)){
        if(ready(btn)){lastSel=sel;return btn;}
      }
    }
    return null;
  }

  // ── Real OS click via local click server (pyautogui → isTrusted:true) ──
  // Converts the button centre from viewport CSS px to physical screen px.
  // Assumes 100% page zoom. Works windowed and fullscreen.
  // Exact viewport→screen offset, learned from any real mouse move over the page
  // (handles side panels / vertical tab strips that break the border guess).
  let scrOff=null;
  window.addEventListener('mousemove',e=>{
    if(e.isTrusted)scrOff={x:e.screenX-e.clientX,y:e.screenY-e.clientY,sx:window.screenX,sy:window.screenY};
  },{passive:true,capture:true});
  let osThisBreak=0;
  const OS_MAX_PER_BREAK=3;
  function osClick(btn){
    const now=Date.now();
    if(now-lastOsClick<OS_CLICK_GAP)return;
    // Never move the real mouse unless this tab is what you're looking at
    if(document.visibilityState!=='visible'||!document.hasFocus())return;
    if(osThisBreak>=OS_MAX_PER_BREAK)return;
    if(!hitTest(btn)){log('HIT_FAIL',{sel:lastSel});return;}
    lastOsClick=now;osThisBreak++;
    const r=btn.getBoundingClientRect();
    const dpr=window.devicePixelRatio||1;
    const border=Math.max(0,(window.outerWidth-window.innerWidth)/2);
    const chromeTop=Math.max(0,window.outerHeight-window.innerHeight-border);
    let ox=window.screenX+border, oy=window.screenY+chromeTop, how='guess';
    if(scrOff&&scrOff.sx===window.screenX&&scrOff.sy===window.screenY){ox=scrOff.x;oy=scrOff.y;how='mouse';}
    const x=Math.round((ox+r.left+r.width/2)*dpr);
    const y=Math.round((oy+r.top+r.height/2)*dpr);
    try{
      const diag={sel:lastSel,text:(btn.innerText||'').trim().slice(0,30),
        rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)],
        dpr,screenX:window.screenX,screenY:window.screenY,
        outer:[window.outerWidth,window.outerHeight],inner:[window.innerWidth,window.innerHeight],
        fs:!!document.fullscreenElement,offset:how,zoomGuess:+(window.outerWidth/window.innerWidth).toFixed(3)};
      chrome.runtime.sendMessage({type:'osClick',x,y,diag},res=>{
        void chrome.runtime.lastError;
        if(res&&res.ok){osClicks++;persist();}
      });
    }catch(e){/* extension reloaded — stale context */}
    console.log('[YAdSlayer] OS_CLICK → ('+x+','+y+') dpr='+dpr);
  }

  // ── Trusted click via chrome.debugger (no mouse, works covered/minimized) ─
  let cdpThisBreak=0, cdpBusy=false, cdpBroken=false;
  const CDP_MAX_PER_BREAK=4;
  function cdpClick(btn){
    if(cdpBusy||cdpThisBreak>=CDP_MAX_PER_BREAK)return;
    if(!hitTest(btn)){log('HIT_FAIL',{sel:lastSel,route:'cdp'});return;}
    const r=btn.getBoundingClientRect();
    const x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
    let harvest=null;
    if(cdpThisBreak===0){             // first sighting this break → snapshot the design
      const cs=getComputedStyle(btn);
      harvest={x:r.left,y:r.top,w:r.width,h:r.height,
        radius:parseFloat(cs.borderTopLeftRadius)||0,text:(btn.innerText||'').trim().slice(0,30)};
    }
    cdpBusy=true;cdpThisBreak++;
    try{
      chrome.runtime.sendMessage({type:'cdpClick',x,y,harvest},res=>{
        void chrome.runtime.lastError;
        cdpBusy=false;
        if(res&&res.ok){osClicks++;persist();log('CDP_CLICK',{x,y,sel:lastSel,hidden:document.visibilityState});}
        else{cdpBroken=true;log('CDP_FAIL',{err:res&&res.err});osClick(btn);}  // fall back to OS route
      });
    }catch(e){cdpBusy=false;}
  }

  function clickSkipBtn(){
    const btn=findSkipBtn();
    if(!btn)return false;
    btn.click();                      // synthetic — free, occasionally enough
    if(!cdpBroken)cdpClick(btn);      // primary: trusted, mouse-free
    else osClick(btn);                // fallback: vision-verified real click
    return true;
  }

  function huntSkipButton(n){
    if(n<=0||!adPresent())return;
    if(clickSkipBtn())return;      // ad-end transition is what counts the kill
    setTimeout(()=>huntSkipButton(n-1),HUNT_GAP);
  }

  function startBlast(v){
    if(blasting)return;
    blasting=true;
    const g=adGen;
    v.muted=true;
    v.playbackRate=16;
    const t=setInterval(()=>{
      if(g!==adGen){clearInterval(t);return;}          // next ad took over
      if(!adPresent()){clearInterval(t);endBlast(v);return;}
      const cv=video();                                 // re-assert: YT resets rate
      if(cv&&(cv.playbackRate!==16||!cv.muted)){try{cv.muted=true;cv.playbackRate=16;}catch(e){}}
      kick(cv);
    },250);
    setTimeout(()=>{clearInterval(t);if(g===adGen)endBlast(v);},60000);
  }
  function endBlast(v){
    if(!blasting)return;
    blasting=false;busy=false;
    try{v.playbackRate=1;v.muted=false;}catch(e){}
  }

  // Press Play the way the page does: through YouTube's own player API, so its
  // state machine resumes buffering. A bare video.play() can sit forever on an
  // ad whose data YouTube has stopped loading.
  function ytPlay(v){
    try{const pl=player();if(pl&&typeof pl.playVideo==='function'){pl.playVideo();return;}}catch(e){}
    try{const pr=v.play();if(pr&&pr.catch)pr.catch(()=>{});}catch(e){}
  }
  // An ad that makes no progress for 2 s (seeked to an end with no data, or parked
  // at 0:24/0:24 awaiting Play) gets what a manual Play press gives it: it restarts
  // from 0 and we blast it at 16x. Capped at 3 tries per ad.
  function unstick(v){
    if(!v)return;
    const now=Date.now(), ct=v.currentTime||0;
    if(progCT<0||Math.abs(ct-progCT)>0.05){progCT=ct;progAt=now;return;}
    if(now-progAt<2000||unsticks>=3||now-lastUnstick<1500)return;
    lastUnstick=now;unsticks++;
    const dur=v.duration;
    const atEnd=v.ended||(isFinite(dur)&&dur>0&&ct>=dur-1.2);
    log('AD_UNSTICK',{ct:+ct.toFixed(2),dur:isFinite(dur)?Math.round(dur):null,rs:v.readyState,paused:v.paused,ended:v.ended,atEnd,n:unsticks});
    try{
      if(atEnd)v.currentTime=0;
      v.muted=true;v.playbackRate=16;
    }catch(e){}
    ytPlay(v);
    startBlast(video()||v);
    progAt=now;
  }

  // Pre-roll that opens PAUSED (YouTube parks the ad until play is pressed):
  // seeking / 16x on a paused video does nothing. Muted play() is allowed.
  function kick(v){
    if(!v||v.ended)return;
    if(!v.paused){pausedSince=0;return;}
    const now=Date.now();
    if(!pausedSince)pausedSince=now;
    // A source that is still loading is normally paused: leave it alone
    // unless it has been stuck paused for 1.5 s+.
    if(v.readyState<2&&now-pausedSince<1500)return;
    if(now-lastKick<400||kicksThisAd>=20)return;
    lastKick=now;kicksThisAd++;
    try{
      v.muted=true;
      ytPlay(v);
      if(kicksThisAd===1)log('AD_KICK',{rs:v.readyState,t:+(v.currentTime||0).toFixed(2),ps:now-pausedSince});
    }catch(e){}
  }

  function trySeekSkip(v){
    const dur=v.duration;
    if(!dur||!isFinite(dur)||dur<=0)return false;
    // SSAI guard: if the ad is stitched into the real video, seeking to the
    // end would skip the actual content. Fall back to speed blast.
    if(dur>SSAI_MAX_AD_SEC){console.log('[YAdSlayer] long ad stream ('+Math.round(dur)+'s) — SSAI? blasting instead');return false;}
    let bEnd=0;
    try{if(v.buffered&&v.buffered.length)bEnd=v.buffered.end(v.buffered.length-1);}catch(e){}
    if(bEnd<dur-1){                       // end not loaded: a seek would stall the ad
      log('AD_NOSEEK',{buf:+bEnd.toFixed(1),dur:Math.round(dur),rs:v.readyState});
      return false;                       // -> play it at 16x instead
    }
    v.muted=true;
    v.currentTime=Math.max(0,dur-0.05);
    kick(v);
    const g=adGen;
    setTimeout(()=>{
      if(g!==adGen)return;                              // pod moved on; new ad handles itself
      if(adPresent()){
        try{v.dispatchEvent(new Event('ended'));}catch(e){}
        huntSkipButton(HUNT_TRIES);
        // If still stuck after the hunt window, blast what's left
        setTimeout(()=>{if(g!==adGen)return;if(adPresent())startBlast(video()||v);else busy=false;},HUNT_TRIES*HUNT_GAP+100);
      }else{
        try{v.muted=false;}catch(e){}
        busy=false;
      }
    },300);
    return true;
  }

  // Identity of the ad video: src + length. Pod ads swap one or both.
  function sigOf(v){
    if(!v)return '';
    return (v.currentSrc||'')+'|'+(isFinite(v.duration)&&v.duration>0?Math.round(v.duration):'?');
  }
  function nextAd(v,why){
    breakTotal+=curAdDur;curAdDur=0;
    adGen++;
    busy=false;blasting=false;            // let the new ad get its own seek/blast
    cdpThisBreak=0;osThisBreak=0;kicksThisAd=0;pausedSince=0;progCT=-1;unsticks=0;
    log('AD_NEXT',{why,dur:v&&isFinite(v.duration)?Math.round(v.duration):null,gen:adGen});
  }
  function trackAd(ad){
    if(!ad){adSig='';adSigDur=false;lastCT=0;return;}
    const v=video();if(!v)return;
    const s=sigOf(v), durKnown=isFinite(v.duration)&&v.duration>0;
    const ct=v.currentTime||0;
    if(adSig&&adSigDur&&durKnown&&s!==adSig)nextAd(v,'sig');
    else if(adSigDur&&durKnown&&lastCT>1.5&&ct<0.6&&!v.seeking)nextAd(v,'rewind');
    if(durKnown||!adSig){adSig=s;adSigDur=durKnown;}
    lastCT=ct;
  }

  // ── Popup dismissal (same as clicking the X by hand) ───────────────────
  // Only ever clicks a close / dismiss control, never the call-to-action
  // (Allow ads, Try Premium, Learn more, Subscribe ...).
  const CLOSE_RE=/^\s*(close|dismiss|no,? thanks|not now)\s*$/i;
  const popTries=new WeakMap();
  const popNoClose=new WeakSet();
  let lastPopScan=0, enfSeen=false;
  function visible(el){
    if(!el)return false;
    const r=el.getBoundingClientRect();
    if(r.width<8||r.height<8||r.bottom<=0||r.right<=0||r.left>=innerWidth||r.top>=innerHeight)return false;
    const cs=getComputedStyle(el);
    return cs.visibility!=='hidden'&&cs.display!=='none'&&parseFloat(cs.opacity)>=0.5;
  }
  function closeBtnIn(root,iconFallback){
    const cands=root.querySelectorAll('button,[role="button"],#dismiss-button');
    for(const c of cands){
      const lab=(c.getAttribute('aria-label')||c.getAttribute('title')||c.innerText||'').trim();
      if(CLOSE_RE.test(lab)||c.id==='dismiss-button'){
        const b=c.matches('button')?c:(c.querySelector('button')||c);
        if(visible(b))return b;
      }
    }
    if(iconFallback){                       // icon-only X in the top-right corner
      const rr=root.getBoundingClientRect();
      for(const c of cands){
        if((c.innerText||'').trim())continue;
        const r=c.getBoundingClientRect();
        if(r.width>=16&&r.width<=64&&r.height<=64&&r.top<rr.top+rr.height*0.25&&r.left>rr.left+rr.width*0.6&&visible(c))return c;
      }
    }
    return null;
  }
  function popupClickBtn(btn,kind,resume){
    const t=popTries.get(btn)||{n:0,t:0};
    const now=Date.now();
    if(t.n>=3||now-t.t<2500)return;
    t.n++;t.t=now;popTries.set(btn,t);
    log('POPUP_DISMISS',{kind,n:t.n,label:(btn.getAttribute('aria-label')||btn.innerText||'').trim().slice(0,24)});
    try{btn.click();}catch(e){}
    setTimeout(()=>{                         // trusted click if the synthetic one did nothing
      if(!btn.isConnected||!visible(btn)||!hitTest(btn))return;
      const r=btn.getBoundingClientRect();
      try{chrome.runtime.sendMessage({type:'cdpClick',x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),harvest:null},()=>void chrome.runtime.lastError);}catch(e){}
    },250);
    if(resume)setTimeout(()=>{               // like a person: close it, then press play if paused
      const v=video();
      if(v&&v.paused&&!v.ended&&!adPresent()){try{const pr=v.play();if(pr&&pr.catch)pr.catch(()=>{});}catch(e){}}
    },900);
  }
  function popupClick(root,kind,resume,iconFallback){
    const btn=closeBtnIn(root,iconFallback);
    if(btn){popupClickBtn(btn,kind,resume);return;}
    if(!popNoClose.has(root)){                // log the markup once so selectors can be tuned
      popNoClose.add(root);
      log('POPUP_NO_CLOSE',{kind,html:(root.outerHTML||'').replace(/\s+/g,' ').slice(0,700)});
    }
  }
  function dismissPopups(){
    const now=Date.now();
    if(now-lastPopScan<400)return;
    lastPopScan=now;
    // 1) "Ad blockers are not allowed" dialog
    let enf=null;
    for(const d of document.querySelectorAll('ytd-enforcement-message-view-model,tp-yt-paper-dialog,yt-dialog,[role="dialog"]')){
      if(!visible(d))continue;
      if(/ad blockers?\s+(are\s+)?not allowed|you may be using an ad blocker/i.test(d.textContent||'')){enf=d;break;}
    }
    if(enf){
      if(!enfSeen){
        enfSeen=true;const v=video();
        log('ENFORCEMENT_SEEN',{ad:adPresent(),engaged,wasAd,adGen,paused:v?v.paused:null,rs:v?v.readyState:null,
          rate:v?v.playbackRate:null,muted:v?v.muted:null,ct:v?+(v.currentTime||0).toFixed(1):null,
          page:location.pathname+location.search.slice(0,24)});
      }
      popupClick(enf,'enforcement',true,true);
    }else enfSeen=false;
    // 2) Premium / promo bars and banners
    for(const r of document.querySelectorAll('ytd-mealbar-promo-renderer,yt-mealbar-promo-renderer,ytd-banner-promo-renderer')){
      if(visible(r))popupClick(r,'promo',false,false);
    }
    // 3) in-player ad overlay cards (the X on the corner card)
    for(const b of document.querySelectorAll('.ytp-ad-overlay-close-button,.ytp-ad-overlay-close-container')){
      if(visible(b))popupClickBtn(b,'ad-overlay',false);
    }
  }

  function check(){
    if(dead)return;
    dismissPopups();
    const ad=adPresent();

    // Ad break just ended → count it (once) and restore audio/speed
    if(wasAd&&!ad){
      if(engaged){
        const total=breakTotal+curAdDur;
        savedSec+=Math.max(0,Math.round(total-(Date.now()-breakStart)/1000));
        slain++;persist();updateHUD();flashHUD();console.log('[YAdSlayer] SLAIN #'+slain);}
      log('AD_END',{counted:engaged});
      engaged=false;busy=false;osThisBreak=0;cdpThisBreak=0;cdpBroken=false;
      try{chrome.runtime.sendMessage({type:'adEnd'},()=>void chrome.runtime.lastError);}catch(e){}
      const v=video();if(v)endBlast(v);
    }
    if(ad&&!wasAd){const v0=video();breakStart=Date.now();breakTotal=0;curAdDur=0;adSig='';adSigDur=false;lastCT=0;kicksThisAd=0;pausedSince=0;progCT=-1;unsticks=0;log('AD_START',{dur:v0?Math.round(v0.duration):null,paused:v0?v0.paused:null,rs:v0?v0.readyState:null});}
    trackAd(ad);
    if(ad)noteAdDur(video());
    wasAd=ad;
    if(!ad)return;

    engaged=true;
    kick(video());
    if(clickSkipBtn())return;     // fastest path, every tick
    unstick(video());
    if(busy)return;
    const v=video();
    if(!v)return;
    busy=true;
    if(!trySeekSkip(v))startBlast(v);
  }

  // ── Triggers ────────────────────────────────────────────────────────────
  let dbnc=null;
  const mo=new MutationObserver(()=>{clearTimeout(dbnc);dbnc=setTimeout(check,60);});
  mo
    .observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
  // Media events don't bubble, but capture on document sees them.
  ['loadedmetadata','durationchange','emptied'].forEach(evt=>
    document.addEventListener(evt,e=>{
      if(dead||!(e.target instanceof HTMLVideoElement))return;
      if(adPresent()){clearTimeout(dbnc);dbnc=setTimeout(check,30);}
    },true));
  (function tick(){if(dead)return;check();setTimeout(tick,adPresent()?250:1500);})();

  // ── HUD ─────────────────────────────────────────────────────────────────
  // Skip toast: small, inside the video player, fades out. No permanent overlay.
  // Toggle in the toolbar popup (settings.toast). The running total lives on
  // the toolbar icon badge instead of the page.
  let showToast=true;
  try{
    chrome.storage.local.get({toast:true},d=>{showToast=d.toast;});
    chrome.storage.onChanged.addListener(c=>{if(c.toast)showToast=c.toast.newValue;});
  }catch(e){}
  function updateHUD(){}
  function flashHUD(){
    if(!showToast)return;
    const p=player();if(!p)return;
    let t=document.getElementById('yad-toast');
    if(!t){
      t=document.createElement('div');t.id='yad-toast';
      t.style.cssText='position:absolute;top:14px;left:14px;z-index:60;pointer-events:none;'+
        'background:rgba(15,15,15,.78);color:#f1f1f1;font:500 12px/1 Roboto,Arial,sans-serif;'+
        'padding:7px 11px;border-radius:14px;opacity:0;transform:translateY(-4px);'+
        'transition:opacity .25s ease,transform .25s ease;backdrop-filter:blur(4px);';
      p.appendChild(t);
    }
    t.textContent='Ad skipped \u00b7 '+slain;
    requestAnimationFrame(()=>{t.style.opacity='1';t.style.transform='none';});
    clearTimeout(t._h);
    t._h=setTimeout(()=>{t.style.opacity='0';t.style.transform='translateY(-4px)';},2200);
  }
  try{const old=document.getElementById('yad-hud');if(old)old.remove();}catch(e){}
})();
