// MV3 blocks inline <script> in extension pages, so this must be a file.
// Set this to your Ko-fi / Buy Me a Coffee / GitHub Sponsors link. While it is
// empty, the coffee card and the Support link stay hidden.
const DONATE_URL = 'https://ko-fi.com/empyreanlabs';
const ASK_FIRST = 100, ASK_AGAIN = 1000;   // ads skipped before asking

const $ = id => document.getElementById(id);
$('ver').textContent = 'v' + chrome.runtime.getManifest().version;

function fmtTime(s) {
  if (s < 60) return s + ' sec';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  return h + ' hr' + (r ? ' ' + r + ' min' : '');
}

chrome.storage.local.get({ slain: 0, savedSec: 0, toast: true, badge: true,
                           ask: 'pending', askAt: ASK_FIRST }, d => {
  $('count').textContent = d.slain.toLocaleString();
  $('saved').textContent = d.savedSec > 0 ? 'About ' + fmtTime(d.savedSec) + ' of ads not watched' : '';
  for (const k of ['toast', 'badge']) {
    const el = $(k);
    el.checked = d[k];
    el.addEventListener('change', () => chrome.storage.local.set({ [k]: el.checked }));
  }
  if (!DONATE_URL) return;
  $('support').href = DONATE_URL;
  $('support').hidden = false;
  if (d.ask === 'pending' && d.slain >= d.askAt) {
    $('coffeeMsg').textContent = 'YAdSlayer has skipped ' + d.slain.toLocaleString() + ' ads' +
      (d.savedSec >= 60 ? ' and saved you about ' + fmtTime(d.savedSec) : '') +
      '. If it has earned a coffee, it keeps the project going.';
    $('cSupport').href = DONATE_URL;
    $('coffee').hidden = false;
    const close = upd => { chrome.storage.local.set(upd); $('coffee').hidden = true; };
    $('cSupport').addEventListener('click', () => close({ ask: 'done' }));
    $('cNo').addEventListener('click', () => close({ ask: 'done' }));
    $('cLater').addEventListener('click', () =>
      close(d.askAt < ASK_AGAIN ? { askAt: ASK_AGAIN } : { ask: 'done' }));
  }
});
