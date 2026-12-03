// YAdSlayer v1.3 — service worker
//
// Route 1 (primary): chrome.debugger → Input.dispatchMouseEvent.
//   Trusted click (isTrusted:true) delivered straight into the tab. Does NOT
//   move your mouse, and works with the window covered, minimized or the tab
//   in the background. Chrome shows a "started debugging" bar while attached;
//   we attach only during an ad break and detach right after.
// Route 2 (fallback): local click server (vision engine) → real OS click,
//   visually verified against the Skip Ad templates.
const BASE = 'http://127.0.0.1:8731';
const attached = new Set();

async function attach(tabId) {
  if (attached.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, '1.3');
  attached.add(tabId);
}
async function detach(tabId) {
  if (!attached.has(tabId)) return;
  attached.delete(tabId);
  try { await chrome.debugger.detach({ tabId }); } catch (e) {}
}
chrome.debugger.onDetach.addListener(src => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener(id => attached.delete(id));

const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);

// Grab just the skip button (works even if the window is covered) and hand it
// to the vision engine, which adds it as a template if it's a new design.
async function harvest(tabId, h) {
  try {
    const shot = await withTimeout(chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot',
      { format: 'png', clip: { x: h.x, y: h.y, width: h.w, height: h.h, scale: 1 } }), 500);
    if (shot && shot.data) post('/template', { png: shot.data, radius: h.radius, text: h.text }).catch(() => {});
  } catch (e) {}
}

async function cdpClick(tabId, x, y, h) {
  await attach(tabId);
  if (h) await harvest(tabId, h);   // must happen before the click removes the button
  const send = (type, extra) => chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent',
    Object.assign({ type, x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' }, extra || {}));
  await send('mouseMoved', { button: 'none', buttons: 0 });
  await send('mousePressed');
  await send('mouseReleased', { buttons: 0 });
}

function post(path, body) {
  return fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  if (!msg) return;

  if (msg.type === 'log') {
    post('/log', msg).catch(() => {});
    sendResponse({});
    return;
  }
  if (msg.type === 'adEnd') {
    if (tabId != null) setTimeout(() => detach(tabId), 1500);
    sendResponse({});
    return;
  }
  if (msg.type === 'cdpClick') {
    cdpClick(tabId, msg.x, msg.y, msg.harvest)
      .then(() => sendResponse({ ok: true }))
      .catch(e => sendResponse({ ok: false, err: String(e) }));
    return true;
  }
  if (msg.type === 'osClick') {
    post('/click', { x: msg.x, y: msg.y, diag: msg.diag || {} })
      .then(r => r.json().catch(() => ({})).then(j => sendResponse({ ok: r.ok && j.ok !== false })))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});


// Running total on the toolbar icon (replaces the old on-page HUD).
function fmt(n){return n>=10000?Math.floor(n/1000)+'k':n>=1000?(n/1000).toFixed(1).replace(/\.0$/,'')+'k':String(n);}
function paintBadge(){
  chrome.storage.local.get({slain:0,badge:true},d=>{
    chrome.action.setBadgeBackgroundColor({color:'#2b2b2b'});
    try{chrome.action.setBadgeTextColor({color:'#ffffff'});}catch(e){}
    chrome.action.setBadgeText({text:d.badge&&d.slain?fmt(d.slain):''});
  });
}
chrome.storage.onChanged.addListener(c=>{if(c.slain||c.badge)paintBadge();});
chrome.runtime.onStartup.addListener(paintBadge);
chrome.runtime.onInstalled.addListener(paintBadge);
paintBadge();

// After install/update, push the new content script into YouTube tabs that are
// already open, so nobody has to refresh. The old copy stops itself (takeover).
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['*://*.youtube.com/*'] });
  for (const t of tabs) {
    if (t.discarded) continue;
    chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] }).catch(() => {});
  }
});
