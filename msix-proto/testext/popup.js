const o=document.getElementById('o');
const t0=performance.now();
chrome.runtime.sendNativeMessage('com.empyreanlabs.yadslayer',{type:'ping',from:'chrome'},r=>{
  const ms=Math.round(performance.now()-t0);
  if(chrome.runtime.lastError){o.style.color='#f88';o.textContent='FAIL ('+ms+' ms): '+chrome.runtime.lastError.message;}
  else o.textContent='PASS ('+ms+' ms)\n'+JSON.stringify(r,null,2);
});
