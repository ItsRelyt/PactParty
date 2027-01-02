const CFG = window.PACT_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/* Intl formatters are surprisingly expensive on a mid-range phone and every render asks for
   the same timestamps and totals again, so keep a small bounded memo of the results. */
const _memo=new Map();
function memoFmt(k,make){let v=_memo.get(k);if(v===undefined){v=make();if(_memo.size>3000)_memo.clear();_memo.set(k,v);}return v;}
const fmt = n => {const v=Number(n);return memoFmt('f'+v,()=>v.toLocaleString(undefined,{maximumFractionDigits:2}));};
const initials = n => (n||'?').trim().split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase();
const dshort = d => memoFmt('s'+String(d),()=>new Date(d).toLocaleDateString(undefined,{day:'numeric',month:'short'}));
const tm = d => memoFmt('t'+String(d),()=>new Date(d).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}).toLowerCase());
function ago(d){const s=(Date.now()-new Date(d))/1000;if(s<60)return'now';if(s<3600)return Math.floor(s/60)+'m';if(s<86400)return Math.floor(s/3600)+'h';if(s<7*86400)return Math.floor(s/86400)+'d';return dshort(d);}
const TZ=(()=>{try{return Intl.DateTimeFormat().resolvedOptions().timeZone||null}catch(e){return null}})();
const pad2=n=>String(n).padStart(2,'0');
const localISO=d=>`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
// Calendar-day number from a Date's local Y/M/D, so day gaps stay exact across DST changes.
const dayNum=d=>{const x=new Date(d);return Date.UTC(x.getFullYear(),x.getMonth(),x.getDate())/86400000;};
const fullTime=d=>memoFmt('u'+String(d),()=>new Date(d).toLocaleString(undefined,{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}));
function toast(m,ms=2600){
  if(undoDel)finalizeUndo();
  const t=$('#toast');t.textContent=m;t.classList.remove('has-act');toast.undoFn=null;
  t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),ms);
}
function loadErr(err){
  const msg=String(err?.message||err||'');
  if(/paus|wake|inactiv|resume/i.test(msg)||err?.status===503)
    return 'Supabase project is paused — free projects pause after 7 days of inactivity. Resume it in Supabase, then reload.';
  if(/failed to fetch|network|fetch|offline/i.test(msg)||err?.status>=500||!navigator.onLine)
    return 'Supabase is unreachable. Check your connection, or resume a paused free-tier project in Supabase, then reload.';
  return msg?'Could not load data: '+msg:'Could not load data. Check your connection or Supabase project status.';
}
function finalizeUndo(){
  if(!undoDel)return;
  const d=undoDel;undoDel=null;clearTimeout(d.timer);
  const t=$('#toast');clearTimeout(toast.t);toast.undoFn=null;t.classList.remove('show','has-act');t.textContent='';
  sb.from('sets').delete().eq('id',d.row.id).then(({error})=>{
    if(error){S.sets.splice(Math.min(d.idx,S.sets.length),0,d.row);touch();render();toast(error.message);}
  });
}
function showUndoToast(m,onUndo,ms=5000){
  const t=$('#toast');clearTimeout(toast.t);toast.undoFn=null;
  t.innerHTML=`<span>${esc(m)}</span><button class="toast-act" type="button">Undo</button>`;
  t.classList.add('has-act','show');
  t.querySelector('.toast-act').onclick=()=>{clearTimeout(toast.t);toast.undoFn=null;t.classList.remove('show');onUndo();};
  toast.undoFn=()=>{toast.undoFn=null;t.classList.remove('show');finalizeUndo();};
  toast.t=setTimeout(toast.undoFn,ms);
}
function deleteEntry(id){
  const idx=S.sets.findIndex(s=>s.id===id);if(idx<0)return;
  if(!confirm('Delete this entry?'))return;
  if(undoDel)finalizeUndo();
  const row=S.sets.splice(idx,1)[0];
  touch(); render();
  showUndoToast('Entry deleted',()=>{
    undoDel=null;S.sets.splice(Math.min(idx,S.sets.length),0,row);
    touch(); render();toast('Entry restored');
  });
  undoDel={row,idx,timer:toast.t};
}
const svg=(d,x='')=>`<svg class="i" viewBox="0 0 24 24" ${x}>${d}</svg>`;
const ICON={
  search:svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
 send:svg('<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>'),
 img:svg('<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7M16 5h6M19 2v6M21 15l-5-5L5 21"/>'),
 out:svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>'),
 edit:svg('<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
 link:svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
 plus:svg('<path d="M12 5v14M5 12h14"/>'),
 heart:'<svg viewBox="0 0 24 24"><path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21.5l8.8-8.8a5 5 0 0 0 0-7.1z"/></svg>',
 chat:'<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12z"/></svg>',
 trash:'<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
 lock:svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
 globe:svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
 bell:svg('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>'),
 trophy:svg('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>')
};

const BLOB={"happy": "<svg class=\"blob blob-happy\" viewBox=\"39 37 207 209\" aria-hidden=\"true\"><g class=\"b-body\"><path d=\"M146.6 241.2C138.0 241.5 129.1 240.8 120.8 238.9C112.4 237.1 104.0 234.0 96.4 230.1C88.9 226.1 81.5 221.1 75.2 215.3C68.9 209.5 63.2 202.6 58.7 195.4C54.1 188.1 50.5 180.0 48.1 171.8C45.6 163.6 44.3 154.8 44.0 146.2C43.8 137.6 44.7 128.8 46.5 120.4C48.4 112.1 51.2 103.6 55.1 96.0C59.0 88.4 64.0 81.0 69.7 74.7C75.5 68.3 82.3 62.5 89.4 57.9C96.6 53.3 104.7 49.5 112.9 46.9C121.0 44.3 129.8 42.9 138.4 42.5C146.9 42.1 155.8 42.7 164.2 44.6C172.5 46.4 180.9 49.6 188.4 53.6C196.0 57.6 203.3 62.8 209.5 68.6C215.7 74.5 221.3 81.5 225.8 88.8C230.3 96.1 233.9 104.2 236.3 112.4C238.8 120.6 240.2 129.4 240.6 137.9C241.0 146.5 240.4 155.4 238.7 163.8C236.9 172.1 234.0 180.6 230.2 188.2C226.3 195.8 221.3 203.2 215.5 209.5C209.8 215.9 202.8 221.5 195.6 226.1C188.4 230.6 180.3 234.4 172.1 236.9C163.9 239.4 155.1 240.8 146.6 241.2Z\" fill=\"url(#blobY) #fee02d\"/><path d=\"M92.8 124.7C92.4 117.3 113.2 111.3 116.1 124.9\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"6.4\" stroke-linecap=\"round\"/><path d=\"M190.3 124.7C191.9 115.6 167 113.6 167.1 125.2\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"6.2\" stroke-linecap=\"round\"/><path d=\"M125.7 144.8C131.4 154.3 150.3 155.6 157.3 144.8\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"6.3\" stroke-linecap=\"round\"/></g></svg>", "sleeping": "<svg class=\"blob blob-sleeping\" viewBox=\"353 24 255 222\" aria-hidden=\"true\"><g class=\"b-body\"><path d=\"M476.2 241.1C469.6 241.1 463.0 241.1 456.5 241.0C449.9 240.9 443.3 240.8 436.7 240.5C430.1 240.2 423.5 240.0 417.0 239.2C410.5 238.5 403.8 237.8 397.5 236.2C391.1 234.6 384.5 232.9 378.9 229.7C373.3 226.5 367.4 222.3 363.9 217.2C360.3 212.0 357.9 205.0 357.7 198.8C357.5 192.6 360.3 185.9 362.8 179.9C365.3 174.0 370.2 168.9 372.7 162.9C375.2 156.8 375.8 150.1 377.8 143.8C379.9 137.6 381.8 131.2 384.8 125.4C387.8 119.6 391.6 114.0 395.8 109.0C400.0 104.0 404.9 99.4 410.1 95.4C415.3 91.4 421.1 88.1 427.0 85.2C432.9 82.4 439.2 80.1 445.5 78.5C451.9 77.0 458.5 76.3 465.1 76.1C471.6 75.9 478.3 76.3 484.7 77.4C491.2 78.4 497.7 80.2 503.8 82.5C509.9 84.9 515.9 87.8 521.4 91.4C526.9 94.9 532.1 99.2 536.6 103.9C541.2 108.5 545.2 113.9 548.7 119.4C552.2 125.0 554.8 131.1 557.4 137.1C560.1 143.1 561.5 149.8 564.6 155.5C567.7 161.3 572.6 166.0 576.0 171.6C579.3 177.2 583.4 182.9 584.7 189.1C585.9 195.3 585.7 202.7 583.6 208.6C581.5 214.5 576.8 220.1 572.0 224.3C567.1 228.4 560.7 231.1 554.6 233.4C548.5 235.6 541.8 236.7 535.3 237.7C528.8 238.8 522.2 239.3 515.7 239.8C509.1 240.3 502.5 240.5 496.0 240.7C489.4 240.9 482.8 241.0 476.2 241.1Z\" fill=\"url(#blobY) #fee02d\"/><path d=\"M445.1 156.9C440 168.4 420.9 166.6 416.9 157.6\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"6\" stroke-linecap=\"round\"/><path d=\"M485.7 157.3C491.2 168.4 509.6 166.5 513.8 157.4\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"6.1\" stroke-linecap=\"round\"/></g><g class=\"zzs\" fill=\"#0c2347\"><path class=\"zz\" d=\"M525 67L540 67L540 71L525 71Z M525 79L540 79L540 83L525 83Z M533.4 70.4L540 70.4L531.6 79.6L525 79.6Z\"/><path class=\"zz zz2\" d=\"M550 50L567 50L567 54.3L550 54.3Z M550 64.7L567 64.7L567 69L550 69Z M560.6 53.7L567 53.7L556.4 65.3L550 65.3Z\"/><path class=\"zz zz3\" d=\"M579 29L603 29L603 35.1L579 35.1Z M579 49.9L603 49.9L603 56L579 56Z M594.6 34.5L603 34.5L587.4 50.5L579 50.5Z\"/></g></svg>", "waving": "<svg class=\"blob blob-waving\" viewBox=\"16 349 226 208\" aria-hidden=\"true\"><g class=\"b-body\"><path d=\"M148.1 552.0C143.5 552.2 138.8 552.0 134.2 551.6C129.7 551.1 125.1 550.3 120.6 549.1C116.2 547.9 111.8 546.4 107.5 544.6C103.3 542.8 99.1 540.7 95.2 538.3C91.3 535.9 87.5 533.1 84.0 530.1C80.5 527.2 77.1 523.9 74.1 520.5C71.0 517.0 68.2 513.3 65.7 509.5C63.2 505.6 61.1 501.4 59.1 497.3C57.0 493.2 55.8 488.6 53.2 484.8C50.7 481.0 46.8 478.1 43.8 474.6C40.8 471.2 37.7 467.7 35.0 463.9C32.4 460.2 30.0 456.2 27.9 452.0C25.9 447.9 23.9 443.6 22.8 439.2C21.8 434.8 20.7 429.6 21.7 425.5C22.8 421.3 25.8 416.2 29.3 414.4C32.7 412.7 38.8 413.2 42.5 415.0C46.3 416.7 49.2 424.2 51.9 425.0C54.6 425.9 57.0 423.3 58.9 420.3C60.9 417.3 61.7 411.5 63.6 407.2C65.4 403.0 67.6 398.9 70.0 395.0C72.5 391.1 75.3 387.4 78.4 384.0C81.5 380.6 84.8 377.3 88.4 374.4C91.9 371.5 95.7 368.8 99.7 366.5C103.7 364.1 107.9 362.1 112.2 360.5C116.5 358.8 120.9 357.5 125.4 356.5C129.9 355.5 134.5 354.8 139.1 354.6C143.7 354.3 148.4 354.4 153.0 354.8C157.6 355.2 162.2 355.9 166.6 357.0C171.1 358.1 175.5 359.6 179.8 361.3C184.0 363.1 188.2 365.1 192.1 367.5C196.1 369.9 199.9 372.6 203.4 375.6C206.9 378.6 210.2 381.9 213.2 385.4C216.2 388.8 219.0 392.6 221.5 396.5C223.9 400.3 226.1 404.4 228.0 408.6C229.9 412.8 231.5 417.2 232.9 421.6C234.2 426.0 235.2 430.5 236.0 435.1C236.8 439.6 237.2 444.3 237.4 448.9C237.6 453.5 237.5 458.1 237.2 462.7C236.8 467.3 236.2 471.9 235.3 476.4C234.4 480.9 233.2 485.4 231.6 489.8C230.1 494.1 228.2 498.4 226.1 502.5C224.0 506.6 221.6 510.6 218.9 514.3C216.2 518.0 213.2 521.6 209.9 524.8C206.7 528.1 203.2 531.2 199.5 534.0C195.9 536.7 192.0 539.3 187.9 541.5C183.9 543.6 179.6 545.5 175.2 547.0C170.9 548.5 166.4 549.7 161.8 550.5C157.3 551.4 152.7 551.9 148.1 552.0Z\" fill=\"url(#blobY) #fee02d\"/><g class=\"b-eyes\"><ellipse cx=\"111.3\" cy=\"429.2\" rx=\"12.6\" ry=\"14.4\" fill=\"#0c2347\"/><circle cx=\"114.6\" cy=\"423.9\" r=\"3.9\" fill=\"#ffffff\"/><ellipse cx=\"179.3\" cy=\"429.2\" rx=\"12.6\" ry=\"14.4\" fill=\"#0c2347\"/><circle cx=\"182.4\" cy=\"423.9\" r=\"3.9\" fill=\"#ffffff\"/></g><path d=\"M131.1 450.1C137 459.8 153.9 458.7 158.7 450.2\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"5.9\" stroke-linecap=\"round\"/></g></svg>", "loading": "<svg class=\"blob blob-loading\" viewBox=\"348 381 250 178\" aria-hidden=\"true\"><g class=\"b-body\"><path d=\"M472.3 554.1C465.5 554.1 458.6 554.0 451.8 553.8C445.0 553.6 438.1 553.4 431.3 553.0C424.5 552.5 417.6 552.1 410.9 551.1C404.1 550.2 397.2 549.2 390.7 547.3C384.2 545.4 377.3 543.3 371.7 539.7C366.1 536.1 360.1 531.4 356.9 525.8C353.8 520.1 352.4 512.5 353.0 506.0C353.5 499.5 357.0 492.9 360.2 487.0C363.3 481.0 368.8 476.1 371.8 470.1C374.9 464.1 376.0 457.1 378.4 450.7C380.8 444.3 382.9 437.7 386.2 431.8C389.5 425.9 393.6 420.2 398.2 415.2C402.9 410.2 408.2 405.7 413.9 401.9C419.5 398.2 425.8 395.1 432.2 392.7C438.5 390.3 445.3 388.7 452.0 387.6C458.7 386.5 465.6 386.0 472.4 386.1C479.2 386.2 486.2 386.9 492.8 388.3C499.5 389.6 506.1 391.7 512.4 394.3C518.7 397.0 524.8 400.3 530.3 404.2C535.8 408.2 541.0 412.9 545.5 418.0C549.9 423.1 553.8 428.9 557.1 434.9C560.4 440.8 562.3 447.5 565.2 453.7C568.1 459.9 570.8 466.2 574.5 471.9C578.2 477.6 584.2 481.9 587.4 487.8C590.5 493.7 593.2 500.7 593.4 507.2C593.5 513.7 591.7 521.3 588.4 526.8C585.0 532.4 578.9 536.9 573.2 540.4C567.5 543.8 560.6 545.7 554.0 547.5C547.5 549.3 540.6 550.1 533.8 550.9C527.0 551.8 520.2 552.3 513.4 552.8C506.5 553.2 499.7 553.4 492.9 553.7C486.0 553.9 479.2 554.0 472.3 554.1Z\" fill=\"url(#blobY) #fee02d\"/><g class=\"b-eyes\"><ellipse cx=\"433.6\" cy=\"454.9\" rx=\"13.4\" ry=\"15.4\" fill=\"#0c2347\"/><circle cx=\"436.8\" cy=\"449.3\" r=\"4.3\" fill=\"#ffffff\"/><ellipse cx=\"504.4\" cy=\"455\" rx=\"13.6\" ry=\"15.4\" fill=\"#0c2347\"/><circle cx=\"507.4\" cy=\"449.3\" r=\"4.3\" fill=\"#ffffff\"/></g><path d=\"M455.2 476.1C460.3 484.5 476.1 485.4 482.2 476.1\" fill=\"none\" stroke=\"#0c2347\" stroke-width=\"5.9\" stroke-linecap=\"round\"/></g></svg>"};

if(!CFG.supabaseUrl || CFG.supabaseUrl.includes('YOUR')){ $('#setup').classList.remove('hidden'); throw new Error('Supabase not configured'); }
const sb = supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);

/* ---------- motion ---------- */
const REDUCED=matchMedia('(prefers-reduced-motion: reduce)').matches;
const prevVals={};
function runCounts(){
  document.querySelectorAll('#main [data-count]').forEach(el=>{
    const to=+el.dataset.count, key=el.dataset.key||'', from=key in prevVals?prevVals[key]:0; prevVals[key]=to;
    el.textContent=fmt(to);
    if(REDUCED||from===to||!to)return;
    const whole=Number.isInteger(to)&&Number.isInteger(from), dur=Math.min(1100,500+Math.abs(to-from)*.4), t0=performance.now();
    const step=now=>{const k=Math.min(1,(now-t0)/dur), v=from+(to-from)*(1-Math.pow(1-k,4)); el.textContent=fmt(whole?Math.round(v):v); if(k<1&&el.isConnected)requestAnimationFrame(step); else el.textContent=fmt(to);};
    requestAnimationFrame(step);
  });
}
const seenSets=new Set(), seenMsgs=new Set(); let seeded=false, NEWS=new Set(), NEWM=new Set(), popId=null;

/* ---------- pact types ---------- */
const SET_VERB='did a set of';
const ACT={
 pushups:{label:'Push-ups',unit:'push-ups',short:'reps',chips:[5,10,15,20,25,30],target:20000,step:1,verb:SET_VERB,emoji:'💪',blurb:'Classic strength crew — log sets as you go'},
 pullups:{label:'Pull-ups',unit:'pull-ups',short:'reps',chips:[3,5,8,10,12,15],target:5000,step:1,verb:SET_VERB,emoji:'🧗',blurb:'Upper-body grind, counted in reps'},
 situps:{label:'Sit-ups',unit:'sit-ups',short:'reps',chips:[10,20,30,40,50,60],target:10000,step:1,verb:SET_VERB,emoji:'🧘',blurb:'Core work, one set at a time'},
 squats:{label:'Squats',unit:'squats',short:'reps',chips:[10,20,30,40,50,75],target:15000,step:1,verb:SET_VERB,emoji:'🦵',blurb:'Leg day, every day'},
 study:{label:'Study hours',unit:'hours',short:'hrs',chips:[0.5,1,1.5,2,3,4],target:200,step:0.25,verb:'studied for',emoji:'📖',blurb:'Track focused hours toward a goal'},
 reading:{label:'Reading',unit:'pages',short:'pages',chips:[5,10,20,30,40,50],target:3000,step:1,verb:'read',emoji:'📚',blurb:'Chip away at a page count together'},
 running:{label:'Running',unit:'km',short:'km',chips:[1,2,3,5,8,10],target:500,step:0.1,verb:'ran',emoji:'🏃',blurb:'Rack up the kilometres as a crew'},
 custom:{label:'Custom',unit:'units',short:'',chips:[1,5,10,25,50,100],target:1000,step:'any',verb:'logged',emoji:'✨',blurb:'Any goal, your own unit and pace'}
};
/* For custom activities we don't have a fixed unit/verb/scale, so we infer
   sensible ones from what the person actually typed in, instead of always
   falling back to generic "units"/"logged". */
function guessVerb(unit){
  const u=(unit||'').toLowerCase();
  if(/hour|hr|minute|min\b/.test(u))return 'spent';
  if(/page|chapter|book/.test(u))return 'read';
  if(/mile|km|lap|meter|metre/.test(u))return 'covered';
  if(/word/.test(u))return 'wrote';
  if(/song|track|piece/.test(u))return 'practiced';
  if(/call|session|meeting|class/.test(u))return 'completed';
  if(/rep|set\b/.test(u))return SET_VERB;
  return 'logged';
}
function niceRound(n){
  if(n<=0)return 0;
  const mag=Math.pow(10,Math.floor(Math.log10(n)));
  const steps=[1,2,2.5,5,10];
  let best=steps[0]*mag;
  for(const s of steps){const v=s*mag; if(Math.abs(v-n)<Math.abs(best-n))best=v;}
  return best<1?Math.round(best*100)/100:best<10?Math.round(best*10)/10:Math.round(best);
}
function niceChips(target){
  target=Math.max(0.01,+target||1);
  if(target<=12){
    const n=Math.max(1,Math.round(target)), out=[];
    for(let i=1;i<=Math.min(6,n);i++)out.push(i);
    while(out.length<6)out.push(out[out.length-1]+1);
    return out;
  }
  const uniq=[...new Set([0.01,0.02,0.05,0.1,0.2,0.4].map(f=>niceRound(target*f)))].filter(v=>v>0);
  return uniq.length>=4?uniq.slice(0,6):[1,5,10,25,50,100];
}
const act=p=>{
  const base=ACT[p?.activity];
  if(base)return base;
  if(!p)return ACT.custom;
  return {...ACT.custom,verb:guessVerb(p.unit),chips:niceChips(p.target)};
};
const isSetType=p=>act(p).verb===SET_VERB;
const pactEmoji=p=>p?.icon||ACT[p?.activity]?.emoji||'✨';
const ICON_CHOICES=['✨','🔥','💪','🏃','📚','📖','🧘','🦵','🎯','🎸','☕','💧','🚴','🏊','🌱','🥗'];
const ushort=p=>act(p).short||String(p.unit).slice(0,6);
const phrase=(p,n)=>isSetType(p)?`<span class="sub">did a set of</span> <span class="reps">${fmt(n)}</span>`:`<span class="sub">${act(p).verb}</span> <span class="reps">${fmt(n)}</span> <span class="sub">${esc(p.unit)}</span>`;

/* ---------- state ---------- */
let me=null, authUser=null, isAdmin=false, S={profiles:[],pacts:[],members:[],sets:[],reactions:[],comments:[],messages:[],bans:[],notifications:[]};
let curId=null, P=null, PS=[], PM=[], PMSG=[], rulesEdit=null, rulesPactId=null, pendingRulesOpen=null, rt=null;
let openComments=new Set(), boardWin='today', draft=null, pendingKind=null, viewUser=null, viewPact=null, feedFilter='all', feedLimit=0, pickSig='';
let undoDel=null, editEntry=null, feedQ='', boardQ='', chatNew=false, chatPinned=true, chatJumping=false, chatJumpingT=null, focusChat=false;
const likeBusy=new Set(); let joinBusy=false;
let qInputT=null;
/* ---------- in-flight form drafts (kept across an update reload) ---------- */
let inflight=0, pendingDraftFields=null;
const DRAFT_KEY='pp-form-draft';
function trackBusy(p){inflight++;return Promise.resolve(p).finally(()=>{inflight--;});}
function saveFormDrafts(){
  try{
    const fields=[];
    document.querySelectorAll('#main input:not([type=file]),#main textarea').forEach(el=>{
      const k=el.id||(el.dataset.ci?('ci:'+el.dataset.ci):'');
      if(k&&el.value) fields.push({k,v:el.value});
    });
    const d={hash:location.hash,feedQ,boardQ,fields,rules:rulesEdit?{pid:rulesPactId,rows:rulesEdit.map(r=>({t:r.t||'',d:r.d||''}))}:null,at:Date.now()};
    if(!fields.length&&!d.rules&&!feedQ&&!boardQ){sessionStorage.removeItem(DRAFT_KEY);return;}
    sessionStorage.setItem(DRAFT_KEY,JSON.stringify(d));
  }catch(e){}
}
function takeFormDrafts(){
  let d=null;
  try{d=JSON.parse(sessionStorage.getItem(DRAFT_KEY)||'null');sessionStorage.removeItem(DRAFT_KEY);}catch(e){}
  if(!d||d.hash!==location.hash||!me)return null;
  if(d.feedQ)feedQ=d.feedQ;
  if(d.boardQ)boardQ=d.boardQ;
  if(d.rules&&d.rules.pid&&S.pacts.some(x=>x.id===d.rules.pid)){rulesPactId=d.rules.pid;rulesEdit=(d.rules.rows||[]).map(r=>({t:r.t||'',d:r.d||''}));}
  pendingDraftFields=d.fields||[];
  return d;
}
function applyDraftFields(){
  if(!pendingDraftFields)return;
  const fs=pendingDraftFields;pendingDraftFields=null;
  fs.forEach(({k,v})=>{
    const el=k.startsWith('ci:')?document.querySelector(`[data-ci="${k.slice(3)}"]`):document.getElementById(k);
    if(el&&!el.value)el.value=v;
  });
  const si=$('#chatIn'); if(si) $('#chatSend')?.classList.toggle('ready',!!si.value.trim());
  const rp=$('#reps'); if(rp) document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c.dataset.pick===rp.value));
}

let dataVer=0, cacheVer=-1, cacheMap={}, statCache=new Map();
function touch(){dataVer++;}
function cached(k,make){ if(cacheVer!==dataVer){cacheVer=dataVer;cacheMap={};statCache.clear();} return cacheMap[k]||(cacheMap[k]=make()); }
function memoStat(k,make){ const ck=dataVer+'|'+k; if(statCache.has(ck))return statCache.get(ck); const v=make(); statCache.set(ck,v); return v; }
const profMap=()=>cached('prof',()=>new Map(S.profiles.map(p=>[p.id,p])));
const pactMap=()=>cached('pact',()=>new Map(S.pacts.map(p=>[p.id,p])));
const setMap=()=>cached('set',()=>new Map(S.sets.map(s=>[s.id,s])));
const reactBySet=()=>cached('react',()=>{const m=new Map();S.reactions.forEach(r=>{let a=m.get(r.set_id);if(!a)m.set(r.set_id,a=[]);a.push(r);});return m;});
const commentBySet=()=>cached('cmt',()=>{const m=new Map();S.comments.forEach(c=>{let a=m.get(c.set_id);if(!a)m.set(c.set_id,a=[]);a.push(c);});return m;});
const membersByPact=()=>cached('mem',()=>{const m=new Map();S.members.forEach(x=>{let a=m.get(x.pact_id);if(!a)m.set(x.pact_id,a=[]);a.push(x);});return m;});
const setsByPact=()=>cached('setsBy',()=>{const m=new Map();S.sets.forEach(s=>{let a=m.get(s.pact_id);if(!a)m.set(s.pact_id,a=[]);a.push(s);});return m;});
const msgsByPact=()=>cached('msgsBy',()=>{const m=new Map();S.messages.forEach(s=>{let a=m.get(s.pact_id);if(!a)m.set(s.pact_id,a=[]);a.push(s);});return m;});
const myMembership=()=>cached('mine',()=>{const m=new Map();if(me)S.members.forEach(x=>{if(x.user_id===me.id)m.set(x.pact_id,x);});return m;});
const isMemberOf=id=>!!me&&myMembership().has(id);
const isOwnerOf=id=>!!me&&myMembership().get(id)?.role==='owner';
const canManage=p=>!!p&&(isOwnerOf(p.id)||(isAdmin&&p.is_public));
const myPacts=()=>S.pacts.filter(p=>isMemberOf(p.id));
function setCtx(){
  if(!me)return;
  const mine=myPacts(); let id=curId;
  if(!mine.some(x=>x.id===id)){let sv=null;try{sv=localStorage.getItem('pp-pact')}catch(e){} id=mine.some(x=>x.id===sv)?sv:(mine[0]?.id||null);}
  curId=id; P=mine.find(x=>x.id===id)||null;
  PS=P?(setsByPact().get(P.id)||[]):[]; PM=P?(membersByPact().get(P.id)||[]):[]; PMSG=P?(msgsByPact().get(P.id)||[]):[];
}
function selectPact(id){curId=id;rulesPactId=null;rulesEdit=null;pendingRulesOpen=null;editEntry=null;openComments.clear();chatNew=false;try{localStorage.setItem('pp-pact',id)}catch(e){}setCtx();}
const goal=()=>P?{title:P.name,target:+P.target,end:P.ends_on}:{title:'',target:1,end:'2030-01-01'};

/* ---------- device detection ---------- */
const mqD=matchMedia('(min-width:1024px)'), mqT=matchMedia('(min-width:640px)');
const layout=()=>mqD.matches?'desktop':mqT.matches?'tablet':'mobile';
let curLayout=layout();
document.documentElement.dataset.layout=curLayout;
document.documentElement.dataset.input=matchMedia('(hover:none) and (pointer:coarse)').matches?'touch':'pointer';
const onLayout=()=>{const l=layout();if(l!==curLayout){curLayout=l;document.documentElement.dataset.layout=l;feedLimit=0;if(me)render();}};
mqD.addEventListener('change',onLayout); mqT.addEventListener('change',onLayout);
const pageSize=()=>curLayout==='desktop'?25:15;
function syncFeedHeight(){
  const feed=$('#feedCard'), left=$('.hgrid>.stack');
  if(!feed)return;
  feed.style.maxHeight='';
  if(curLayout==='desktop'&&left)feed.style.maxHeight=Math.max(220,Math.round(left.getBoundingClientRect().height))+'px';
}

/* theme */
const root=document.documentElement;
try{const sv=localStorage.getItem('pp-theme'); if(sv) root.dataset.theme=sv;}catch(e){}
$('#theme').onclick=()=>{const dark=root.dataset.theme?root.dataset.theme==='dark':matchMedia('(prefers-color-scheme: dark)').matches;const n=dark?'light':'dark';root.dataset.theme=n;try{localStorage.setItem('pp-theme',n)}catch(e){}};

/* ---------- auth ---------- */
let signup=true;
function authMode(){ $('#authTitle').textContent=signup?'Create account':'Log in'; $('#nameField').classList.toggle('hidden',!signup); $('#authBtn').textContent=signup?'Create account':'Log in'; $('#authToggle').textContent=signup?'Log in instead':'Create account instead'; $('#authErr').textContent=''; }
$('#authToggle').onclick=()=>{signup=!signup;authMode()};
$('#authBtn').onclick=async()=>{
  const email=$('#aEmail').value.trim(), password=$('#aPass').value, name=$('#aName').value.trim(), err=$('#authErr'); err.textContent='';
  if(signup && !name){err.textContent='Enter your name.';return;}
  $('#authBtn').disabled=true;
  let data,error;
  try{({data,error}= signup ? await sb.auth.signUp({email,password,options:{data:{name}}}) : await sb.auth.signInWithPassword({email,password}));}
  catch(e){error=e;}
  $('#authBtn').disabled=false;
  if(error){err.textContent=error.message;return;}
  if(signup && !data.session){err.textContent='Confirm your email, then log in.';signup=false;authMode();}
};
['#aEmail','#aPass','#aName'].forEach(s=>$(s).addEventListener('keydown',e=>{if(e.key==='Enter')$('#authBtn').click()}));
$('#signOut').onclick=()=>sb.auth.signOut();
let booted=false;
sb.auth.onAuthStateChange((ev,session)=>{ if(session){ if(!booted){booted=true;boot(session.user);} } else {booted=false;showAuth();} });
function showAuth(){
  {const sp=$('#splash'); if(sp) sp.remove();}
  document.querySelectorAll('dialog[open]').forEach(d=>{try{d.close()}catch(e){}});
  if(rt){sb.removeChannel(rt);rt=null}
  rtStatus='';
  stopBootRetry();
  stopCountdown();
  finalizeUndo();clearInterval(boot.resync);clearTimeout(chatJumpingT);clearTimeout(mascotTimer);clearTimeout(mascotTalkTimer);mascotTimer=null;mascotCur={mood:'happy',text:''};
  tourPending=false;closeTour();
  clearTimeout(WR.timer); closeWrapped(true); WR.srvChecked=false; WR.srvOk=true; WR.serverSeen.clear(); WR.triedAuto.clear();
  if(location.hash.startsWith('#wrapped/'))history.replaceState(null,'','#home');
  me=null;authUser=null;isAdmin=false;S={profiles:[],pacts:[],members:[],sets:[],reactions:[],comments:[],messages:[],bans:[],notifications:[]};
  curId=null;P=null;PS=[];PM=[];PMSG=[];rulesEdit=null;rulesPactId=null;pendingRulesOpen=null;draft=null;pickSig='';seeded=false;seenSets.clear();seenMsgs.clear();openComments.clear();
  editEntry=null;feedQ='';boardQ='';chatNew=false;chatPinned=true;chatJumping=false;focusChat=false;popId=null;
  Object.keys(prevVals).forEach(k=>delete prevVals[k]);
  $('#main').innerHTML='';$('#pactPick').innerHTML='';
  $('#app').classList.add('hidden');$('#authView').classList.remove('hidden');authMode();
  window.PACT_PWA&&PACT_PWA.setUser(null);
}
const LOADING=`<div class="loading" role="status" aria-label="Loading">${BLOB.loading}</div>`;

let rtRenderT=null, resyncBusy=false, lastResyncAt=Date.now(), notifCatchBusy=false, lastNotifCatchAt=Date.now(), rtStatus='';
function scheduleRtRender(){ clearTimeout(rtRenderT); rtRenderT=setTimeout(()=>{rtRenderT=null; if(me)render();},40); }
function onRealtimeChange(t,p){
  const v=window.__v||'home';
  if(t==='messages'){
    if(v!=='chat')return;
    const pid=(p.new&&p.new.pact_id)??(p.old&&p.old.pact_id);
    if(!P||pid!==P.id)return;
    scheduleRtRender(); return;
  }
  if(t==='notifications'&&v!=='notifications'){ updateSide(); return; }
  scheduleRtRender();
}
function tableSig(){
  let h=2166136261;
  const mix=s=>{for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}};
  ['profiles','pacts','members','sets','reactions','comments','messages','bans','notifications'].forEach(k=>{mix(k);mix(JSON.stringify(S[k]));});
  mix(String(isAdmin));
  return h;
}
let renderedDay='', bootRetryOff=null;
async function resyncNow(){
  if(!me||resyncBusy||document.hidden)return;
  resyncBusy=true;
  try{ const changed=await load(true); lastResyncAt=Date.now(); lastNotifCatchAt=Date.now(); if((changed||renderedDay!==todayStr())&&me)render(); }
  finally{ resyncBusy=false; }
}
/* A dropped realtime socket can silently miss new notifications. Catch the alerts feed
   up on every focus/reconnect without refetching the heavy tables. */
async function catchUpNotifications(){
  if(!me||notifCatchBusy||document.hidden)return;
  notifCatchBusy=true;
  try{
    const res=await TABLE_Q.notifications();
    if(res.error)return;
    const sig0=tableSig();
    applyTable('notifications',res.data);
    setCtx();
    lastNotifCatchAt=Date.now();
    if(tableSig()!==sig0&&me){
      updateNotifBadge();
      if((window.__v||'')==='notifications')render(); else updateSide();
    }
  }catch(err){}
  finally{ notifCatchBusy=false; }
}
function catchUpNow(force){
  if(!me||document.hidden)return;
  if(force||Date.now()-lastResyncAt>120000){ resyncNow(); return; }
  if(Date.now()-lastNotifCatchAt>8000)catchUpNotifications();
}
document.addEventListener('visibilitychange',()=>{ if(!document.hidden)catchUpNow(); });
window.addEventListener('focus',()=>catchUpNow());
window.addEventListener('online',()=>catchUpNow(true));

function stopBootRetry(){ if(bootRetryOff){bootRetryOff();bootRetryOff=null;} }
function showUnreachable(user){
  $('#main').innerHTML=`<div class="card" id="bootUnreachable"><h3>Can't reach Pact Party</h3><p class="sub" style="margin-top:6px">Your pacts live on the server and the connection is down right now. You'll stay signed in — the app retries on its own, and anything you log offline is kept until it can send.</p><button class="btn sm" id="bootRetryBtn" style="margin-top:14px">Try again</button></div>`;
  const b=$('#bootRetryBtn'); if(b) b.onclick=()=>{ stopBootRetry(); boot(user); };
  stopBootRetry();
  const go=()=>{ if(document.hidden||navigator.onLine===false||!booted)return; stopBootRetry(); boot(user); };
  window.addEventListener('online',go);
  document.addEventListener('visibilitychange',go);
  bootRetryOff=()=>{ window.removeEventListener('online',go); document.removeEventListener('visibilitychange',go); };
}
async function boot(user){
  {const sp=$('#splash'); if(sp) sp.remove();}
  authUser=user; $('#authView').classList.add('hidden');$('#app').classList.remove('hidden');
  $('#main').innerHTML=LOADING;
  const loaded=await loadTables(CORE_TABLES);
  let p=S.profiles.find(x=>x.id===user.id);
  if(!loaded&&!p){
    // Supabase is unreachable (offline, or the project is paused). Keep the signed-in
    // session and retry — creating a profile here would fail and sign the person out.
    if(rt){sb.removeChannel(rt);rt=null;} clearInterval(boot.resync);
    showUnreachable(user);
    return;
  }
  if(!p){
    const nm=String(user.user_metadata?.name||(user.email||'').split('@')[0]||'').trim().slice(0,40)||'Member';
    const r=await sb.from('profiles').insert({id:user.id,name:nm,tz:TZ}).select().single(); p=r.data;
    if(!p){toast('Could not set up your profile. Please try again.'); booted=false; await sb.auth.signOut(); return;}
    S.profiles.push(p); touch();
    tourPending=true; saveTour('pending');
  } else if(TZ&&p.tz!==TZ){
    const r=await sb.from('profiles').update({tz:TZ}).eq('id',user.id).select().single();
    if(r.data&&r.data.id){p=r.data; const i=S.profiles.findIndex(x=>x.id===p.id); if(i>=0)S.profiles[i]=p; touch();}
  }
  if(user.user_metadata?.tutorial==='pending'&&!tourSeen(user.id)) tourPending=true;
  me=p; setCtx(); route();
  loadWrappedSeen();
  window.PACT_PWA&&PACT_PWA.setUser(me);
  if(rt)sb.removeChannel(rt);
  rtStatus='';
  rt=sb.channel('pp').on('postgres_changes',{event:'*',schema:'public'},p=>{
    const t=p?.table; if(!TABLE_Q[t])return;
    const changed=applyRealtime(t,p.eventType,p.new,p.old);
    if(changed){setCtx();onRealtimeChange(t,p);}
    if(t==='notifications')lastNotifCatchAt=Date.now();
  }).subscribe(status=>{
    const was=rtStatus; rtStatus=status;
    if(status==='SUBSCRIBED'&&was&&was!=='SUBSCRIBED')catchUpNow(true);
  });
  clearInterval(boot.resync);
  boot.resync=setInterval(resyncNow,120000);
  // Chat history, reactions, comments and alerts load after the first screen is painted.
  loadTables(REST_TABLES).then(function(ok){ if(ok&&me){ setCtx(); render(); } });
}
/* Page by row count instead of an exact count: asking Postgres for count=exact makes it scan
   the whole matching set on every boot just to tell us how many pages to request. */
async function fetchAll(make){
  const out=[]; const PAGE=1000;
  const first=await make().range(0,PAGE-1);
  if(first.error) return {data:out,error:first.error};
  out.push(...(first.data||[]));
  if(!first.data||first.data.length<PAGE) return {data:out,error:null};
  let from=PAGE;
  for(;;){
    const batch=[];
    for(let i=0;i<4;i++) batch.push(make().range(from+i*PAGE, from+i*PAGE+PAGE-1));
    const res=await Promise.all(batch);
    let done=false;
    for(let i=0;i<res.length;i++){
      if(res[i].error) return {data:out,error:res[i].error};
      const rows=res[i].data||[]; out.push(...rows);
      if(rows.length<PAGE){done=true;break;}
    }
    if(done) break;
    from+=4*PAGE;
  }
  return {data:out,error:null};
}
const TABLE_Q={
  profiles:()=>fetchAll(()=>sb.from('profiles').select('*').order('created_at').order('id')),
  pacts:()=>fetchAll(()=>sb.from('pacts').select('*').order('created_at').order('id')),
  pact_members:()=>fetchAll(()=>sb.from('pact_members').select('*').order('pact_id').order('user_id')),
  sets:()=>fetchAll(()=>sb.from('sets').select('id,user_id,pact_id,reps,note,created_at').order('created_at',{ascending:false}).order('id',{ascending:false})),
  reactions:()=>fetchAll(()=>sb.from('reactions').select('set_id,user_id').order('set_id').order('user_id')),
  comments:()=>fetchAll(()=>sb.from('comments').select('id,set_id,user_id,body,created_at').order('created_at').order('id')),
  messages:()=>sb.from('messages').select('id,user_id,pact_id,body,created_at').order('created_at',{ascending:false}).limit(600),
  admins:()=>sb.from('admins').select('user_id').eq('user_id',(me||authUser).id).maybeSingle(),
  pact_bans:()=>sb.from('pact_bans').select('*'),
  notifications:()=>fetchAll(()=>sb.from('notifications').select('id,user_id,kind,pact_id,set_id,actor_id,preview,meta,created_at').order('created_at',{ascending:false}))
};
/* The shell needs profiles, pacts, memberships and sets to paint. Everything else (chat history,
   reactions, comments, alerts) is fetched alongside but does not block the first screen. */
const CORE_TABLES=['profiles','pacts','pact_members','sets'];
const REST_TABLES=Object.keys(TABLE_Q).filter(t=>!CORE_TABLES.includes(t));
const TABLE_KEY={profiles:'profiles',pacts:'pacts',pact_members:'members',sets:'sets',reactions:'reactions',comments:'comments',messages:'messages',admins:'admins',pact_bans:'bans',notifications:'notifications'};
function applyTable(t,data){
  if(t==='pacts')S.pacts=(data||[]).map(x=>({...x,target:+x.target}));
  else if(t==='sets'){S.sets=(data||[]).map(x=>({...x,reps:+x.reps}));if(undoDel)S.sets=S.sets.filter(x=>x.id!==undoDel.row.id);}
  else if(t==='messages')S.messages=(data||[]).reverse();
  else if(t==='admins')isAdmin=!!data;
  else S[TABLE_KEY[t]]=data||[];
  if(t==='profiles'&&me)me=S.profiles.find(x=>x.id===me.id)||me;
  touch();
}
async function load(wantChanged){
  const sig0=wantChanged?tableSig():0;
  let res;
  try{res=await Promise.all(Object.keys(TABLE_Q).map(t=>TABLE_Q[t]()));}catch(err){toast(loadErr(err),5200);return false;}
  const bad=res.find(x=>x&&x.error);
  if(bad){toast(loadErr(bad.error),5200);return false;}
  Object.keys(TABLE_Q).forEach((t,i)=>applyTable(t,res[i].data));
  setCtx();
  return wantChanged ? tableSig()!==sig0 : true;
}
async function loadTables(names){
  let res;
  try{res=await Promise.all(names.map(t=>TABLE_Q[t]()));}catch(err){toast(loadErr(err),5200);return false;}
  const bad=res.find(x=>x&&x.error);
  if(bad){toast(loadErr(bad.error),5200);return false;}
  names.forEach((t,i)=>applyTable(t,res[i].data));
  return true;
}
async function loadTable(t){
  const fn=TABLE_Q[t];if(!fn||!me)return false;
  let res;
  try{res=await fn();}catch(err){toast(loadErr(err),5200);return false;}
  if(res.error){toast(loadErr(res.error),5200);return false;}
  applyTable(t,res.data);setCtx();return true;
}
/* Incrementally apply a single realtime change instead of re-fetching the whole table.
   Falls back to the periodic full resync (boot.resync) if anything is ever missed. */
function rtKeyOf(t,r){
  if(t==='reactions')return r.set_id+':'+r.user_id;
  if(t==='pact_members'||t==='pact_bans')return r.pact_id+':'+r.user_id;
  return r.id;
}
function sameRow(a,b){
  if(a===b)return true; if(!a||!b)return false;
  const ka=Object.keys(a),kb=Object.keys(b); if(ka.length!==kb.length)return false;
  for(const k of ka){ const x=a[k],y=b[k]; if(x===y)continue; if(x&&y&&typeof x==='object'&&typeof y==='object'){ if(JSON.stringify(x)!==JSON.stringify(y))return false; } else return false; }
  return true;
}
function applyRealtime(t,ev,newRow,oldRow){
  if(t==='admins'){
    if(!me)return false;
    if(ev==='DELETE'){ if(oldRow&&oldRow.user_id===me.id){if(isAdmin){isAdmin=false;touch();}return true;} return false; }
    if(newRow&&newRow.user_id===me.id){if(!isAdmin){isAdmin=true;touch();}return true;}
    return false;
  }
  const key=TABLE_KEY[t]; if(!key||!me)return false;
  // Ignore rows for pacts we can't see (mirrors RLS: member pacts, plus public pacts for admins).
  const myPactIds=new Set(myPacts().map(p=>p.id));
  if(isAdmin)S.pacts.forEach(p=>{if(p.is_public)myPactIds.add(p.id)});
  const row=ev==='DELETE'?oldRow:newRow;
  if(row){
    if('pact_id'in row && row.pact_id!=null && !myPactIds.has(row.pact_id))return false;
    if((t==='comments'||t==='reactions')&&row.set_id!=null && !setMap().has(row.set_id) && ev!=='DELETE')return false;
    if(t==='notifications'&&row.user_id!==me?.id)return false;
  }
  const arr=S[key]; if(!arr)return false;
  if(ev==='DELETE'){
    const id=rtKeyOf(t,oldRow);
    const before=arr.length;
    S[key]=arr.filter(r=>rtKeyOf(t,r)!==id);
    if(S[key].length===before)return false;
    touch(); return true;
  }
  let r={...newRow};
  if(t==='pacts')r.target=+r.target;
  if(t==='sets')r.reps=+r.reps;
  const id=rtKeyOf(t,r);
  const i=arr.findIndex(x=>rtKeyOf(t,x)===id);
  if(i>=0){ if(sameRow(arr[i],r))return false; arr[i]=r; }
  else if(t==='sets'||t==='notifications')arr.unshift(r);
  else arr.push(r);
  if(t==='profiles'&&r.id===me?.id)me={...me,...r};
  touch(); return true;
}
const prof=id=>profMap().get(id);
const pname=id=>(prof(id)||{name:'Someone'}).name;
const uname=(id,cls='')=>`<a class="uname${cls?' '+cls:''}" href="#u/${esc(id)}" title="View profile">${esc(pname(id))}</a>`;
const avatar=(id,cls='')=>{const p=prof(id)||{name:'?'};return `<div class="av ${cls}">${p.avatar_url?`<img src="${esc(p.avatar_url)}" alt="" loading="lazy">`:esc(initials(p.name))}</div>`};

/* ---------- routing ---------- */
const VIEWS=['home','board','chat','pacts','you','notifications','rules'];
function route(){
  const h=location.hash.slice(1); clearTimeout(qInputT); qInputT=null; draft=null; feedLimit=0; rulesEdit=null; rulesPactId=null; editEntry=null; chatNew=false; chatPinned=true; chatJumping=false;
  takeFormDrafts();
  if(pendingRulesOpen){const o=pendingRulesOpen;pendingRulesOpen=null;rulesPactId=o.pactId;rulesEdit=o.edit;}
  if(h.startsWith('join/')){ $('#main').innerHTML=LOADING; joinCode(h.slice(5)).finally(()=>{location.hash='#home'}); return; }
  let wrRoute=null;
  if(h.startsWith('wrapped/')){ const wid=h.slice(8); if(S.pacts.some(x=>x.id===wid&&isMemberOf(wid))){ wrRoute=wid; if(curId!==wid){curId=wid;try{localStorage.setItem('pp-pact',wid)}catch(e){}} } window.__v='home'; }
  else {
    closeWrapped(true);
    if(h.startsWith('home/')||h.startsWith('chat/')){const pid=h.slice(h.indexOf('/')+1);window.__v=h.startsWith('chat/')?'chat':'home';if(S.pacts.some(x=>x.id===pid&&isMemberOf(pid))){curId=pid;try{localStorage.setItem('pp-pact',pid)}catch(e){}}}
    else if(h.startsWith('u/')){window.__v='user';viewUser=h.slice(2);}
    else if(h.startsWith('pact/')){window.__v='pact';viewPact=h.slice(5);}
    else window.__v=VIEWS.includes(h)?h:'home';
  }
  const tab=window.__v==='pact'?'pacts':window.__v==='user'?'board':window.__v;
  document.querySelectorAll('#tabs a').forEach(a=>a.classList.toggle('on',a.dataset.v===tab));
  $('#main').innerHTML=''; window.scrollTo(0,0); render(true);
  if(focusChat){focusChat=false;$('#chatIn')?.focus();}
  if(tourPending) startTour();
  if(wrRoute) openWrapped(wrRoute,{fromRoute:true});
}
addEventListener('hashchange',()=>{if(me)route()});

/* ---------- time + stats ---------- */
const startOfDay=d=>{const x=new Date(d);x.setHours(0,0,0,0);return x};
function weekStart(off=0){const d=startOfDay(new Date());d.setDate(d.getDate()-((d.getDay()+6)%7)+off*7);return d;}
function monthStart(){const d=startOfDay(new Date());d.setDate(1);return d;}
const dayKey=d=>{const x=new Date(d);return x.getFullYear()+'-'+x.getMonth()+'-'+x.getDate()};
const sum=a=>a.reduce((x,s)=>x+s.reps,0);
function calc(){
  return memoStat('calc|'+(P?.id||'')+'|'+todayStr(),()=>{
    const total=sum(PS), t0=startOfDay(new Date()), ws=weekStart(0), lw=weekStart(-1);
    const today=PS.filter(s=>new Date(s.created_at)>=t0), week=PS.filter(s=>new Date(s.created_at)>=ws);
    const last=PS.filter(s=>{const d=new Date(s.created_at);return d>=lw&&d<ws});
    const days=Array(7).fill(0); week.forEach(s=>{days[(new Date(s.created_at).getDay()+6)%7]+=s.reps});
    const by={}; week.forEach(s=>by[s.user_id]=(by[s.user_id]||0)+s.reps);
    const top=Object.entries(by).sort((a,b)=>b[1]-a[1])[0];
    return {total,todayReps:sum(today),todaySets:today.length,crew:PM.length,weekReps:sum(week),lastReps:sum(last),days,weekSets:week.length,active:days.filter(Boolean).length,top,ws};
  });
}
function userStats(id,pid=P?.id){
  return memoStat('us|'+(pid||'')+'|'+id+'|'+todayStr(),()=>{
    const mine=(setsByPact().get(pid)||[]).filter(s=>s.user_id===id), t0=startOfDay(new Date()), today=mine.filter(s=>new Date(s.created_at)>=t0);
    const ds=new Set(mine.map(s=>startOfDay(s.created_at).getTime())); let streak=0,d=startOfDay(new Date()); if(!ds.has(+d))d.setDate(d.getDate()-1); while(ds.has(+d)){streak++;d.setDate(d.getDate()-1);}
    return {mine,tot:sum(mine),count:mine.length,best:Math.max(0,...mine.map(s=>s.reps)),streak,todayReps:sum(today),todaySets:today.length};
  });
}
const todayStr=()=>localISO(new Date());
const hasStarted=(p=P)=>!!p&&(!p.starts_on||p.starts_on<=todayStr());
const hasEnded=(p=P)=>!!p&&p.ends_on<todayStr();
const startsInDays=(p=P)=>p?.starts_on?Math.max(0,Math.round(dayNum(new Date(p.starts_on+'T00:00:00'))-dayNum(new Date()))):0;
const statusTxt=(p=P)=>!p?'':!hasStarted(p)?(startsInDays(p)===1?'Starts tomorrow':`Starts in ${startsInDays(p)} days`):hasEnded(p)?'Ended':(daysLeft(p)===0?'Last day':daysLeft(p)===1?'1 day left':`${daysLeft(p)} days left`);
const leftTxt=statusTxt;
function daysLeft(p=P){if(!p)return 0;return Math.max(0,Math.round(dayNum(new Date(p.ends_on+'T00:00:00'))-dayNum(new Date())));}

/* ---------- notifications ---------- */
function notifText(n){
  const p=pactMap().get(n.pact_id), unit=p?.unit||'entry';
  const s=n.set_id?setMap().get(n.set_id):null;
  switch(n.kind){
    case 'comment':
      return {icon:ICON.chat,go:'home',text:`<b>${esc(pname(n.actor_id))}</b> commented on your ${s?`${fmt(s.reps)} ${esc(unit)}`:'entry'}: "${esc((n.preview||'').slice(0,80))}"`};
    case 'reply':
      return {icon:ICON.chat,go:'home',text:`<b>${esc(pname(n.actor_id))}</b> replied on ${s?esc(pname(s.user_id))+"'s":'an'} entry: "${esc((n.preview||'').slice(0,80))}"`};
    case 'like':
      return {icon:ICON.heart,go:'home',text:`<b>${esc(pname(n.actor_id))}</b> liked your ${s?`${fmt(s.reps)} ${esc(unit)}`:''} entry`};
    case 'chat':
      return {icon:ICON.chat,go:'chat',text:`<b>${esc(pname(n.actor_id))}</b> in chat: "${esc((n.preview||'').slice(0,80))}"`};
    case 'overtake':{
      const mt=n.meta?.my_total, tt=n.meta?.their_total;
      return {icon:ICON.trophy,go:'board',text:`<b>${esc(pname(n.actor_id))}</b> overtook you on the leaderboard${mt!=null&&tt!=null?` (${fmt(mt)} vs ${fmt(tt)} ${esc(unit)})`:''}`};
    }
    case 'nudge':
      return {icon:ICON.bell,go:'home',text:`<b>${esc(pname(n.actor_id))}</b> nudged you to log in ${esc(p?.name||'your pact')} today`};
    default:
      return {icon:ICON.bell,go:'home',text:''};
  }
}
function displayNotifications(){
  if(!me)return [];
  return S.notifications.filter(n=>n.user_id===me.id).map(n=>{
    const t=notifText(n), p=pactMap().get(n.pact_id);
    return {id:n.id,ts:n.created_at,icon:t.icon,pactId:n.pact_id,setId:n.set_id,go:t.go,text:t.text,meta:p?.name||''};
  }).sort((a,b)=>new Date(b.ts)-new Date(a.ts)).slice(0,80);
}
async function markNotifRead(id){
  const i=S.notifications.findIndex(n=>n.id===id);
  if(i>=0){S.notifications.splice(i,1);touch();}
  updateNotifBadge();
  const {error}=await sb.from('notifications').delete().eq('id',id);
  if(error){toast(error.message);await loadTable('notifications');updateNotifBadge();if((window.__v||'')==='notifications')render();}
}
async function markAllNotifsRead(){
  const ids=S.notifications.filter(n=>n.user_id===me.id).map(n=>n.id);
  if(!ids.length)return;
  S.notifications=S.notifications.filter(n=>n.user_id!==me.id);
  touch(); updateNotifBadge();render();
  const {error}=await sb.from('notifications').delete().in('id',ids);
  if(error){toast(error.message);await loadTable('notifications');updateNotifBadge();if((window.__v||'')==='notifications')render();}
}
function updateNotifBadge(){
  const unread=me?S.notifications.filter(n=>n.user_id===me.id).length:0;
  window.PACT_PWA&&PACT_PWA.setUnread(unread);   // app badge + unread count in the tab title
  const b=$('#notifBadge');if(!b||!me)return;
  b.textContent=unread>99?'99+':String(unread);
  b.classList.toggle('hidden',!unread);
}
function notifications(){
  const list=displayNotifications();
  return `<div class="page-title nhead"><h1>Notifications</h1>${list.length?`<button class="btn sm ghost" id="markAllRead">Mark all read</button>`:''}</div>
  ${list.length?`<div class="card nlist">${list.map(n=>`<button type="button" class="nitem unread" data-notif="${esc(n.id)}" data-npact="${esc(n.pactId)}" data-ngo="${esc(n.go)}"${n.setId?` data-nset="${esc(n.setId)}"`:''}><span class="nico">${n.icon}</span><div class="nbod"><div class="ntxt">${n.text}</div><div class="nmeta">${n.meta?`<span>${esc(n.meta)}</span><span>·</span>`:''}<span title="${esc(fullTime(n.ts))}">${ago(n.ts)}</span></div></div><span class="ndot" aria-hidden="true"></span></button>`).join('')}</div>`:`<div class="card">${empty('All caught up! No notifications yet.',1)}</div>`}`;
}

/* ---------- mascot personality ---------- */
let mascotIdx=0, mascotCur={mood:'happy',text:''}, mascotTimer=null, mascotTalkTimer=null;
function buildMascotLines(){
  return memoStat('mascot|'+(P?.id||'')+'|'+new Date().getHours(),()=>{
  const name=(me?.name||'friend').trim().split(/\s+/)[0];
  const h=new Date().getHours();
  const greet=h<5?`Still up, ${name}?`:h<12?`Good morning, ${name}!`:h<17?`Good afternoon, ${name}!`:h<21?`Good evening, ${name}!`:`Hey night owl, ${name}!`;
  const lines=[], mood=h<5||h>=23?'sleeping':h<10?'waving':'happy';
  lines.push(greet);
  if(!P){
    lines.push(`${name}, pick a pact and let's go!`,`Ready when you are, ${name}.`);
    return {mood,lines};
  }
  const c=calc(), us=userStats(me.id), sets=isSetType(P), u=P.unit;
  const crewOthers=Math.max(0,c.todayReps-us.todayReps);
  if(hasEnded()){
    lines.push(`That pact's a wrap, ${name}!`,`Rest easy, ${name}. Time for a new pact?`);
    return {mood:'sleeping',lines};
  }
  if(us.todaySets>0){
    lines.push(`${us.todaySets} ${us.todaySets===1?'set':'sets'} logged today, ${name}!`);
    lines.push(`Nice work — ${fmt(us.todayReps)} ${u} so far!`);
  } else {
    lines.push(h<12?`Fresh day, ${name}. First set soon?`:`You haven't logged yet today, ${name}!`);
    if(crewOthers>0)lines.push(`The crew already hit ${fmt(crewOthers)} ${u} today!`);
  }
  if(crewOthers>0){
    lines.push(`Crew's moving! ${fmt(crewOthers)} ${u} by others today.`);
  }
  if(us.streak>=2){
    lines.push(`${us.streak}-day streak! Don't break it, ${name}.`);
  }
  // Leaderboard position
  const agg={};PS.forEach(s=>agg[s.user_id]=(agg[s.user_id]||0)+s.reps);
  const rank=Object.entries(agg).sort((a,b)=>b[1]-a[1]);
  const myPos=rank.findIndex(([id])=>id===me.id);
  if(myPos===0&&rank.length>1){
    lines.push(`You're #1 on the board, ${name}!`);
  } else if(myPos>0){
    const ahead=rank[myPos-1], gap=Math.ceil((ahead[1]-agg[me.id])*10)/10;
    lines.push(`Only ${fmt(gap)} ${u} behind ${pname(ahead[0]).split(/\s+/)[0]}!`);
  }
  if(h>=22||h<5)lines.push(`Don't forget to sleep, ${name}!`);
  if(sets&&us.todaySets===0&&h>=17)lines.push(`Sneak in one quick set, ${name}?`);
  const dow=new Date().getDay();
  if((dow===0||dow===6)&&us.todaySets===0)lines.push(`Weekend grind, ${name}?`);
  const pct=P.target>0?c.total/P.target*100:0;
  if(pct>=100)lines.push(`WE HIT THE GOAL, ${name}!`);
  else if(pct>=90)lines.push(`So close! ${Math.round(pct)}% done, ${name}!`);
  else if(pct>=50)lines.push(`Over halfway there, ${name}!`);
  const unread=S.notifications.filter(n=>n.user_id===me.id).length;
  if(unread>0)lines.push(`Psst, ${name} — ${unread} new ${unread===1?'alert':'alerts'}!`);
  return {mood,lines};
  });
}
function scheduleMascot(){
  clearTimeout(mascotTimer);
  if(!me)return;
  mascotTimer=setTimeout(()=>{updateMascot(true);scheduleMascot();},11000+Math.random()*9000);
}
function triggerMascotTalk(){
  const comp=$('#companion');if(!comp)return;
  comp.classList.remove('talking');void comp.offsetWidth;comp.classList.add('talking');
  clearTimeout(mascotTalkTimer);
  mascotTalkTimer=setTimeout(()=>comp.classList.remove('talking'),1200);
}
function updateMascot(pickRandom=false){
  if(!me)return;
  const {mood,lines}=buildMascotLines();
  let next=mascotCur.text;
  if(pickRandom&&lines.length>1){
    const pool=lines.filter(l=>l!==mascotCur.text);
    next=pool[Math.floor(Math.random()*pool.length)];
  } else if(!mascotCur.text||!lines.includes(mascotCur.text)){
    next=lines[0];
  }
  const changed=next!==mascotCur.text;
  mascotCur={mood,text:next};
  const art=$('#companionArt'), say=$('#companionSay'), hg=$('.hero-greet');
  if(art&&art.dataset.mood!==mood){art.innerHTML=BLOB[mood];art.dataset.mood=mood;}
  if(say&&changed){say.textContent=mascotCur.text;triggerMascotTalk();}
  else if(say&&!say.textContent){say.textContent=mascotCur.text;}
  if(hg&&hg.textContent!==mascotCur.text)hg.textContent=mascotCur.text;
  if(!mascotTimer)scheduleMascot();
}

/* ---------- shell ---------- */
function updateSide(){
  const mine=myPacts(), sig=mine.map(p=>p.id+p.name).join('|')+'#'+curId;
  if(sig!==pickSig){pickSig=sig;
    $('#pactPick').innerHTML=mine.length?`<label class="psel"><select id="pactSel" aria-label="Pact">${mine.map(p=>`<option value="${p.id}" ${p.id===curId?'selected':''}>${esc(pactEmoji(p))} ${esc(p.name)}</option>`).join('')}</select></label>`:'';
    const ps=$('#pactSel'); if(ps) ps.onchange=()=>{selectPact(ps.value);feedLimit=0;window.scrollTo(0,0);render(true);};
  }
  $('#userChip').href='#u/'+me.id;
  $('#userChip').innerHTML=`${avatar(me.id,'md')}<div><b>${esc(me.name)}</b><span>${isAdmin?'Admin':'Profile'}</span></div>`;
  updateNotifBadge();
  updateMascot();
}
function snapshot(){
  const o={};
  document.querySelectorAll('#main input:not([type=file]),#main textarea').forEach(el=>{const k=el.id||el.dataset.ci;if(k)o[k]={v:el.value,f:el===document.activeElement,s:el.selectionStart,e:el.selectionEnd}});
  const cb=$('#chatbox'); o.__chat=cb?{top:cb.scrollTop,bottom:cb.scrollHeight-cb.scrollTop-cb.clientHeight<60}:null;
  const fl=$('#feedCard .feedlist'); o.__feed=fl?{top:fl.scrollTop}:null;
  return o;
}
function restore(o){
  Object.entries(o).forEach(([k,x])=>{ if(k.startsWith('__'))return; const el=document.getElementById(k)||document.querySelector(`[data-ci="${k}"]`); if(!el)return; el.value=x.v; if(x.f){el.focus({preventScroll:true});try{el.setSelectionRange(x.s,x.e)}catch(e){}} });
  const cb=$('#chatbox'); if(cb){ cb.scrollTop=(!o.__chat||o.__chat.bottom)?cb.scrollHeight:o.__chat.top; }
  const fl=$('#feedCard .feedlist'); if(fl&&o.__feed)fl.scrollTop=o.__feed.top;
  const si=$('#chatIn'); if(si) $('#chatSend').classList.toggle('ready',!!si.value.trim());
  const rp=$('#reps'); if(rp) document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c.dataset.pick===rp.value));
}
function render(fresh,skipSnap){
  if(!me)return; setCtx(); const v=window.__v||'home'; renderedDay=todayStr();
  NEWS=new Set();NEWM=new Set();
  if(seeded&&!fresh){PS.forEach(s=>{if(!seenSets.has(s.id))NEWS.add(s.id)});PMSG.forEach(m=>{if(!seenMsgs.has(m.id))NEWM.add(m.id)});}
  S.sets.forEach(s=>seenSets.add(s.id));S.messages.forEach(m=>seenMsgs.add(m.id));seeded=true;
  const snap=(fresh||skipSnap)?{}:snapshot(), y=scrollY, main=$('#main');
  main.classList.toggle('anim',!!fresh);
  stopCountdown();
  main.innerHTML=`<div class="view">${({home,board,chat,pacts:pactsView,pact:pactPage,you,notifications,rules,user:userPage})[v]()}</div>`;
  updateSide(); bind(); syncFeedHeight(); restore(snap); applyDraftFields(); if(v==='chat')syncChatJump(!!fresh,NEWM.size); if(v==='home'&&P&&!hasStarted(P)&&P.starts_on)startCountdown(); runCounts(); if(!fresh)scrollTo(0,y);
  placeTour();
  autoOpenWrapped();
  window.PACT_PWA&&PACT_PWA.onRender();
}

/* ---------- shared bits ---------- */
const empty=(t,sm=0)=>`<div class="empty${sm?' sm':''}">${BLOB.waving}<p>${t}</p></div>`;
const noPact=()=>`<div class="card empty">${BLOB.waving}<h3 style="font-size:20px;color:var(--ink)">No pacts yet</h3><p style="margin-top:4px">Create one or join with a code.</p><a class="btn" href="#pacts">Find a pact</a></div>`;
const inviteLink=p=>`${location.origin}${location.pathname}#join/${p.code}`;
async function copyText(t,msg){
  try{await navigator.clipboard.writeText(t);}catch(e){const ta=document.createElement('textarea');ta.value=t;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy')}catch(_){}ta.remove();}
  toast(msg);
}
async function shareInvite(p){
  const url=inviteLink(p);
  if(navigator.share&&curLayout!=='desktop'){try{await navigator.share({title:p.name,text:`Join "${p.name}" on Pact Party. Code ${p.code}`,url});return;}catch(e){if(e.name==='AbortError')return;}}
  copyText(url,'Invite link copied');
}
const visTag=p=>`<span class="vis">${p.is_public?ICON.globe+'Public':ICON.lock+'Private'}</span>`;
const searchField=(scope,q)=>`<div class="searchbar"><div class="field search-field">${ICON.search}<input id="${scope}Search" data-qscope="${scope}" type="search" value="${esc(q)}" placeholder="Search members" autocomplete="off" aria-label="Search by member name">${q?`<button type="button" class="search-clear" data-clearq="${scope}" aria-label="Clear search">×</button>`:''}</div></div>`;
const editRow=(s,pp)=>`<div class="edit-row"><label class="field num"><input id="edReps-${s.id}" data-ed="${s.id}" type="number" inputmode="decimal" step="${act(pp).step}" min="0" value="${s.reps}" aria-label="Amount"><span class="unit">${esc(ushort(pp))}</span></label><button class="btn sm hi" data-edsave="${s.id}">Save</button><button class="btn sm ghost" data-edcancel="${s.id}">Cancel</button></div>
  <label class="field note edit-note"><input id="edNote-${s.id}" data-ed="${s.id}" maxlength="140" value="${esc(s.note||'')}" placeholder="Note (optional)"></label>`;
const chatAtBottom=()=>{const cb=$('#chatbox');return !cb||cb.scrollHeight-cb.scrollTop-cb.clientHeight<48};
function updateJump(){
  const btn=$('#chatJump');if(!btn)return;
  btn.classList.toggle('hidden',chatAtBottom());
  btn.innerHTML=chatNew?'<i class="new-dot"></i> New messages':'↓ Jump to bottom';
}
function syncChatJump(fresh,newCount){
  const cb=$('#chatbox');if(!cb)return;
  const at=chatAtBottom();
  if(!fresh&&newCount&&!at)chatNew=true;
  chatPinned=at;
  if(at&&chatNew){chatNew=false;NEWM.clear();cb.querySelectorAll('.msgw.new').forEach(el=>el.classList.remove('new'));}
  updateJump();
}
function jumpChatBottom(){
  const cb=$('#chatbox');if(!cb)return;
  chatJumping=true;chatPinned=true;chatNew=false;NEWM.clear();
  cb.querySelectorAll('.msgw.new').forEach(el=>el.classList.remove('new'));
  updateJump();
  cb.scrollTo({top:cb.scrollHeight,behavior:REDUCED?'auto':'smooth'});
  clearTimeout(chatJumpingT);chatJumpingT=setTimeout(()=>{chatJumping=false;updateJump();},700);
}

/* ---------- pre-start mascot countdown ---------- */
let cdTimer=null, cdPrev={d:'',h:'',m:'',s:''};
function stopCountdown(){if(cdTimer){clearInterval(cdTimer);cdTimer=null;}}
function cdParts(startISO){
  const target=new Date(startISO+'T00:00:00').getTime();
  const ms=Math.max(0,target-Date.now());
  const totalSec=Math.floor(ms/1000);
  const d=Math.floor(totalSec/86400);
  const h=Math.floor((totalSec%86400)/3600);
  const m=Math.floor((totalSec%3600)/60);
  const s=totalSec%60;
  return {ms,d,h,m,s,ds:pad2(d),hs:pad2(h),ms2:pad2(m),ss:pad2(s)};
}
function cdMoodLine(ms){
  if(ms<=0)return "IT'S GO TIME!!";
  if(ms<60e3)return "Final countdown!";
  if(ms<3600e3)return "Under an hour — stretch!";
  if(ms<86400e3)return "Launching tomorrow!";
  return "Counting down to launch!";
}
function discoBallSVG(){
  return `<svg viewBox="0 0 120 120" aria-hidden="true">
    <defs><clipPath id="dbClip"><circle cx="60" cy="60" r="52"/></clipPath>
    <radialGradient id="dbShade" cx="38%" cy="32%" r="68%"><stop offset="0" stop-color="#fff" stop-opacity=".42"/><stop offset=".6" stop-color="#8b95b5" stop-opacity=".08"/><stop offset="1" stop-color="#0b0d1f" stop-opacity=".55"/></radialGradient></defs>
    <circle cx="60" cy="60" r="52" fill="#9aa3ba"/>
    <g clip-path="url(#dbClip)" stroke="#5b627a" stroke-width="1">
      <rect x="8" y="8" width="16" height="14" fill="#d7dceb"/><rect x="24" y="8" width="16" height="14" fill="#fff"/><rect x="40" y="8" width="16" height="14" fill="#7ec8ff"/><rect x="56" y="8" width="16" height="14" fill="#ffe332"/><rect x="72" y="8" width="16" height="14" fill="#e6eaf4"/><rect x="88" y="8" width="24" height="14" fill="#aeb6cc"/>
      <rect x="8" y="22" width="16" height="14" fill="#ff5ca8"/><rect x="24" y="22" width="16" height="14" fill="#c7cee0"/><rect x="40" y="22" width="16" height="14" fill="#fff"/><rect x="56" y="22" width="16" height="14" fill="#d8dde9"/><rect x="72" y="22" width="16" height="14" fill="#6cc2ff"/><rect x="88" y="22" width="24" height="14" fill="#ff5ca8"/>
      <rect x="8" y="36" width="16" height="14" fill="#e5e9f4"/><rect x="24" y="36" width="16" height="14" fill="#65d46e"/><rect x="40" y="36" width="16" height="14" fill="#c2cadc"/><rect x="56" y="36" width="16" height="14" fill="#fff"/><rect x="72" y="36" width="16" height="14" fill="#ffe332"/><rect x="88" y="36" width="24" height="14" fill="#d5dae8"/>
      <rect x="8" y="50" width="16" height="14" fill="#ffe332"/><rect x="24" y="50" width="16" height="14" fill="#fff"/><rect x="40" y="50" width="16" height="14" fill="#ff5ca8"/><rect x="56" y="50" width="16" height="14" fill="#9ea7bf"/><rect x="72" y="50" width="16" height="14" fill="#fff"/><rect x="88" y="50" width="24" height="14" fill="#6cc2ff"/>
      <rect x="8" y="64" width="16" height="14" fill="#b4bcd1"/><rect x="24" y="64" width="16" height="14" fill="#6cc2ff"/><rect x="40" y="64" width="16" height="14" fill="#e8ecf5"/><rect x="56" y="64" width="16" height="14" fill="#65d46e"/><rect x="72" y="64" width="16" height="14" fill="#ff5ca8"/><rect x="88" y="64" width="24" height="14" fill="#d2d7e5"/>
      <rect x="8" y="78" width="16" height="14" fill="#e0e5f2"/><rect x="24" y="78" width="16" height="14" fill="#ff5ca8"/><rect x="40" y="78" width="16" height="14" fill="#fff"/><rect x="56" y="78" width="16" height="14" fill="#b5bdd1"/><rect x="72" y="78" width="16" height="14" fill="#7ec8ff"/><rect x="88" y="78" width="24" height="14" fill="#ffe332"/>
      <rect x="8" y="92" width="16" height="20" fill="#aeb6cc"/><rect x="24" y="92" width="16" height="20" fill="#ffe332"/><rect x="40" y="92" width="16" height="20" fill="#b9c1d4"/><rect x="56" y="92" width="16" height="20" fill="#fff"/><rect x="72" y="92" width="16" height="20" fill="#c7cee0"/><rect x="88" y="92" width="24" height="20" fill="#9ea7bf"/>
    </g>
    <circle cx="60" cy="60" r="52" fill="url(#dbShade)"/>
    <rect x="54" y="3" width="12" height="7" rx="2" fill="#d7dceb"/>
  </svg>`;
}
function friendBlobSVG(fill){
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="${fill}"/>
    <path d="M27 46C28 38 38 38 39 46" fill="none" stroke="#0c2347" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M61 46C62 38 72 38 73 46" fill="none" stroke="#0c2347" stroke-width="4.5" stroke-linecap="round"/>
    <path class="cd-mouth" d="M41 56C45 63 55 63 59 56" fill="none" stroke="#0c2347" stroke-width="4.5" stroke-linecap="round"/></svg>`;
}
function countdownStage(p){
  const x=cdParts(p.starts_on);
  const colors=['#ff4d9e','#ffe332','#38a7ff','#5ce06f'];
  const rays=[[-165,240,0],[-148,200,.4],[-130,175,.8],[-112,220,1.2],[-15,240,.2],[5,205,.6],[22,180,1.0],[38,225,1.4],[-175,180,1.7],[-32,190,1.5],[148,160,1.9],[-50,150,2.1]].map(([a,dist,dl],i)=>`<i class="cd-ray" style="--a:${a}deg;--dist:${dist}px;--d:${2.1+(i%3)*0.45}s;--dl:${dl}s;background:${colors[i%colors.length]};box-shadow:0 0 12px ${colors[i%colors.length]}"></i>`).join('');
  const stars=[[8,14],[18,32],[28,11],[39,26],[61,16],[73,29],[84,12],[92,34],[12,72],[24,86],[46,82],[68,78],[88,84],[94,64]].map(([l,t],i)=>`<i style="left:${l}%;top:${t}%;--d:${2.4+(i%4)*.7}s;--dl:${(i%5)*.5}s"></i>`).join('');
  cdPrev={d:x.ds,h:x.hs,m:x.ms2,s:x.ss};
  return `<div class="cd-full" id="cdStage" data-start="${esc(p.starts_on)}" role="timer" aria-live="off">
    <div class="cd-beams" aria-hidden="true"><i class="cd-beam b1"></i><i class="cd-beam b2"></i><i class="cd-beam b3"></i></div>
    <div class="cd-stars" aria-hidden="true">${stars}</div>
    <div class="cd-rays" aria-hidden="true">${rays}</div>
    <div class="cd-top">
      <div class="cd-pill"><span class="cd-live" aria-hidden="true"></span><span>${esc(p.name)} · Starts ${dshort(p.starts_on+'T00:00:00')}</span></div>
      <div class="cd-tools">
        <button id="invite" aria-label="Invite">${ICON.link}</button>
        <a href="#pact/${p.id}" aria-label="Manage pact">${svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>')}</a>
        ${canManage(p)?`<button id="editGoal" aria-label="Edit pact">${ICON.edit}</button>`:''}
      </div>
    </div>
    <div class="cd-disco-wrap"><div class="cd-cord"></div><div class="cd-disco">${discoBallSVG()}</div></div>
    <div class="cd-blob b-yellow" role="button" tabindex="0" aria-label="Bounce yellow mascot">${BLOB.happy}</div>
    <div class="cd-blob b-pink" role="button" tabindex="0" aria-label="Bounce pink blob">${friendBlobSVG('#ff3d9a')}</div>
    <div class="cd-blob b-blue" role="button" tabindex="0" aria-label="Bounce blue blob">${friendBlobSVG('#2ea1f8')}</div>
    <div class="cd-blob b-green" role="button" tabindex="0" aria-label="Bounce green blob">${friendBlobSVG('#58c958')}</div>
    <div class="cd-center">
      <div class="cd-grid">
        <div class="cd-unit"><span class="cd-num" id="cdD">${x.ds}</span><span class="cd-lbl">Days</span></div>
        <span class="cd-sep" aria-hidden="true">:</span>
        <div class="cd-unit"><span class="cd-num" id="cdH">${x.hs}</span><span class="cd-lbl">Hours</span></div>
        <span class="cd-sep" aria-hidden="true">:</span>
        <div class="cd-unit"><span class="cd-num" id="cdM">${x.ms2}</span><span class="cd-lbl">Mins</span></div>
        <span class="cd-sep" aria-hidden="true">:</span>
        <div class="cd-unit sec"><span class="cd-num" id="cdS">${x.ss}</span><span class="cd-lbl">Secs</span></div>
      </div>
      <div class="cd-say" id="cdSay">${cdMoodLine(x.ms)}</div>
      <div class="cd-sub">Tap anywhere for confetti · Logging opens automatically at zero.</div>
    </div>
    <div class="cd-progress" aria-hidden="true"><i id="cdBar" style="transform:scaleX(${(60-x.s)/60})"></i></div>
  </div>`;
}
function flipCdNum(id,val,key){
  const el=document.getElementById(id); if(!el)return;
  if(el.textContent!==val){
    el.textContent=val;
    if(cdPrev[key]!==val){
      cdPrev[key]=val;
      el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick');
    }
  }
}
function tickCountdown(){
  const stage=document.getElementById('cdStage');
  if(!stage||!P){stopCountdown();return;}
  const x=cdParts(stage.dataset.start);
  flipCdNum('cdD',x.ds,'d');
  flipCdNum('cdH',x.hs,'h');
  flipCdNum('cdM',x.ms2,'m');
  flipCdNum('cdS',x.ss,'s');
  const say=document.getElementById('cdSay'); if(say)say.textContent=cdMoodLine(x.ms);
  const bar=document.getElementById('cdBar'); if(bar)bar.style.transform=`scaleX(${Math.max(0.02,(60-x.s)/60)})`;
  if(!REDUCED){stage.classList.remove('chant');void stage.offsetWidth;stage.classList.add('chant');}
  if(x.ms<=0){
    stage.classList.add('go');
    stopCountdown();
    setTimeout(()=>{if(me&&P&&window.__v==='home')render(true);},1400);
  }
}
function spawnBurst(stage,clientX,clientY){
  if(REDUCED)return;
  const r=stage.getBoundingClientRect(), x=clientX-r.left, y=clientY-r.top;
  const cols=['#ffe332','#ff4d9e','#38a7ff','#5ce06f','#ffffff'];
  for(let i=0;i<14;i++){
    const el=document.createElement('i'), ang=(Math.PI*2*i/14)+(Math.random()-.5)*.35, dist=48+Math.random()*75;
    el.className='cd-pop';
    el.style.left=x+'px'; el.style.top=y+'px';
    el.style.background=cols[i%cols.length];
    el.style.setProperty('--tx',Math.round(Math.cos(ang)*dist)+'px');
    el.style.setProperty('--ty',Math.round(Math.sin(ang)*dist)+'px');
    el.style.setProperty('--rot',Math.round((Math.random()-.5)*420)+'deg');
    stage.appendChild(el);
    setTimeout(()=>el.remove(),780);
  }
}
function startCountdown(){
  stopCountdown();
  const stage=document.getElementById('cdStage');
  if(!stage)return;
  stage.addEventListener('click',e=>{
    if(e.target.closest('.cd-tools'))return;
    const blob=e.target.closest('.cd-blob');
    if(blob){blob.classList.remove('spin');void blob.offsetWidth;blob.classList.add('spin');}
    spawnBurst(stage,e.clientX,e.clientY);
  });
  cdTimer=setInterval(tickCountdown,1000);
}

/* ---------- pact wrapped ---------- */
const WR={open:null,srvOk:true,srvChecked:false,serverSeen:new Map(),triedAuto:new Set(),timer:null};
const wrLSKey=pid=>`pp-wrapped-${me?me.id:'anon'}-${pid}`;
const wrLocal=pid=>{try{return localStorage.getItem(wrLSKey(pid))||''}catch(e){return ''}};
const wrLocalSet=(pid,v)=>{try{localStorage.setItem(wrLSKey(pid),v)}catch(e){}};
const wrSeen=pid=>!!wrLocal(pid)||WR.serverSeen.has(pid);
const wrDone=pid=>wrLocal(pid)==='done'||WR.serverSeen.get(pid)==='done';
function loadWrappedSeen(){
  if(!me||WR.srvChecked||!window.PactWrapped)return;
  WR.srvChecked=true;
  Promise.resolve(sb.from('wrapped_views').select('pact_id,completed_at').eq('user_id',me.id)).then(({data,error})=>{
    let got=false;
    if(error)WR.srvOk=false;
    else (data||[]).forEach(r=>{if(r.pact_id&&!WR.serverSeen.has(r.pact_id)){WR.serverSeen.set(r.pact_id,r.completed_at?'done':'opened');got=true;}});
    if(got&&me&&!WR.open&&(window.__v==='home'||window.__v==='pact'))render();
    if(me)autoOpenWrapped();
  }).catch(()=>{WR.srvOk=false;if(me)autoOpenWrapped();});
}
function markWrappedSeen(pid,done){
  if(!me)return;
  const prev=wrLocal(pid), srv=WR.serverSeen.get(pid)||'';
  const val=(done||prev==='done'||srv==='done')?'done':'opened';
  if(prev!==val)wrLocalSet(pid,val);
  WR.serverSeen.set(pid,val);
  if(!WR.srvOk)return;
  const now=new Date().toISOString();
  const row={pact_id:pid,user_id:me.id,opened_at:now};
  if(val==='done')row.completed_at=now;
  Promise.resolve(sb.from('wrapped_views').upsert(row,{onConflict:'pact_id,user_id'})).then(r=>{
    const err=r&&r.error;
    if(err&&/does not exist|schema cache|relation|PGRST205|42P01|404|not find/i.test((err.message||'')+' '+(err.code||'')))WR.srvOk=false;
  }).catch(()=>{});
}
function autoOpenWrapped(){
  if(!me||WR.open||document.hidden||window.__v!=='home')return;
  if(!P||!hasEnded(P)||!WR.srvChecked)return;
  if(tourPending||($('#tour')&&$('#tour').open))return;
  const pid=P.id;
  if(wrSeen(pid)||WR.triedAuto.has(pid))return;
  WR.triedAuto.add(pid);
  clearTimeout(WR.timer);
  WR.timer=setTimeout(()=>{
    if(!me||WR.open||window.__v!=='home'||!P||P.id!==pid||!hasEnded(P))return;
    const dlg=$('#wrappedDlg'); if(dlg&&dlg.open)return;
    openWrapped(pid,{auto:true});
  },700);
}
function cleanupWrapped(){
  const w=WR.open; if(!w)return;
  w.timers.forEach(t=>clearTimeout(t)); w.timers.clear();
  w.rafs.forEach(id=>cancelAnimationFrame(id)); w.rafs.clear();
  WR.open=null;
  document.documentElement.classList.remove('wr-lock');
  const dlg=$('#wrappedDlg'); if(dlg)dlg.innerHTML='';
}
function afterWrappedClosed(was){
  if(!me||!was)return;
  if(location.hash.startsWith('#wrapped/')){history.replaceState(null,'','#home');route();return;}
  if(window.__v==='home'||window.__v==='pact')render();
}
function closeWrapped(silent){
  const dlg=$('#wrappedDlg'); if(!dlg)return;
  const was=WR.open;
  if(dlg.open)dlg.close();
  cleanupWrapped();
  if(!silent&&was)afterWrappedClosed(was);
}
function initWrappedDialog(){
  const dlg=$('#wrappedDlg'); if(!dlg||dlg.dataset.wrInit)return; dlg.dataset.wrInit='1';
  dlg.addEventListener('cancel',()=>{
    if(!WR.open)return;
    WR.closing=WR.open;
    cleanupWrapped();
  });
  dlg.addEventListener('close',()=>{
    if(dlg.open)return;
    const was=WR.open||WR.closing; WR.closing=null;
    if(!was)return;
    cleanupWrapped();
    afterWrappedClosed(was);
  });
}
const WR_H_TEST=()=>window.PactWrapped.helpers;
function wrDate(n){const d=WR_H_TEST().dateOfNum(n);return d.toLocaleDateString(undefined,{month:'short',day:'numeric'});}
function wrDateL(n){const d=WR_H_TEST().dateOfNum(n);return d.toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'});}
const wrHourL=h=>`${(h%12)||12}${h<12?'am':'pm'}`;
function wrOrd(n){const m=n%100;const s=(m>=11&&m<=13)?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th');return n+s;}
function wrBanner(p,compact){
  if(!p||!hasEnded(p)||!isMemberOf(p.id))return '';
  const seen=wrSeen(p.id), done=wrDone(p.id);
  const title=!seen?'Your Recap is ready':done?'Replay your Recap':'Your Recap is still here';
  return `<div class="wr-banner${compact?' compact':''}">
    <div class="wr-b-glow" aria-hidden="true"></div>
    <div class="wr-b-arts" aria-hidden="true">${discoBallSVG()}</div>
    <div class="wr-b-txt"><div class="wr-b-k">${esc(pactEmoji(p))} ${esc(p.name)} · recap</div><h3>${title}</h3><p>Your totals, your streak and the stats nobody knew — all in one recap.</p></div>
    <div class="wr-b-acts"><button type="button" class="wr-b-act" data-wrapp="${esc(p.id)}">${!seen?'Open your Recap':'Replay'} →</button></div>
  </div>`;
}
function wrShell(slides){
  const stars=[[7,12],[16,34],[27,9],[37,24],[58,14],[72,27],[83,10],[93,33],[11,70],[23,86],[45,80],[67,74],[87,82],[95,62]].map(([l,t],i)=>`<i style="left:${l}%;top:${t}%;--d:${2.4+(i%4)*.7}s;--dl:${(i%5)*.5}s"></i>`).join('');
  return `<div class="wr-stage" id="wrStage" tabindex="-1">
    <div class="wr-lights" aria-hidden="true"><div class="cd-beams"><i class="cd-beam b1"></i><i class="cd-beam b2"></i><i class="cd-beam b3"></i></div><div class="cd-stars">${stars}</div></div>
    <div class="wr-top">
      <div class="wr-prog" id="wrProg" role="progressbar" aria-label="Recap progress" aria-valuemin="1" aria-valuemax="${slides.length}" aria-valuenow="1">${slides.map(()=>'<i><b></b></i>').join('')}</div>
      <button type="button" class="wr-x" id="wrClose" aria-label="Close recap">${svg('<path d="M6 6l12 12M18 6 6 18"/>')}</button>
    </div>
    <div class="wr-body" id="wrBody" aria-live="polite"></div>
    <div class="wr-foot">
      <button type="button" class="wr-arrow" id="wrPrev" aria-label="Previous slide">${svg('<path d="M15 5l-7 7 7 7"/>')}</button>
      <span class="wr-count" id="wrCount"></span>
      <button type="button" class="wr-arrow" id="wrNext" aria-label="Next slide">${svg('<path d="M9 5l7 7-7 7"/>')}</button>
    </div>
    <div class="wr-pops" id="wrPops" aria-hidden="true"></div>
  </div>`;
}
function wrBurstAt(stage,clientX,clientY,n=16){
  if(REDUCED||!stage)return;
  const r=stage.getBoundingClientRect(), x=clientX-r.left, y=clientY-r.top;
  const cols=['#ffe332','#ff4d9e','#38a7ff','#5ce06f','#ffffff'];
  const host=$('#wrPops')||stage;
  for(let i=0;i<n;i++){
    const el=document.createElement('i'), ang=(Math.PI*2*i/n)+(Math.random()-.5)*.4, dist=56+Math.random()*115;
    el.className='cd-pop';
    el.style.left=x+'px'; el.style.top=y+'px';
    el.style.background=cols[i%cols.length];
    el.style.setProperty('--tx',Math.round(Math.cos(ang)*dist)+'px');
    el.style.setProperty('--ty',Math.round(Math.sin(ang)*dist)+'px');
    el.style.setProperty('--rot',Math.round((Math.random()-.5)*460)+'deg');
    host.appendChild(el);
    setTimeout(()=>el.remove(),780);
  }
}
function wrStep(d){const w=WR.open; if(!w||w.busy)return; wrGo(w.idx+d,d);}
function wrGo(i,dir=1,instant=false){
  const w=WR.open; if(!w)return;
  i=Math.max(0,Math.min(w.slides.length-1,i));
  const body=$('#wrBody'); if(!body)return;
  w.timers.forEach(t=>clearTimeout(t)); w.timers.clear();
  w.rafs.forEach(id=>cancelAnimationFrame(id)); w.rafs.clear();
  const changed=i!==w.idx;
  const paint=()=>{
    w.idx=i;
    body.className='wr-body in';
    body.innerHTML=w.slides[i].html;
    w.busy=false;
    wrChrome();
    wrBindSlide();
    wrEnhance(i);
  };
  if(instant||REDUCED||!body.firstChild||!changed){paint();return;}
  w.busy=true;
  body.className='wr-body '+(dir<0?'out-left':'out-right');
  const t=setTimeout(()=>{w.timers.delete(t);paint();},165);
  w.timers.add(t);
}
function wrChrome(){
  const w=WR.open; if(!w)return;
  document.querySelectorAll('#wrProg i').forEach((s,k)=>{s.className=k<w.idx?'done':k===w.idx?'now':'';});
  const pr=$('#wrProg'); if(pr)pr.setAttribute('aria-valuenow',String(w.idx+1));
  const c=$('#wrCount'); if(c)c.textContent=`${w.idx+1} / ${w.slides.length}`;
  const prev=$('#wrPrev'), next=$('#wrNext');
  if(prev)prev.disabled=w.idx<=0;
  if(next)next.disabled=w.idx>=w.slides.length-1;
  if(w.idx===w.slides.length-1)markWrappedSeen(w.pid,true);
}
function wrBindSlide(){
  const body=$('#wrBody'); if(!body)return;
  body.querySelectorAll('[data-wrnext]').forEach(b=>b.onclick=e=>{e.stopPropagation();wrStep(1);});
  body.querySelectorAll('[data-wrclose]').forEach(b=>b.onclick=e=>{e.stopPropagation();closeWrapped();});
  body.querySelectorAll('[data-wrreplay]').forEach(b=>b.onclick=e=>{e.stopPropagation();wrGo(0,-1);});
}
function wrEnhance(i){
  const w=WR.open; if(!w)return;
  const body=$('#wrBody'), stage=$('#wrStage'); if(!body||!stage)return;
  const s=w.slides[i];
  body.querySelectorAll('[data-wrcount]').forEach(el=>{
    const to=+el.dataset.wrcount||0, dec=+(el.dataset.wrdec||0), suf=el.dataset.wrsuffix||'';
    const show=v=>dec?Number(v).toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec})+suf:fmt(Math.round(v))+suf;
    const final=show(to);
    if(REDUCED){el.textContent=final;return;}
    const t0=performance.now(), dur=Math.max(650,Math.min(1500,+(el.dataset.wrdur||1150)));
    el.textContent=show(0);
    const step=now=>{
      if(WR.open!==w)return;
      const k=Math.min(1,(now-t0)/dur), v=to*(1-Math.pow(1-k,3));
      el.textContent=k<1?show(v):final;
      if(k<1&&el.isConnected){const id=requestAnimationFrame(step);w.rafs.add(id);}
    };
    const id=requestAnimationFrame(step); w.rafs.add(id);
  });
  if(s.bursts&&!REDUCED){
    s.bursts.forEach((b,k)=>{
      const t=setTimeout(()=>{
        if(WR.open!==w)return;
        const r=stage.getBoundingClientRect();
        wrBurstAt(stage,r.left+r.width*b.x,r.top+r.height*b.y,b.n||16);
      },b.delay||(k*170+220));
      w.timers.add(t);
    });
  }
}
function wrBind(){
  const table=$('#wrStage'); if(!table)return;
  const x=$('#wrClose'); if(x)x.onclick=e=>{e.stopPropagation();closeWrapped();};
  const prev=$('#wrPrev'), next=$('#wrNext');
  if(prev)prev.onclick=e=>{e.stopPropagation();wrStep(-1);};
  if(next)next.onclick=e=>{e.stopPropagation();wrStep(1);};
  table.onclick=e=>{
    if(e.target.closest('button,a,input,select,textarea,[data-wrstop]'))return;
    wrStep(1);
  };
  const dlg=$('#wrappedDlg');
  dlg.onkeydown=e=>{
    if(e.key==='ArrowRight'||e.key==='ArrowDown'||e.key==='PageDown'){e.preventDefault();wrStep(1);}
    else if(e.key==='ArrowLeft'||e.key==='ArrowUp'||e.key==='PageUp'){e.preventDefault();wrStep(-1);}
    else if(e.key==='Home'){e.preventDefault();wrGo(0,-1);}
    else if(e.key==='End'){const w=WR.open;if(w)wrGo(w.slides.length-1,1);}
    else if(e.key===' '&&!e.target.closest('button,a')){e.preventDefault();wrStep(1);}
  };
}
function buildWrappedSlides(p,st){
  const WP=window.PactWrapped, WD=WP.WD_SHORT, WDL=WP.WD_LONG;
  const u=esc(p.unit), pn=esc(p.name), me=st.me, pa=st.pact, slides=[];
  const heart='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21.5l8.8-8.8a5 5 0 0 0 0-7.1z"/></svg>';

  slides.push({id:'cover',bursts:[{x:.5,y:.36,n:16,delay:520}],html:`<div class="wr-slide wr-cover">
    <div class="wr-blob b1" aria-hidden="true">${BLOB.happy}</div>
    <div class="wr-blob b2" aria-hidden="true">${friendBlobSVG('#ff3d9a')}</div>
    <div class="wr-ball drop" style="--n:0"><div class="wr-cord"></div><div class="wr-dwrap"><div class="wr-disco">${discoBallSVG()}</div></div></div>
    <div class="wr-kicker" style="--n:1">${esc(pactEmoji(p))} ${pn} · recap</div>
    <h1 class="wr-cover-title" style="--n:2">Recap</h1>
    <p class="wr-sub" style="--n:3">${wrDateL(pa.startNum)} – ${wrDateL(pa.endNum)} · ${pa.days} ${pa.days===1?'day':'days'} · ${pa.crew} ${pa.crew===1?'member':'members'}</p>
    <button type="button" class="wr-cta" data-wrnext style="--n:4">Let’s go →</button>
    <p class="wr-sub small" style="--n:5">Tap anywhere or use ← → · Esc closes</p>
  </div>`});

  if(me.entries===0){
    slides.push({id:'total',html:`<div class="wr-slide wr-k-total">
      <div class="wr-kicker dim" style="--n:0">The headline</div>
      <div class="wr-emoji" style="--n:1">🪩</div>
      <div><span class="wr-value y wr-pop" style="--n:2">0</span></div>
      <div class="wr-label" style="--n:3">You didn’t log anything this time</div>
      <p class="wr-sub" style="--n:4">${pa.total>0?`The crew still logged <b>${fmt(pa.total)} ${u}</b> between them — here’s how the pact’s story went.`:`Nobody logged a single entry. Quiet pact, honest Recap.`}</p>
    </div>`});
  }else{
    slides.push({id:'total',bursts:[{x:.5,y:.38,n:22,delay:560}],html:`<div class="wr-slide wr-k-total">
      <div class="wr-kicker" style="--n:0">The headline</div>
      <div><span class="wr-value wr-slam" data-wrcount="${me.total}" style="--n:1">${fmt(me.total)}</span></div>
      <div class="wr-label" style="--n:2">${u} logged</div>
      <p class="wr-sub" style="--n:3">Across <b>${me.entries} ${me.entries===1?'entry':'entries'}</b> on <b>${me.activeDays} ${me.activeDays===1?'day':'different days'}</b> — about <b>${fmt(Math.round(me.avgPerSession*10)/10)}</b> every time you showed up.</p>
    </div>`});
  }

  if(me.bestDay){
    const bd=me.bestDay;
    const bits=[`${bd.entries} ${bd.entries===1?'entry':'entries'} that day`];
    if(bd.pactDayShare>=0.25&&pa.total>bd.total)bits.push(`${Math.round(bd.pactDayShare*100)}% of everything the crew logged that day`);
    slides.push({id:'bestday',bursts:[{x:.5,y:.42,n:16,delay:540}],html:`<div class="wr-slide wr-k-day">
      <div class="wr-kicker" style="--n:0">Your monster day</div>
      <div class="wr-daycard" style="--n:1">
        <div class="wr-daytop">${wrDateL(bd.day)}</div>
        <div class="wr-daynum"><span data-wrcount="${bd.total}" data-wrdur="1000">${fmt(bd.total)}</span><small>${u} in one day</small></div>
      </div>
      <p class="wr-sub" style="--n:2">${bits.join(' · ')}.${bd.day===pa.endNum&&pa.days>=3?' Saved for the very last day, too.':''}</p>
    </div>`});
  }

  if(me.entries>0){
    const stk=me.longestStreak;
    const grid=me.marks.length<=70?`<div class="wr-days" aria-hidden="true">${me.marks.map((d,i)=>`<i class="${d.hit?'on hit':(d.total>0?'on':'')}" style="--n:${i}"></i>`).join('')}</div>`:'';
    const line=stk.days>1?`Straight through from ${wrDate(stk.start)} to ${wrDate(stk.end)}.`:'One entry. Every streak starts with one.';
    slides.push({id:'streak',html:`<div class="wr-slide wr-k-streak">
      <div class="wr-sweep" aria-hidden="true"><i></i></div>
      <div class="wr-kicker" style="--n:0">Streak season</div>
      <div><span class="wr-value y wr-pop" data-wrcount="${stk.days}" style="--n:1">${stk.days}</span><span class="wr-streakunit" style="--n:1">${stk.days===1?'day':'days'} straight</span></div>
      <div class="wr-label" style="--n:2">${line}</div>
      ${grid}
      <p class="wr-sub" style="--n:3">You logged on <b>${me.activeDays} of ${pa.days} days</b>${me.dailyShare>0?` and hit your daily share of ${fmt(Math.round(me.dailyShare*10)/10)} ${u} on <b>${me.hitDays}</b> of them`:''}.</p>
    </div>`});
  }

  if(me.entries>=1){
    const wd=me.weekday, hr=me.hour, maxC=Math.max(1,...wd.byCount);
    const bars=wd.byCount.map((c,i)=>`<div class="wr-bar ${i===wd.index?'on':''}" style="--n:${i}"><i style="height:${Math.max(5,Math.round(c/maxC*100))}%"></i><span>${WD[i][0]}</span></div>`).join('');
    let extra='';
    if(me.lateShare>=0.3&&me.lateCount>=3)extra=`<b>${Math.round(me.lateShare*100)}%</b> of your entries landed after 10pm — night owl hours.`;
    else if(me.weekendShare>=0.5)extra=`<b>${Math.round(me.weekendShare*100)}%</b> of your total came on weekends.`;
    else if(me.weekendTotal===0&&me.entries>=5)extra=`Not one entry on a Saturday or Sunday.`;
    slides.push({id:'rhythm',html:`<div class="wr-slide wr-k-rhythm">
      <div class="wr-kicker" style="--n:0">Your prime time</div>
      <div><span class="wr-value wr-slam" style="--n:1">${wrHourL(hr.index)}</span></div>
      <div class="wr-label" style="--n:2">is your hour — and <b>${WDL[wd.index]}</b> is your day</div>
      <div class="wr-bars" role="img" aria-label="Entries by weekday">${bars}</div>
      ${extra?`<p class="wr-sub" style="--n:4">${extra}</p>`:''}
    </div>`});
  }

  if(pa.crew>1&&me.entries>0&&me.rank){
    const top=pa.ranking.slice(0,3);
    const mineRow=pa.ranking.find(r=>r.id===me.id);
    if(mineRow&&!top.some(r=>r.id===me.id))top.push(mineRow);
    const arr=top.length>=3?[top[1],top[0],top[2],...(top[3]?[top[3]]:[])]:top.slice().reverse();
    const pod=arr.map(r=>{
      const rk=top.indexOf(r)+1;
      return `<div class="wr-pod ${r.id===me.id?'me':''} p${Math.min(rk,3)}" style="--n:${rk}">${avatar(r.id,'md')}<b>${r.id===me.id?'You':esc(pname(r.id))}</b><div class="wr-pod-bar"><span>${fmt(r.total)}</span><small>${u}</small></div></div>`;
    }).join('');
    const bits=[];
    const topDay=me.peak.rank===1?me.peak.day:null;
    if(me.overtake&&topDay!=null&&topDay===me.overtake.day)bits.push(`You overtook <b>${esc(pname(me.overtake.userId))}</b> and took #1 on ${wrDate(topDay)}`);
    else{
      if(me.overtake)bits.push(`You overtook <b>${esc(pname(me.overtake.userId))}</b> on ${wrDate(me.overtake.day)}`);
      if(me.peak.rank===1&&me.rank!==1)bits.push(`You held #1 for ${me.daysAtOne} ${me.daysAtOne===1?'day':'days'}`);
      else if(me.peak.rank===1)bits.push(`You hit #1${me.peak.day!=null?` on ${wrDate(me.peak.day)}`:''}`);
      else if(me.rankChange>0)bits.push(`Up ${me.rankChange} ${me.rankChange===1?'spot':'spots'} from where you started`);
      else if(me.rankChange<0)bits.push(`Down ${Math.abs(me.rankChange)} from where you started`);
      else if(me.startRank!=null)bits.push(`Same spot from start to finish`);
    }
    if(me.passedBy)bits.push(`${esc(pname(me.passedBy.userId))} slipped past you on ${wrDate(me.passedBy.day)}`);
    slides.push({id:'rank',bursts:[{x:.5,y:.36,n:16,delay:620}],html:`<div class="wr-slide wr-k-rank">
      <div class="wr-kicker" style="--n:0">Finishing position</div>
      <div><span class="wr-value wr-slam" style="--n:1">#${me.rank}</span><span class="wr-streakunit" style="--n:1">of ${me.of}</span></div>
      <div class="wr-podium">${pod}</div>
      <p class="wr-sub" style="--n:4">${bits.length?bits.join('. ')+'.':'Out of '+me.of+' members.'}</p>
    </div>`});
  }

  if(pa.total>0&&me.entries>0){
    const pct=me.shareOfPact*100, pctTxt=(pct>=10?Math.round(pct):Math.round(pct*10)/10)+'%';
    const C=327, off=C*(1-Math.min(1,me.shareOfPact));
    slides.push({id:'slice',html:`<div class="wr-slide wr-k-slice">
      <div class="wr-kicker" style="--n:0">Your slice of the pie</div>
      <div class="wr-ring" style="--n:1;--c:${C};--full:${C};--off:${off.toFixed(1)}">
        <svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="wrRingGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe332"/><stop offset=".55" stop-color="#ff4d9e"/><stop offset="1" stop-color="#38a7ff"/></linearGradient></defs><circle class="bg" cx="60" cy="60" r="52"/><circle class="fg" cx="60" cy="60" r="52"/></svg>
        <div class="wr-ring-in"><b data-wrcount="${pct}" data-wrdec="${pct>=10?0:1}" data-wrsuffix="%" data-wrdur="1000">${pctTxt}</b><span>of the pact</span></div>
      </div>
      <div class="wr-label" style="--n:2">of the pact’s <b>${fmt(pa.total)} ${u}</b> was you</div>
      <p class="wr-sub" style="--n:3"><b>${fmt(me.total)}</b> from you, against a crew average of <b>${fmt(Math.round(pa.avgPerMember*10)/10)}</b> per member.</p>
    </div>`});
  }

  const social=me.reactionsReceived+me.commentsReceived+me.nudgesReceived+me.reactionsGiven+me.commentsGiven;
  if(social>0){
    const tiles=[];
    if(me.commentsReceived)tiles.push(`<div class="wr-tile"><b>${me.commentsReceived}</b><span>${me.commentsReceived===1?'comment':'comments'} on yours</span></div>`);
    if(me.nudgesReceived)tiles.push(`<div class="wr-tile"><b>${me.nudgesReceived}</b><span>${me.nudgesReceived===1?'nudge':'nudges'} sent your way</span></div>`);
    if(me.reactionsGiven)tiles.push(`<div class="wr-tile"><b>${me.reactionsGiven}</b><span>${me.reactionsGiven===1?'reaction':'reactions'} given</span></div>`);
    if(me.commentsGiven)tiles.push(`<div class="wr-tile"><b>${me.commentsGiven}</b><span>${me.commentsGiven===1?'comment':'comments'} written</span></div>`);
    const quotes=[];
    if(me.mostLiked)quotes.push(`<div class="wr-quote">Your most-liked entry: <b>${fmt(me.mostLiked.reps)} ${u}</b> on ${wrDate(me.mostLiked.day)} — ${me.mostLiked.count} ${me.mostLiked.count===1?'reaction':'reactions'}.</div>`);
    if(me.topAdmirer&&me.topAdmirer.count>=2)quotes.push(`<div class="wr-quote"><b>${esc(pname(me.topAdmirer.userId))}</b> hyped you up the most — ${me.topAdmirer.count} reactions.</div>`);
    const hearts=Array.from({length:9},(_,i)=>`<span class="wr-heart" style="left:${8+i*10}%;--n:${i};--r:${(i%2?1:-1)*(6+i*2)}deg">${heart}</span>`).join('');
    slides.push({id:'love',bursts:[{x:.5,y:.36,n:14,delay:560}],html:`<div class="wr-slide wr-k-love">
      <div class="wr-hearts" aria-hidden="true">${hearts}</div>
      <div class="wr-kicker" style="--n:0">The crew loved it</div>
      <div><span class="wr-value pink wr-slam" data-wrcount="${me.reactionsReceived}" style="--n:1">${fmt(me.reactionsReceived)}</span></div>
      <div class="wr-label" style="--n:2">${me.reactionsReceived===1?'reaction':'reactions'} on your logs</div>
      ${tiles.length?`<div class="wr-tiles">${tiles.join('')}</div>`:''}
      ${quotes.map((q,i)=>q.replace('class="wr-quote"',`class="wr-quote" style="--n:${i+3}"`)).join('')}
    </div>`});
  }

  if(me.surprises.length){
    const top=me.surprises[0], rest=me.surprises.slice(1,3);
    const facts=rest.map((s,i)=>`<div class="wr-fact" style="--n:${i}"><b>${esc(s.title)}</b><span>${esc(s.sub)}</span></div>`).join('');
    slides.push({id:'unknown',bursts:[{x:.5,y:.34,n:20,delay:620}],html:`<div class="wr-slide wr-k-unknown">
      <div class="wr-kicker" style="--n:0">Nobody knew</div>
      <div class="wr-reveal" style="--n:1"><div class="wr-spot" aria-hidden="true"></div>${esc(top.title)}</div>
      <p class="wr-sub" style="--n:2">${esc(top.sub)}</p>
      ${facts?`<div class="wr-facts">${facts}</div>`:''}
    </div>`});
  }

  if(me.word&&!me.surprises.slice(0,3).some(s=>s.key==='word')){
    slides.push({id:'word',html:`<div class="wr-slide wr-k-word">
      <div class="wr-kicker" style="--n:0">Your word of the pact</div>
      <div class="wr-word" style="--n:1">“${esc(me.word.word)}”</div>
      <div class="wr-label" style="--n:2">You wrote it in <b>${me.word.count}</b> of your ${me.noteCount} notes</div>
      <p class="wr-sub" style="--n:3">Your most-used word, out of everything you scribbled this pact.</p>
    </div>`});
  }

  const goalPct=pa.goalPct!=null?Math.round(pa.goalPct*100):null;
  const shareTxt=me.shareOfPact>0?(me.shareOfPact>=0.1?Math.round(me.shareOfPact*100)+'%':(Math.round(me.shareOfPact*1000)/10)+'%'):'0%';
  slides.push({id:'final',bursts:[{x:.5,y:.28,n:26,delay:320},{x:.26,y:.5,n:16,delay:640},{x:.74,y:.5,n:16,delay:860}],html:`<div class="wr-slide wr-k-final">
    <div class="wr-kicker" style="--n:0">That’s a wrap</div>
    <h2 class="wr-label" style="--n:1;font-size:clamp(24px,4.6vw,40px)">${esc(pactEmoji(p))} ${pn}</h2>
    ${pa.target>0?`<div class="wr-barline" style="--n:2">
      <div class="wr-track"><b style="--w:${Math.min(100,Math.max(0,goalPct))}%"></b></div>
      <span class="wr-sub small"><b>${fmt(pa.total)} of ${fmt(pa.target)} ${u}</b> · ${goalPct}% of the goal${pa.goalHit?' — smashed 🎉':''}</span>
    </div>`:''}
    <div class="wr-tiles" style="--n:3">
      <div class="wr-tile"><b>${pa.days}</b><span>${pa.days===1?'day':'days'}</span></div>
      <div class="wr-tile"><b>${pa.crew}</b><span>${pa.crew===1?'member':'members'}</span></div>
      <div class="wr-tile"><b>${fmt(pa.total)}</b><span>${u} total</span></div>
      ${me.entries>0?`<div class="wr-tile"><b>${me.rank?'#'+me.rank:'—'}</b><span>${me.rank?'your place':'your total'}</span></div>`:''}
    </div>
    <p class="wr-sub" style="--n:4">${me.entries>0?`You were <b>${shareTxt}</b> of everything this pact logged${me.bestDay?`, with your best day on <b>${wrDate(me.bestDay.day)}</b>`:''}. ${pa.goalHit?'Goal hit. What a pact.':'The goal stayed out of reach — next time.'}`:`You were here for the ride. Next pact, the scoreboard is yours.`}</p>
    <div class="wr-acts" style="--n:5">
      <button type="button" class="wr-btn hi" data-wrclose>Back to the pact</button>
      <button type="button" class="wr-btn ghost" data-wrreplay>Replay ↺</button>
    </div>
  </div>`});
  return slides;
}
function openWrapped(pid,opts={}){
  if(!me||!window.PactWrapped)return;
  const dlg=$('#wrappedDlg'); if(!dlg)return;
  const p=S.pacts.find(x=>x.id===pid)||null;
  if(!p||!isMemberOf(pid)){ if(!opts.fromRoute)toast('That Recap isn’t yours to open'); return; }
  if(!hasEnded(p)){ if(!opts.fromRoute)toast(`${p.name} hasn’t ended yet`); return; }
  if(WR.open){ if(WR.open.pid===pid)return; closeWrapped(); }
  const stats=PactWrapped.compute({
    pact:p, meId:me.id,
    members:membersByPact().get(pid)||[],
    sets:setsByPact().get(pid)||[],
    reactions:S.reactions, comments:S.comments,
    messages:msgsByPact().get(pid)||[],
    notifications:S.notifications,
    names:new Map(S.profiles.map(x=>[x.id,x.name]))
  });
  const slides=buildWrappedSlides(p,stats);
  WR.open={pid,stats,slides,idx:-1,busy:false,timers:new Set(),rafs:new Set()};
  dlg.innerHTML=wrShell(slides);
  initWrappedDialog();
  markWrappedSeen(pid,false);
  try{ if(!dlg.open)dlg.showModal(); }catch(e){ dlg.setAttribute('open',''); }
  document.documentElement.classList.add('wr-lock');
  wrBind();
  wrGo(0,1,true);
}

/* ---------- views ---------- */
function home(){
  if(!P) return noPact();
  if(!hasStarted(P)&&P.starts_on) return countdownStage(P);
  const c=calc(), G=goal(), A=act(P), pct=Math.min(100,c.total/G.target*100), left=Math.max(0,G.target-c.total), dl=daysLeft();
  const ended=hasEnded(), sets=isSetType(P), u=esc(P.unit);
  const paceDays = !hasStarted(P) && P?.starts_on ? Math.max(1,Math.round(dayNum(new Date(P.ends_on+'T00:00:00'))-dayNum(new Date(P.starts_on+'T00:00:00')))+1) : Math.max(1,ended?1:dl+1);
  const quota=(G.target-(c.total-c.todayReps))/paceDays, needToday=sets?Math.ceil(quota-c.todayReps):Math.ceil((quota-c.todayReps)*10)/10;
  const diff=c.weekReps-c.lastReps, canDiff=!P.starts_on||P.starts_on<localISO(c.ws), mx=Math.max(...c.days,1), todayIdx=(new Date().getDay()+6)%7;
  const signed=PM.filter(m=>m.signed_at).sort((a,b)=>new Date(a.signed_at)-new Date(b.signed_at)), meM=PM.find(m=>m.user_id===me.id);
  const w0=c.ws, w1=new Date(c.ws); w1.setDate(w1.getDate()+6); const mo=d=>d.toLocaleString(undefined,{month:'short'});
  const fq=feedQ.trim().toLowerCase();
  const us=userStats(me.id), shown=PS.filter(s=>(feedFilter==='all'||s.user_id===me.id)&&(!fq||pname(s.user_id).toLowerCase().includes(fq))), lim=feedLimit||pageSize(), ex=A.chips[2];
  return `
  <div class="hero">
    <span class="hero-blob" aria-hidden="true">${BLOB.happy}</span>
    <div class="hl">
      <div class="hero-greet">${esc(mascotCur.text)}</div>
      <div class="hrow"><span class="hname">${esc(G.title)}</span><span class="badge">${leftTxt()}</span></div>
      <div class="total"><span data-count="${c.total}" data-key="total-${P.id}">${fmt(c.total)}</span></div>
      <div class="of">of ${fmt(G.target)} ${u}</div>
      <div class="track"><b style="width:${pct}%"></b></div>
      <div class="pctrow"><span>${pct.toFixed(1)}%</span><span>${fmt(left)} to go</span></div>
    </div>
    <div class="hr">
      <div class="fact"><span>Today</span><b><span data-count="${c.todayReps}" data-key="today-${P.id}">${fmt(c.todayReps)}</span></b></div>
      <div class="fact"><span>Crew</span><b>${c.crew}</b></div>
      <div class="fact" title="What the crew still has to log today to stay on pace. Below zero means ahead of schedule."><span>${!hasStarted(P)?'Starts':'Still needed today'}</span><b class="${needToday<0&&left&&!ended&&hasStarted(P)?'ahead':''}">${!left?'Done':!hasStarted(P)?(P.starts_on?dshort(P.starts_on+'T00:00:00'):'Soon'):ended?'-':`<span data-count="${needToday}" data-key="need-${P.id}">${fmt(needToday)}</span>${needToday<0?'<em>ahead</em>':''}`}</b></div>
    </div>
    <div class="htools"><button id="invite" class="invite-btn" aria-label="Invite">${ICON.link}<span>Invite</span></button><a href="#pact/${P.id}" aria-label="Manage pact">${svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>')}</a>${canManage(P)?`<button id="editGoal" aria-label="Edit pact">${ICON.edit}</button>`:''}</div>
  </div>
  ${ended?wrBanner(P):''}
  <div class="hgrid">
   <div class="stack">
    ${ended?`<div class="card" id="logCard">
      <div class="row"><h3>Log ${sets?'a set':u}</h3></div>
      <div class="ended">${BLOB.sleeping}<p class="warn">This pact has ended — logging is closed.</p></div>
    </div>`:`<div class="card" id="logCard">
      <div class="row"><h3>Log ${sets?'a set':u}</h3>${us.todayReps?`<span class="pill up">${fmt(us.todayReps)} today</span>`:''}</div>
      ${!hasStarted(P)?(P.starts_on?countdownStage(P):`<div class="ended">${BLOB.sleeping}<p class="warn">This pact starts soon. Logging opens on the start date.</p></div>`):''}
      <div class="chips">${A.chips.map((n,i)=>`<button class="chip" style="--n:${i}" data-pick="${n}">${fmt(n)}</button>`).join('')}</div>
      <div class="logrow"><label class="field num"><input id="reps" type="number" inputmode="decimal" step="${A.step}" min="0" placeholder="${fmt(ex)}" aria-label="Amount" ${!hasStarted(P)?'disabled':''}><span class="unit">${esc(ushort(P))}</span></label><button class="btn hi" id="logBtn" ${!hasStarted(P)?'disabled':''}>Log</button></div>
      <label class="field note"><input id="note" maxlength="140" placeholder="Note (optional)" aria-label="Note (optional)" ${!hasStarted(P)?'disabled':''}></label>
    </div>`}
    <div class="card">
      <div class="row"><h3>This week</h3><span class="sub">${w0.getDate()} ${mo(w0)} to ${w1.getDate()} ${mo(w1)}</span></div>
      <div class="row" style="margin-top:12px"><div class="wk"><span data-count="${c.weekReps}" data-key="week-${P.id}">${fmt(c.weekReps)}</span><small>${u}</small></div>${diff&&canDiff?`<span class="pill ${diff>0?'up':''}">${diff>0?'+':'-'}${fmt(Math.abs(diff))} vs last week</span>`:''}</div>
      <div class="days">${c.days.map(d=>`<div class="day ${d?'':'zero'}"><i style="height:${d?Math.max(30,d/mx*100):0}%"></i></div>`).join('')}</div>
      <div class="dl">${'MTWTFSS'.split('').map((x,i)=>`<span class="${i===todayIdx?'t':''}">${x}</span>`).join('')}</div>
      <div class="wkstats"><div><span>Entries</span><b>${c.weekSets}</b></div><div><span>Active days</span><b>${c.active}/7</b></div><div><span>Top</span><b>${c.top?uname(c.top[0]):'-'}</b></div></div>
    </div>
    <div class="card pact-card">
      <div class="row"><h3>The pact</h3><span class="sub">${signed.length} signed</span></div>
      ${meM?.signed_at?`<div class="me-sign"><div class="sig">${uname(me.id)}</div><div class="sub">Signed ${dshort(meM.signed_at)}</div></div>`:`<button class="btn hi block" id="signBtn">Sign the pact</button>`}
      <div class="sigs">${signed.filter(m=>m.user_id!==me.id||!meM?.signed_at).map(m=>`<div><div class="sig">${uname(m.user_id)}</div><span class="sub">${dshort(m.signed_at)}</span></div>`).join('')}</div>
    </div>
   </div>
   <div class="stack">
    <div class="card feed capped" id="feedCard">
      <div class="feedhead"><h2>Feed</h2><div class="mseg"><button class="${feedFilter==='all'?'on':''}" data-ff="all">All</button><button class="${feedFilter==='mine'?'on':''}" data-ff="mine">Me</button></div></div>
      ${searchField('feed',feedQ)}
      <div class="feedlist">${shown.length?shown.slice(0,lim).map((s,i)=>feedItem(s,i)).join(''):empty(fq?'No matching entries.':feedFilter==='mine'?'You have not logged anything yet.':'No entries yet.',1)}</div>
      ${shown.length>lim?`<button class="seeall" id="more">Show more</button>`:''}
    </div>
   </div>
  </div>`;
}
function feedItem(s,i=0){
  const likes=reactBySet().get(s.id)||[], liked=likes.some(r=>r.user_id===me.id);
  const cm=commentBySet().get(s.id)||[], open=openComments.has(s.id), pp=pactMap().get(s.pact_id)||P;
  if(editEntry?.id===s.id)return `<div class="row-item ${NEWS.has(s.id)?'new':''}" style="--n:${Math.min(i,10)}">${avatar(s.user_id)}<div class="who">${editRow(s,pp)}</div></div>`;
  return `<div class="row-item ${NEWS.has(s.id)?'new':''}" style="--n:${Math.min(i,10)}">${avatar(s.user_id)}<div class="who">
    <div class="top"><span><b>${uname(s.user_id)}</b> ${phrase(pp,s.reps)}</span><span class="sub" title="${esc(fullTime(s.created_at))}">${ago(s.created_at)}</span></div>
    ${s.note?`<div class="nt">${esc(s.note)}</div>`:''}
    <div class="act"><button class="${liked?'liked':''} ${popId===s.id?'liked-pop':''}" data-like="${s.id}" aria-pressed="${liked}" aria-label="Like">${ICON.heart}${likes.length||''}</button>
    <button data-cm="${s.id}" aria-label="Comments">${ICON.chat}${cm.length||''}</button>
    ${s.user_id===me.id?`<button class="edit-ent" data-edit="${s.id}" aria-label="Edit entry">${ICON.edit}</button>`:''}${s.user_id===me.id||canManage(pp)?`<button class="del" data-del="${s.id}" aria-label="Delete entry">${ICON.trash}</button>`:''}</div>
    ${open?`<div class="cmts">${cm.map(c=>`<div><b>${uname(c.user_id)}</b> ${esc(c.body)}</div>`).join('')}</div><div class="cform"><input data-ci="${s.id}" maxlength="280" placeholder="Comment"><button class="btn sm" data-cs="${s.id}">Post</button></div>`:''}
  </div></div>`;
}

const PALETTE=['#5566ff','#f5c542','#22c58b','#ff7ab6','#38b6ff','#f08a24','#a78bfa','#14b8a6','#e4572e'];
const MO=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const BOARD_WIN_NAME={today:'Today',week:'This week',month:'This month',all:'All time'};
function boardRange(win,now){
  const WD=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const dLbl=d=>`${d.getDate()} ${MO[d.getMonth()]}`;
  if(win==='today')return `${WD[now.getDay()]} ${dLbl(now)}`;
  if(win==='week'){const s=weekStart(0),e=new Date(s);e.setDate(e.getDate()+6);return `${dLbl(s)} – ${dLbl(e)}`;}
  if(win==='month'){const e=new Date(now.getFullYear(),now.getMonth()+1,0);return `1 – ${e.getDate()} ${MO[now.getMonth()]}`;}
  const st=P&&P.starts_on?new Date(P.starts_on+'T00:00:00'):null;
  return st&&st<now?`since ${dLbl(st)}`:'every entry';
}
function board(){
  if(!P) return noPact();
  const now0=new Date(), t0=startOfDay(now0), ws0=weekStart(0), ms0=monthStart();
  const inWin=d=>boardWin==='today'?d>=t0:boardWin==='week'?d>=ws0:boardWin==='month'?d>=ms0:true;
  const bq=boardQ.trim().toLowerCase(), match=id=>!bq||pname(id).toLowerCase().includes(bq);
  const agg={};
  const G=goal();
  const days=[]; for(let i=13;i>=0;i--){const d=startOfDay(new Date());d.setDate(d.getDate()-i);days.push({d,v:0,today:i===0})}
  const idx={}; days.forEach((x,i)=>idx[dayKey(x.d)]=i);
  PS.forEach(s=>{
    const d=new Date(s.created_at);
    if(inWin(d)){const a=agg[s.user_id]??={reps:0,sets:0};a.reps+=s.reps;a.sets++}
    const i=idx[dayKey(s.created_at)]; if(i!==undefined)days[i].v+=s.reps;
  });
  const winRows=Object.entries(agg).sort((a,b)=>b[1].reps-a[1].reps);
  const rows=winRows.filter(([id])=>match(id)), mx=rows[0]?rows[0][1].reps:1;
  const people=winRows.map(([id,a])=>[id,a.reps]);
  const total=people.reduce((a,[,v])=>a+v,0), covered=Math.min(100,total/G.target*100);
  const R=48,C=2*Math.PI*R; let off=0; const u=esc(P.unit);
  const slices=people.map(([id,v],i)=>{const len=Math.min(C-off,v/G.target*C);const d=Math.max(0,len-.8);const el=`<circle r="${R}" cx="60" cy="60" fill="none" stroke="${PALETTE[i%PALETTE.length]}" stroke-width="16" stroke-dasharray="${d} ${C-d}" stroke-dashoffset="${-off}"/>`;off+=len;return el}).join('');
  const dmx=Math.max(...days.map(x=>x.v),1), logged=days.reduce((a,x)=>a+x.v,0);
  const wide=curLayout!=='mobile';
  const tabs=[['today','Today'],['week',wide?'This week':'Week'],['month',wide?'This month':'Month'],['all',wide?'All time':'All']];
  const winName=BOARD_WIN_NAME[boardWin]||'Today', range=boardRange(boardWin,now0);
  const emptyTxt=`Nothing logged ${{today:'today',week:'this week',month:'this month',all:'yet'}[boardWin]||'yet'}.`;
  return `
  <div class="board-head">
    <div class="seg" role="tablist" aria-label="Leaderboard period">${tabs.map(([k,l])=>`<button type="button" role="tab" aria-selected="${boardWin===k}" tabindex="${boardWin===k?0:-1}" class="${boardWin===k?'on':''}" data-win="${k}">${l}</button>`).join('')}</div>
    <div class="winbar" aria-live="polite"><b>${winName}</b><span>${range}</span></div>
  </div>
  ${searchField('board',boardQ)}
  <div class="bgrid">
  <div class="card ranks">${rows.length?rows.map(([id,a],i)=>`<a class="rank ${id===me.id?'me':''}" href="#u/${esc(id)}" style="--n:${Math.min(i,10)}"><span class="n">${i+1}</span>${avatar(id,'md')}<div class="mid"><span class="nm">${esc(pname(id))}</span><div class="bg"><i style="width:${a.reps/mx*100}%"></i></div></div><div class="v">${fmt(a.reps)}<small>${a.sets} ${a.sets===1?'entry':'entries'}</small></div></a>`).join(''):empty(bq?'No matching members.':emptyTxt,1)}</div>
  <div class="stack">
  <div class="card">
    <div class="row"><h3>Share of goal</h3><span class="pill">${covered.toFixed(1)}%</span></div>
    <div class="bsub">${winName} · ${range}</div>
    ${total?`<div class="donutwrap"><svg class="donut" viewBox="0 0 120 120" role="img" aria-label="Share of the goal by person, ${winName.toLowerCase()}"><g transform="rotate(-90 60 60)"><circle r="${R}" cx="60" cy="60" fill="none" stroke="var(--chip)" stroke-width="16"/>${slices}</g><text x="60" y="66" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor" font-family="var(--display)">${covered>0&&covered<1?covered.toFixed(1):covered.toFixed(0)}%</text></svg>
    <div class="legend">${people.slice(0,9).map(([id,v],i)=>`<div><i style="background:${PALETTE[i%PALETTE.length]}"></i><span>${uname(id)}</span><b>${(v/G.target*100).toFixed(1)}%</b></div>`).join('')}</div></div>`
    :empty(emptyTxt,1)}
  </div>
  <div class="card">
    <div class="row"><h3>Last 14 days</h3><span class="pill">${fmt(logged)} ${u}</span></div>
    <div class="bsub">All entries, any period</div>
    <div class="bars" role="img" aria-label="Daily totals for the last 14 days">${days.map((x,i)=>`<div class="c ${x.v?'':'zero'} ${x.today?'today':''}"><b>${x.v?fmt(x.v):''}</b><i style="--n:${i};height:${x.v?Math.max(4,x.v/dmx*100):2}%"></i></div>`).join('')}</div>
    <div class="xl">${days.map((x,i)=>`<span class="${x.today?'t':''}" title="${x.d.getDate()} ${MO[x.d.getMonth()]}">${x.d.getDate()}${(i===0||x.d.getDate()===1)?`<small>${MO[x.d.getMonth()]}</small>`:''}</span>`).join('')}</div>
  </div></div></div>`;
}

function chat(){
  if(!P) return noPact();
  let last='', html='';
  const canDel=canManage(P);
  PMSG.forEach((m,i)=>{
    const dk=dayKey(m.created_at); if(dk!==last){last=dk;const d=new Date(m.created_at);html+=`<div class="dsep">${dk===dayKey(new Date())?'Today':d.toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'})}</div>`}
    const mine=m.user_id===me.id, prev=PMSG[i-1], showName=!mine&&(!prev||prev.user_id!==m.user_id||dayKey(prev.created_at)!==dk);
    html+=`<div class="msgw ${mine?'me':''} ${NEWM.has(m.id)?'new':''}">${showName?`<div class="who">${uname(m.user_id)}</div>`:''}<div class="bub">${esc(m.body)}</div><div class="tm" title="${esc(fullTime(m.created_at))}">${tm(m.created_at)}${mine||canDel?`<button data-delmsg="${m.id}" aria-label="Delete message">${ICON.trash}</button>`:''}</div></div>`;
  });
  const t0=startOfDay(new Date()); const today={}; PS.forEach(s=>{if(new Date(s.created_at)>=t0)today[s.user_id]=(today[s.user_id]||0)+s.reps});
  const crew=PM.map(m=>prof(m.user_id)).filter(Boolean).sort((a,b)=>(today[b.id]||0)-(today[a.id]||0)||a.name.localeCompare(b.name));
  return `<div class="cgrid"><div class="card chatcard"><div class="chat" id="chatbox">${html||empty('No messages yet.',1)}</div>
  <button class="jump-btn hidden" id="chatJump" type="button">↓ Jump to bottom</button>
  <div class="chatbar"><label class="field"><input id="chatIn" maxlength="500" placeholder="Message" autocomplete="off" aria-label="Message" aria-keyshortcuts="/"></label><button class="send" id="chatSend" aria-label="Send">${ICON.send}</button></div></div>
  <div class="card crew"><div class="row" style="margin-bottom:6px"><h3>Crew</h3><span class="sub">${crew.length}</span></div>${crew.map(p=>`<div class="m">${avatar(p.id,'md')}<div><b>${uname(p.id)}</b><span>${today[p.id]?fmt(today[p.id])+' '+esc(P.unit)+' today':'Nothing today'}</span></div><i class="dot ${today[p.id]?'on':''}"></i></div>`).join('')}</div></div>`;
}

/* ----- pacts ----- */
function pactCard(p,i=0){
  const joined=isMemberOf(p.id), n=(membersByPact().get(p.id)||[]).length;
  const total=joined?sum(setsByPact().get(p.id)||[]):0, pct=Math.min(100,total/p.target*100), A=act(p);
  return `<div class="card pcard2" style="--n:${Math.min(i,8)}"><div class="row" style="align-items:flex-start"><div style="min-width:0"><h3>${esc(pactEmoji(p))} ${esc(p.name)}</h3><div class="sub" style="margin-top:3px">${A.label==='Custom'?esc(p.unit):A.label}</div></div>${visTag(p)}</div>
  ${joined?`<div><div class="pbar"><b style="width:${pct}%"></b></div><div class="sub" style="margin-top:7px">${fmt(total)} of ${fmt(p.target)} ${esc(p.unit)}</div></div>`:`<div class="sub">${fmt(p.target)} ${esc(p.unit)}</div>`}
  <div class="sub">${n} ${n===1?'member':'members'} · ${!hasStarted(p)&&p.starts_on?`Starts ${dshort(p.starts_on+'T00:00:00')}`:leftTxt(p)}</div>
  <div class="btnrow">${joined?`<button class="btn sm" data-open="${p.id}">Open</button><a class="btn sm ghost" href="#pact/${p.id}">Manage</a>`:`<button class="btn sm" data-joinp="${p.id}">Join</button><a class="btn sm ghost" href="#pact/${p.id}">Details</a>`}</div></div>`;
}
function pactsView(){
  const mine=myPacts(), ids=new Set(mine.map(p=>p.id)), disc=S.pacts.filter(p=>p.is_public&&!ids.has(p.id));
  return `<div class="page-title"><h1>Pacts</h1><button class="btn" id="newPact">${ICON.plus} New pact</button></div>
  <div class="card"><label class="lbl" for="joinCode">Join with a code or link</label><div class="joinrow" style="max-width:520px"><label class="field" style="flex:1"><input id="joinCode" placeholder="Code" autocomplete="off" autocapitalize="characters"></label><button class="btn" id="joinBtn">Join</button></div></div>
  <div class="feedhead" style="padding:6px 2px 0"><h2>Yours</h2></div>
  ${mine.length?`<div class="pgrid2">${mine.map(pactCard).join('')}</div>`:`<div class="card">${empty('You are not in any pacts.',1)}</div>`}
  <div class="feedhead" style="padding:6px 2px 0"><h2>Public</h2></div>
  ${disc.length?`<div class="pgrid2">${disc.map(pactCard).join('')}</div>`:`<div class="card">${empty('No public pacts to join.',1)}</div>`}`;
}

function pactPage(){
  const p=S.pacts.find(x=>x.id===viewPact);
  if(!p) return `<a class="sub backlink" href="#pacts">← Pacts</a><div class="card">${empty("This pact doesn't exist, or it's private.")}</div>`;
  const joined=isMemberOf(p.id), mgr=canManage(p), A=act(p), u=esc(p.unit);
  const mem=(membersByPact().get(p.id)||[]).slice(), psets=setsByPact().get(p.id)||[];
  const tot={}; psets.forEach(s=>tot[s.user_id]=(tot[s.user_id]||0)+s.reps);
  mem.sort((a,b)=>(b.role==='owner')-(a.role==='owner')||(tot[b.user_id]||0)-(tot[a.user_id]||0));
  const total=sum(psets), pct=Math.min(100,total/p.target*100), me_=mem.find(m=>m.user_id===me.id), bans=S.bans.filter(b=>b.pact_id===p.id);
  const t0=startOfDay(new Date()), loggedToday=new Set(psets.filter(s=>new Date(s.created_at)>=t0).map(s=>s.user_id));
  const activeToday=mem.filter(m=>loggedToday.has(m.user_id)).length;
  const dl=daysLeft(p), left=Math.max(0,p.target-total), needPerDay=!hasEnded(p)&&left>0?Math.ceil((left/(dl+1))*10)/10:0;
  const canNudge=(uid)=>joined&&uid!==me.id&&!loggedToday.has(uid);
  const nudgedKey=(uid)=>`pp-nudged-${p.id}-${uid}`;
  const alreadyNudged=(uid)=>{try{return (+localStorage.getItem(nudgedKey(uid))||0)>Date.now()-20*3600e3;}catch(e){return false;}};
  return `<a class="sub backlink" href="#pacts">← Pacts</a>
  <div class="card"><div class="row" style="align-items:flex-start;flex-wrap:wrap"><div style="min-width:0"><h2 style="font-size:clamp(26px,7vw,34px)">${esc(pactEmoji(p))} ${esc(p.name)}</h2>  <div class="sub" style="margin-top:6px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">${visTag(p)}<span>${A.label==='Custom'?u:A.label}</span><span>${fmt(p.target)} ${u}</span><span>${p.starts_on?`${hasStarted(p)?'Started':'Starts'} ${dshort(p.starts_on+'T00:00:00')}`:''}</span><span>${leftTxt(p)}</span></div></div>
  <div class="btnrow">${joined?`<button class="btn sm" data-open="${p.id}">Open</button>`:`<button class="btn sm" data-joinp="${p.id}">Join</button>`}${mgr?`<button class="btn sm ghost" data-editpact="${p.id}">${ICON.edit} Edit</button>`:''}</div></div>
  ${joined?`<div class="pgbar" style="margin-top:18px"><b style="width:${pct}%"></b></div><div class="sub" style="margin-top:7px">${fmt(total)} of ${fmt(p.target)} ${u}</div>
  <div class="pstats">
    <div class="pstat"><b>${pct.toFixed(1)}%</b><span>Progress</span></div>
    <div class="pstat"><b>${activeToday}/${mem.length}</b><span>Active today</span></div>
    <div class="pstat"><b>${left>0&&!hasEnded(p)?fmt(needPerDay):'-'}</b><span>Needed/day</span></div>
    <div class="pstat"><b>${psets.length}</b><span>Total entries</span></div>
  </div>`:''}
  ${mgr?`<div class="owner-acts">
    <button class="btn sm ghost" data-editrulesp="${p.id}">Edit rules</button>
    <button class="btn sm ghost" data-togglevis="${p.id}">${p.is_public?ICON.lock+' Make private':ICON.globe+' Make public'}</button>
    <button class="btn sm ghost" data-extendp="${p.id}">+7 days</button>
    <button class="btn sm ghost" data-exportp="${p.id}">Export CSV</button>
  </div>`:''}</div>
  ${joined&&hasEnded(p)?wrBanner(p,true):''}
  ${joined?`<div class="card"><h3>Invite</h3><div class="code" style="margin-top:8px">${esc(p.code)}</div><div class="btnrow"><button class="btn sm hi" data-sharep="${p.id}">${ICON.link} Share</button><button class="btn sm ghost" data-copylink="${p.id}">Copy link</button><button class="btn sm ghost" data-copycode="${p.id}">Copy code</button></div></div>`:''}
  ${rulesOf(p).length?`<div class="card"><div class="row"><h3>Rules</h3></div>${rulesList(rulesOf(p))}</div>`:''}
  <div class="card"><div class="row"><h3>Members</h3><span class="sub">${mem.length}</span></div>
  ${mem.map((m,i)=>`<div class="member" style="--n:${Math.min(i,10)}">${avatar(m.user_id,'md')}<div class="mid"><b>${joined?`<span class="mstatus ${loggedToday.has(m.user_id)?'on':''}" title="${loggedToday.has(m.user_id)?'Logged today':'No entry today'}"></span>`:''}${uname(m.user_id)}${m.role==='owner'?'<span class="owner-tag">Owner</span>':''}${m.user_id===me.id?'<span class="sub">you</span>':''}</b><span class="sub">${joined?`${fmt(tot[m.user_id]||0)} ${u}${loggedToday.has(m.user_id)?' · active today':''}`:'Joined '+dshort(m.joined_at)}</span></div>
  ${canNudge(m.user_id)||(mgr&&m.role!=='owner')?`<div class="macts">${canNudge(m.user_id)?`<button class="nudge-btn" data-nudge="${m.user_id}" data-nudgepact="${p.id}" ${alreadyNudged(m.user_id)?'disabled':''} title="${alreadyNudged(m.user_id)?'Already nudged today':`Nudge ${esc(pname(m.user_id))} — they haven't logged today`}" aria-label="Nudge ${esc(pname(m.user_id))}">${ICON.bell}</button>`:''}${mgr&&m.role!=='owner'?`<button data-own="${m.user_id}" data-pid="${p.id}">Make owner</button><button class="rm" data-rmm="${m.user_id}" data-pid="${p.id}">Remove</button>`:''}</div>`:''}</div>`).join('')}</div>
  ${mgr&&bans.length?`<div class="card"><div class="row"><h3>Removed</h3><span class="sub">${bans.length}</span></div>${bans.map(b=>`<div class="member">${avatar(b.user_id,'md')}<div class="mid"><b>${uname(b.user_id)}</b></div><div class="macts"><button data-unban="${b.user_id}" data-pid="${p.id}">Allow back</button></div></div>`).join('')}</div>`:''}
  ${(joined&&me_?.role==='member')||mgr?`<div class="card danger"><h3>Danger zone</h3><div class="btnrow" style="margin-top:12px">${joined&&me_?.role==='member'?`<button class="btn sm ghost" data-leave="${p.id}">Leave pact</button>`:''}${mgr?`<button class="btn sm red" data-delp="${p.id}">Delete pact</button>`:''}</div>${joined&&me_?.role==='owner'?'<p class="sub" style="margin-top:12px">Make someone else owner before leaving.</p>':''}</div>`:''}`;
}

function you(){
  const us=userStats(me.id), mine=us.mine;
  const d=draft||(draft={avatar_url:me.avatar_url||''});
  const myP=myPacts();
  return `<div class="ygrid">
  <div class="card pcard a-p">${avatar(me.id,'lg')}<div style="min-width:0"><h2>${uname(me.id)}${isAdmin?'<span class="owner-tag">Admin</span>':''}</h2><div class="em">${esc(authUser?.email||'')}</div>${TZ?`<div class="em">Time zone: ${esc(TZ.replace(/_/g,' '))}</div>`:''}${me.bio?`<div class="bio">${esc(me.bio)}</div>`:''}<a class="vp" href="#u/${me.id}">View my page</a><button class="vp" id="replayTour">Replay tutorial</button></div></div>
  <div class="a-m"><div class="sub" style="margin-bottom:7px">Stats in ${esc(P?.name||'this pact')}</div><div class="mini"><div class="card"><b><span data-count="${us.tot}" data-key="me-tot-${P?.id}">${fmt(us.tot)}</span></b><span>Total</span></div><div class="card"><b>${us.count}</b><span>Entries</span></div><div class="card"><b>${fmt(us.best)}</b><span>Best</span></div><div class="card"><b>${us.streak}</b><span>Streak</span></div></div></div>
  <div class="card a-d">
    <h3 style="margin-bottom:18px">Details</h3>
    <label class="lbl" for="pName">Name</label><div class="field"><input id="pName" maxlength="40" value="${esc(me.name)}"></div>
    <label class="lbl" for="pBio" style="margin-top:16px">Bio</label><div class="field area"><textarea id="pBio" rows="3" maxlength="160">${esc(me.bio||'')}</textarea></div>
    <div class="pgrid">
      <div class="ppic"><div><span class="lbl">Picture</span><div class="sq">${d.avatar_url?`<img src="${esc(d.avatar_url)}" alt="Profile picture">`:esc(initials(me.name))}</div></div>
        <div class="links" style="margin-top:24px"><button data-up="avatar">${d.avatar_url?'Replace':'Upload'}</button>${d.avatar_url?`<button class="mute" data-rm="avatar">Remove</button>`:''}</div></div>
    </div>
    <button class="btn" id="saveProfile" style="margin-top:22px">Save</button>
  </div>
  <div class="a-r stack">${myP.length?`<div class="card"><h3>Your pacts</h3>${myP.map(p=>{const s=userStats(me.id,p.id);return `<div class="recent"><span><a href="#pact/${p.id}" style="font-weight:600;text-decoration:none">${esc(p.name)}</a><br><span class="sub">${fmt(s.tot)} ${esc(p.unit)} · ${s.streak?`${s.streak}-day streak`:'no streak yet'}</span></span><button data-open="${p.id}">Open</button></div>`}).join('')}</div>`:''}
  ${mine.length?`<div class="card"><h3>Recent</h3>${mine.slice(0,6).map(s=>`<div class="recent">${editEntry?.id===s.id?`<div style="flex:1;min-width:0">${editRow(s,S.pacts.find(x=>x.id===s.pact_id)||P)}</div>`:`<span><b>${fmt(s.reps)}</b> <span class="sub">${esc(P.unit)} · ${s.note?esc(s.note)+' · ':''}${ago(s.created_at)}</span></span><div class="btnrow"><button data-edit="${s.id}">Edit</button><button class="rm" data-del="${s.id}" aria-label="Delete entry">Delete</button></div>`}</div>`).join('')}</div>`:''}</div>
  <button class="signout a-s" id="signOut2">${ICON.out} Sign out</button></div>`;
}

function userPage(){
  const p=prof(viewUser); if(!p) return `<div class="card">${empty('Person not found.')}</div><a class="link" href="#board">Back</a>`;
  const us=userStats(p.id);
  const signedHere=PM.find(m=>m.user_id===p.id)?.signed_at;
  return `<a class="sub backlink" href="#board">← Back</a>
  <div class="card pcard">${avatar(p.id,'lg')}<div style="min-width:0"><h2>${uname(p.id)}</h2>${p.bio?`<div class="bio">${esc(p.bio)}</div>`:''}${signedHere?`<div class="sig" style="font-size:24px;margin-top:6px">${uname(p.id)}</div>`:''}</div></div>
  ${P?`<div class="mini"><div class="card"><b>${fmt(us.tot)}</b><span>Total</span></div><div class="card"><b>${us.count}</b><span>Entries</span></div><div class="card"><b>${fmt(us.best)}</b><span>Best</span></div><div class="card"><b>${us.streak}</b><span>Streak</span></div></div>`:''}
  ${P?`<div class="card feed"><div class="feedhead"><h2>Recent</h2></div>${us.mine.slice(0,10).map((s,i)=>feedItem(s,i)).join('')||empty('Nothing logged yet.',1)}</div>`:''}`;
}

const rulesOf=p=>Array.isArray(p?.rules_items)?p.rules_items.filter(r=>r&&r.t):[];
const rulesList=items=>`<ul class="rules-list">${items.map((r,i)=>`<li style="--n:${Math.min(i,8)}"><div><b>${esc(r.t)}</b>${r.d?`<span>${esc(r.d)}</span>`:''}</div></li>`).join('')}</ul>`;
function syncRules(){ if(!rulesEdit)return; rulesEdit=rulesEdit.map((r,i)=>{const t=document.getElementById('rt-'+i),d=document.getElementById('rd-'+i);return {t:t?t.value:r.t,d:d?d.value:r.d}}); }
function rules(){
  const p=(rulesPactId&&S.pacts.find(x=>x.id===rulesPactId))||P;
  if(!p) return noPact();
  const mgr=canManage(p), items=rulesOf(p);
  if(rulesEdit&&mgr){
    return `<div class="page-title"><div><h1>Rules</h1><div class="sub">${esc(p.name)}</div></div><div class="btnrow"><button class="btn sm ghost" id="rCancel">Cancel</button><button class="btn sm" id="rSave">Save</button></div></div>
  <div class="card"><ul class="rules-list editing">${rulesEdit.map((r,i)=>`<li class="redit" style="--n:${Math.min(i,8)}"><div class="rfields"><input id="rt-${i}" maxlength="60" placeholder="Title" value="${esc(r.t)}" aria-label="Rule ${i+1} title"><textarea id="rd-${i}" rows="1" maxlength="300" placeholder="Description" aria-label="Rule ${i+1} description">${esc(r.d)}</textarea></div><button class="icon-btn" data-rdel="${i}" aria-label="Delete rule ${i+1}">${ICON.trash}</button></li>`).join('')}</ul>
  ${rulesEdit.length<12?`<button class="btn ghost block" id="rAdd" style="margin-top:12px">${ICON.plus} Add rule</button>`:''}</div>`;
  }
  return `<div class="page-title"><div><h1>Rules</h1><div class="sub">${esc(p.name)}</div></div>${mgr?`<button class="btn sm ghost" data-editrules="1">${ICON.edit} Edit</button>`:''}</div>
  ${items.length?`<div class="card">${rulesList(items)}</div>`:`<div class="card">${empty(mgr?'No rules yet. Add a few so everyone knows how this pact runs.':'No rules set for this pact yet.',1)}${mgr?'<div style="text-align:center;margin-top:4px"><button class="btn sm hi" data-editrules="1">Add rules</button></div>':''}</div>`}
  <div class="card row"><div><h3>Invite</h3><div class="sub" style="margin-top:2px">${esc(p.code)}</div></div><button class="btn sm hi" data-copylink="${p.id}">${ICON.link} Copy link</button></div>`;
}

/* ---------- tutorial ----------
   Starts by itself the first time an account signs in. Progress lives in the user's auth metadata
   ("pending" until finished or skipped), so a reload resumes it and other devices don't repeat it. */
let tourPending=false, tourSteps=[], tourAt=0;
const tourSeen=id=>{try{return localStorage.getItem('pp-tour-'+id)==='done'}catch(e){return false}};
const saveTour=state=>sb.auth.updateUser({data:{tutorial:state}}).catch(()=>{});
function buildTour(){
  const hi={art:'waving',title:`Welcome, ${me.name}`,text:'In a pact, a group chases one goal together and everyone logs what they do. Here is a quick look around.',next:'Show me'};
  const tab=(v,title,text,go)=>({at:`#tabs [data-v="${v}"]`,title,text,go});
  if(!P) return [hi,
    {go:'pacts',at:'#newPact',title:'Start a pact',text:'A quick step-by-step setup: pick an activity, set the goal and dates (including when it starts), then choose who can join.'},
    {go:'pacts',at:'.joinrow',title:'Or join one',text:'Got a code or invite link from a friend? Enter it here. Public pacts are listed further down.'},
    tab('home','Log on Home','Once you are in a pact, add your entries here and watch the total climb.','pacts'),
    tab('board','See who leads','Board ranks everyone by day, week, month or all time.','pacts'),
    tab('chat','Talk to your crew','Every pact has its own chat.','pacts'),
    {go:'pacts',art:'happy',title:'Ready to go',text:'All you need now is a pact.',skip:'Not now',alt:'Enter a code',onAlt:()=>$('#joinCode')?.focus(),next:'Create a pact',done:openCreate}];
  return [hi,
    {go:'home',at:'.hero .hl',title:'The shared goal',text:'Everything the group logs adds up here. The badge shows how long is left.'},
    {go:'home',at:'#logCard',title:'Log what you did',text:'Tap a quick amount or type your own, then press Log. A note is optional.'},
    ...(PM.some(m=>m.user_id===me.id&&!m.signed_at)?[{go:'home',at:'#signBtn',title:'Sign the pact',text:'Add your signature to show the group you are in.'}]:[]),
    tab('board','See who leads','Board ranks everyone by day, week, month or all time.','board'),
    tab('chat','Talk to your crew','Every pact has its own chat.','chat'),
    tab('pacts','More pacts','Create or join other pacts, and find the invite code for this one.','pacts'),
    {go:'home',art:'happy',title:'Ready to go',text:hasEnded()?'This pact has ended, but you can join or start another from Pacts.':'Log your first entry whenever you like.',next:hasEnded()?'Done':'Log an entry',done:()=>{if(!hasEnded())$('#reps')?.focus()}}];
}
function startTour(){
  tourPending=false; if($('#tour').open)return;
  tourSteps=buildTour(); $('#tour').showModal(); showStep(0);
}
function showStep(i){
  const s=tourSteps[i], last=i===tourSteps.length-1; tourAt=i;
  if(s.go&&location.hash!=='#'+s.go){history.replaceState(null,'','#'+s.go);route();}
  $('#main').classList.remove('anim');
  $('#tourArt').innerHTML=s.art?BLOB[s.art]:'';
  $('#tourTitle').textContent=s.title; $('#tourText').textContent=s.text;
  $('#tourCount').textContent=last?'':`${i+1} of ${tourSteps.length}`;
  $('#tourSkip').textContent=s.skip||'Skip'; $('#tourSkip').classList.toggle('hidden',last&&!s.skip);
  $('#tourBack').textContent=s.alt||'Back'; $('#tourBack').classList.toggle('hidden',!i);
  $('#tourNext').textContent=s.next||'Next';
  const el=s.at&&$(s.at);
  if(el&&el.closest('#main')){const r=el.getBoundingClientRect(), top=mqD.matches?40:78; scrollTo(0,Math.max(0,scrollY+r.top-top));}
  placeTour(); $('#tourNext').focus({preventScroll:true});
}
function placeTour(){
  if(!$('#tour').open||!tourSteps[tourAt])return;
  const s=tourSteps[tourAt], el=s.at&&$(s.at), hole=$('#tourHole'), card=$('#tourCard');
  const W=innerWidth, H=innerHeight, w=card.offsetWidth, h=card.offsetHeight, gap=16, m=12;
  const clamp=(v,max)=>Math.max(m,Math.min(v,max-m));
  const set=(n,o)=>Object.entries(o).forEach(([k,v])=>n.style[k]=v+'px');
  hole.classList.toggle('none',!el);
  if(!el){set(hole,{left:W/2,top:H/2,width:0,height:0}); set(card,{left:(W-w)/2,top:Math.max(m,(H-h)/2)}); return;}
  const r=el.getBoundingClientRect(), p=5;
  set(hole,{left:r.left-p,top:r.top-p,width:r.width+2*p,height:r.height+2*p});
  let left=clamp(r.left+r.width/2-w/2,W-w), top;
  if(mqD.matches&&el.closest('#side')){left=r.right+gap+p; top=clamp(r.top-10,H-h);}
  else if(r.bottom+gap+h+m<=H) top=r.bottom+gap;
  else if(r.top-gap-h>=m) top=r.top-gap-h;
  else top=H-h-m;
  set(card,{left,top});
}
function closeTour(){ if($('#tour').open)$('#tour').close(); tourSteps=[]; }
function endTour(then){
  try{localStorage.setItem('pp-tour-'+me.id,'done')}catch(e){}
  saveTour('done'); closeTour(); if(then)then();
}
$('#tourSkip').onclick=()=>endTour();
$('#tourBack').onclick=()=>{const s=tourSteps[tourAt]; s.onAlt?endTour(s.onAlt):showStep(tourAt-1);};
$('#tourNext').onclick=()=>{tourAt<tourSteps.length-1?showStep(tourAt+1):endTour(tourSteps[tourAt].done);};
$('#tour').addEventListener('cancel',e=>{e.preventDefault();endTour();});
addEventListener('resize',()=>{placeTour();syncFeedHeight()}); addEventListener('scroll',placeTour,{passive:true});

/* ---------- images ---------- */
function resize(file,max){return new Promise((res,rej)=>{const img=new Image(),u=URL.createObjectURL(file);img.onload=()=>{const r=Math.min(1,max/Math.max(img.width,img.height)),c=document.createElement('canvas');c.width=Math.round(img.width*r);c.height=Math.round(img.height*r);c.getContext('2d').drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(b=>b?res(b):rej(new Error('Could not process image')),'image/jpeg',.85)};img.onerror=()=>rej(new Error('That file is not an image'));img.src=u})}
const photoPath=url=>{
  if(!url)return '';
  const pre=`/storage/v1/object/public/photos/${me.id}/`, s=String(url), i=s.indexOf(pre);
  if(i<0)return '';
  try{return decodeURIComponent(s.slice(i+'/storage/v1/object/public/photos/'.length).split('?')[0]);}catch(e){return '';}
};
$('#fileIn').onchange=async e=>{
  const f=e.target.files[0]; e.target.value=''; if(!f||!pendingKind)return; const k=pendingKind;
  if(f.size>15*1024*1024){toast('Image is over 15 MB');return;}
  const oldDraft=draft?.[k+'_url'];
  toast('Uploading…');
  try{
    const blob=await resize(f,k==='avatar'?600:1400), path=`${me.id}/${k}-${Date.now()}.jpg`;
    const {error}=await sb.storage.from('photos').upload(path,blob,{contentType:'image/jpeg'}); if(error)throw error;
    draft[k+'_url']=sb.storage.from('photos').getPublicUrl(path).data.publicUrl;
    const oldP=oldDraft&&oldDraft!==me[k+'_url']?photoPath(oldDraft):'';
    if(oldP)sb.storage.from('photos').remove([oldP]).catch(()=>{});
    render(); toast('Photo added. Save to keep it.');
  }catch(err){toast(err.message||'Upload failed')}
};

/* ---------- pact actions ---------- */
async function refresh(){await load();render();}
async function joinCode(raw){
  let code=String(raw||'').trim(); const m=code.match(/join\/([A-Za-z0-9]+)/); if(m)code=m[1];
  if(!code){toast('Enter a code');return false;}
  if(joinBusy)return false; joinBusy=true;
  try{
    const {data,error}=await sb.rpc('join_pact',{p_code:code});
    if(error){toast(/Invalid/i.test(error.message)?'No pact matches that code':error.message);return false;}
    await load(); selectPact(data); toast('Joined'); return true;
  } finally { joinBusy=false; }
}
async function nudgeMember(targetId,pactId,btn){
  if(btn)btn.disabled=true;
  const {error}=await sb.rpc('nudge_member',{p_pact_id:pactId,p_target:targetId});
  if(error){toast(error.message);if(btn)btn.disabled=false;return;}
  try{localStorage.setItem(`pp-nudged-${pactId}-${targetId}`,String(Date.now()));}catch(e){}
  toast(`Nudged ${pname(targetId)}`);
  render();
}
async function joinPublic(id){
  if(joinBusy||isMemberOf(id))return; joinBusy=true;
  try{
    const {error}=await sb.from('pact_members').insert({pact_id:id,user_id:me.id,role:'member'});
    if(error){toast(error.code==='42501'?'You were removed from this pact':/23505|duplicate/i.test(String(error.code)+error.message)?'You are already in this pact':error.message);return;}
    await load(); selectPact(id); toast('Joined'); render();
  } finally { joinBusy=false; }
}
async function leavePact(id){
  if(!confirm('Leave this pact? Your entries stay.'))return;
  const {error}=await sb.from('pact_members').delete().match({pact_id:id,user_id:me.id}); if(error)return toast(error.message);
  await load(); toast('Left the pact'); location.hash='#pacts'; render();
}
async function removeMember(pid,uid){
  if(!confirm(`Remove ${pname(uid)}? They can't rejoin until you allow it.`))return;
  const {error}=await sb.from('pact_members').delete().match({pact_id:pid,user_id:uid}); if(error)return toast(error.message);
  toast('Removed'); await refresh();
}
async function makeOwner(pid,uid){
  if(!confirm(`Make ${pname(uid)} the owner? You become a member.`))return;
  const {error}=await sb.rpc('transfer_pact',{p:pid,new_owner:uid}); if(error)return toast(error.message);
  toast('Ownership transferred'); await refresh();
}
async function deletePact(id){
  const p=S.pacts.find(x=>x.id===id); if(!p)return;
  if(!confirm(`Delete "${p.name}" for everyone? Entries and chat are lost for good.`))return;
  const {data,error}=await sb.from('pacts').delete().eq('id',id).select(); if(error)return toast(error.message);
  if(!data?.length)return toast("You can't delete this pact");
  await load(); toast('Pact deleted'); location.hash='#pacts'; render();
}

/* visibility control (create + edit dialogs) */
function setVis(wrap,note,pub){
  document.querySelectorAll(wrap+' [data-vis]').forEach(b=>b.classList.toggle('on',(b.dataset.vis==='public')===pub));
  $(note).textContent=pub?'Anyone can find and join.':'Invite only, with a link or code.';
}
let newPublic=false, editPublic=false;
document.querySelectorAll('#nVis [data-vis]').forEach(b=>b.onclick=()=>{newPublic=b.dataset.vis==='public';setVis('#nVis','#nVisNote',newPublic)});
document.querySelectorAll('#eVis [data-vis]').forEach(b=>b.onclick=()=>{editPublic=b.dataset.vis==='public';setVis('#eVis','#eVisNote',editPublic)});

/* icon picker (shared by create + edit) */
function buildIconPicker(sel,current,onPick){
  const el=$(sel); if(!el)return;
  el.innerHTML=ICON_CHOICES.map(e=>`<button type="button" data-icon="${e}" class="${e===current?'on':''}" aria-label="Icon ${e}">${e}</button>`).join('');
  document.querySelectorAll(sel+' [data-icon]').forEach(b=>b.onclick=()=>{
    onPick(b.dataset.icon);
    document.querySelectorAll(sel+' [data-icon]').forEach(x=>x.classList.toggle('on',x===b));
  });
}
function paceHint(targetVal,endVal,hintSel,previewSel,unitText,startVal){
  const el=$(hintSel), pv=previewSel?$(previewSel):null;
  const t=parseFloat(targetVal), end=endVal?new Date(endVal+'T23:59:59'):null;
  const start=startVal?startOfDay(new Date(startVal+'T00:00:00')):startOfDay(new Date());
  if(!(t>0)||!end||end<start){if(el)el.textContent='';if(pv)pv.innerHTML='<span class="sub">Pick a start date, end date and target to see the daily pace.</span>';return;}
  // inclusive calendar-day span (DST-safe), at least 1 day
  const span=Math.max(1,Math.round(dayNum(startOfDay(new Date(endVal+'T00:00:00')))-dayNum(start))+1);
  const perDay=Math.ceil((t/span)*100)/100, perWeek=Math.ceil((perDay*7)*100)/100;
  if(el)el.textContent=`~ ${fmt(perDay)}/day`;
  if(pv){
    const u=unitText?` ${esc(unitText)}`:'';
    pv.innerHTML=`<div><span class="sub">Daily pace</span><br><b>${fmt(perDay)}${u}/day</b></div><div style="text-align:right"><span class="sub">${span} ${span===1?'day':'days'} total</span><br><b>~ ${fmt(perWeek)}${u}/wk</b></div>`;
  }
}

function exportPactCSV(p){
  const rows=[['Date','Member','Amount','Unit','Note']];
  S.sets.filter(s=>s.pact_id===p.id).forEach(s=>{
    rows.push([new Date(s.created_at).toISOString(),pname(s.user_id),s.reps,p.unit,s.note||'']);
  });
  const csv=rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'}), url=URL.createObjectURL(blob);
  const a=document.createElement('a'); a.href=url; a.download=`${p.name.toLowerCase().replace(/[^a-z0-9]+/g,'-')||'pact'}-entries.csv`;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  toast('CSV exported');
}

/* create dialog */
let newAct='pushups', nameTouched=false, newIcon='💪', newStep=1;
const nUnitText=()=>newAct==='custom'?($('#nUnit').value.trim()||'units'):ACT[newAct].unit;
function buildPresets(){
  $('#presets').innerHTML=Object.entries(ACT).map(([k,a])=>`<button type="button" data-pre="${k}" class="${k===newAct?'on':''}"><span class="pre-emoji">${a.emoji}</span><span class="pre-label">${esc(a.label)}</span><span class="pre-blurb">${esc(a.blurb)}</span></button>`).join('');
  document.querySelectorAll('#presets [data-pre]').forEach(b=>b.onclick=()=>{newAct=b.dataset.pre;applyPreset()});
}
function applyPreset(){
  const a=ACT[newAct]; buildPresets(); $('#unitF').classList.toggle('hidden',newAct!=='custom');
  $('#unitF').classList.remove('err'); $('#nTarget').value=a.target;
  if(!nameTouched)$('#nName').value=newAct==='custom'?'':a.label;
  newIcon=a.emoji; buildIconPicker('#nIcon',newIcon,v=>newIcon=v);
  updateCreatePreview();
}
function setCreateDuration(days){
  const start=$('#nStart').value||todayStr();
  const d=new Date(start+'T00:00:00'); d.setDate(d.getDate()+Math.max(0,days-1));
  $('#nEnd').value=localISO(d);
  document.querySelectorAll('#nDurChips [data-dur]').forEach(b=>b.classList.toggle('on',+b.dataset.dur===days));
  updateCreatePreview();
}
function updateCreatePreview(){
  const start=$('#nStart')?$('#nStart').value:todayStr();
  paceHint($('#nTarget').value,$('#nEnd').value,'#nPaceHint','#nPreview',nUnitText(),start);
  const rev=$('#nReview'); if(!rev)return;
  const name=$('#nName').value.trim()||ACT[newAct].label;
  const target=parseFloat($('#nTarget').value);
  const end=$('#nEnd').value;
  const unit=nUnitText();
  const span=(start&&end)?(Math.round(dayNum(new Date(end+'T00:00:00'))-dayNum(new Date(start+'T00:00:00')))+1):0;
  const perDay=(target>0&&span>0)?Math.ceil((target/span)*100)/100:0;
  rev.innerHTML=`<div style="display:grid;gap:6px"><div><span class="sub">Pact</span><br><b>${esc(newIcon)} ${esc(name)}</b></div><div><span class="sub">Goal</span><br><b>${target>0?fmt(target):'—'} ${esc(unit)}</b></div><div><span class="sub">Dates</span><br><b>${start?dshort(start+'T00:00:00'):'—'} → ${end?dshort(end+'T00:00:00'):'—'}</b>${span>0?` <span class="sub">(${span} ${span===1?'day':'days'})</span>`:''}</div>${perDay>0?`<div><span class="sub">Pace</span><br><b>~ ${fmt(perDay)} ${esc(unit)}/day</b></div>`:''}<div><span class="sub">Visibility</span><br><b>${newPublic?'Public — anyone can find and join':'Private — invite link or code'}</b></div></div>`;
}
function showCreateStep(n){
  newStep=n;
  for(let i=1;i<=4;i++){const el=$('#wiz'+i); if(el)el.classList.toggle('hidden',i!==n);}
  const labels=['','Activity','Goal & dates','Details','Review'];
  const step=$('#wizStepLabel'); if(step)step.textContent=`Step ${n} of 4: ${labels[n]}`;
  const bar=$('#wizBar'); if(bar)bar.style.width=(n*25)+'%';
  $('#nBack').classList.toggle('hidden',n===1);
  $('#nNext').classList.toggle('hidden',n===4);
  $('#nCreate').classList.toggle('hidden',n!==4);
  $('#nCancel').textContent=n===1?'Cancel':'Cancel';
  if(n===4) updateCreatePreview();
}
function validateCreateStep(n){
  if(n===1) return true;
  if(n===2){
    const name=$('#nName').value.trim();
    const unit=nUnitText();
    const target=parseFloat($('#nTarget').value);
    const start=$('#nStart').value;
    const end=$('#nEnd').value;
    if(!name){toast('Add a name');$('#nName').focus();return false;}
    if(!unit){$('#unitF').classList.add('err');toast('Add a unit');$('#nUnit').focus();return false;}
    if(!(target>0)){toast('Set a target above zero');$('#nTarget').focus();return false;}
    if(target>1000000000){toast('Target is too big');$('#nTarget').focus();return false;}
    if(!start){toast('Pick a start date');$('#nStart').focus();return false;}
    if(start<todayStr()){toast('Start date can’t be in the past');$('#nStart').focus();return false;}
    if(!end){toast('Pick an end date');$('#nEnd').focus();return false;}
    if(end<start){toast('End date must be on or after the start date');$('#nEnd').focus();return false;}
    return true;
  }
  return true;
}
function openCreate(){
  newAct='pushups'; nameTouched=false; newPublic=false; newStep=1;
  $('#nUnit').value=''; $('#nRuleTitle').value='';
  $('#nStart').value=todayStr();
  setCreateDuration(30);
  setVis('#nVis','#nVisNote',false); applyPreset(); showCreateStep(1); $('#pactDlg').showModal();
}
document.querySelectorAll('#nDurChips [data-dur]').forEach(b=>b.onclick=()=>setCreateDuration(+b.dataset.dur));
$('#nName').oninput=()=>{nameTouched=true;updateCreatePreview();};
$('#nTarget').oninput=()=>updateCreatePreview();
$('#nStart').oninput=()=>{document.querySelectorAll('#nDurChips [data-dur]').forEach(b=>b.classList.remove('on'));updateCreatePreview();};
$('#nEnd').oninput=()=>{document.querySelectorAll('#nDurChips [data-dur]').forEach(b=>b.classList.remove('on'));updateCreatePreview();};
$('#nUnit').oninput=()=>{$('#unitF').classList.remove('err');updateCreatePreview();};
$('#nCancel').onclick=()=>$('#pactDlg').close();
$('#nClose').onclick=()=>$('#pactDlg').close();
$('#nBack').onclick=()=>{if(newStep>1)showCreateStep(newStep-1);};
$('#nNext').onclick=()=>{if(validateCreateStep(newStep))showCreateStep(newStep+1);};
$('#nCreate').onclick=async()=>{
  if(!validateCreateStep(2)){showCreateStep(2);return;}
  const name=$('#nName').value.trim(), target=parseFloat($('#nTarget').value), start=$('#nStart').value, end=$('#nEnd').value, a=ACT[newAct];
  const unit=newAct==='custom'?$('#nUnit').value.trim():a.unit;
  const starterRule=$('#nRuleTitle').value.trim();
  $('#nCreate').disabled=true;
  let res=await sb.rpc('create_pact',{p_name:name,p_activity:newAct,p_unit:unit,p_target:target,p_starts_on:start,p_ends_on:end,p_is_public:newPublic,p_rules:null,p_icon:newIcon});
  // Backward compat if migration_start_date.sql has not been run yet.
  if(res.error && /function .*create_pact.*does not exist|Could not find the function|schema cache/i.test(res.error.message||'')){
    res=await sb.rpc('create_pact',{p_name:name,p_activity:newAct,p_unit:unit,p_target:target,p_ends_on:end,p_is_public:newPublic,p_rules:null,p_icon:newIcon});
  }
  const {data,error}=res;
  if(error){$('#nCreate').disabled=false;return toast(error.message);}
  if(starterRule&&data?.id){
    const r=await sb.from('pacts').update({rules_items:[{t:starterRule,d:''}]}).eq('id',data.id);
    if(r.error)toast(r.error.message);
  }
  $('#nCreate').disabled=false;
  $('#pactDlg').close(); await load(); selectPact(data.id); toast('Pact created'); location.hash='#pact/'+data.id; if(window.__v==='pact')render();
};
/* edit dialog */
let editId=null, editIcon='🤝', editUnit='';
function openEdit(id){
  const p=S.pacts.find(x=>x.id===id); if(!p)return; editId=id; editPublic=p.is_public; editUnit=p.unit||'';
  $('#eName').value=p.name; $('#eTarget').value=p.target; $('#eStart').value=p.starts_on||''; $('#eEnd').value=p.ends_on;
  const ul=$('#eUnitLbl'); if(ul)ul.textContent=editUnit?`(${editUnit})`:'';
  editIcon=pactEmoji(p); buildIconPicker('#eIcon',editIcon,v=>editIcon=v);
  paceHint(p.target,p.ends_on,'#ePaceHint','#ePreview',editUnit,p.starts_on);
  setVis('#eVis','#eVisNote',editPublic); $('#editDlg').showModal();
}
document.querySelectorAll('#eDurChips [data-ext]').forEach(b=>b.onclick=()=>{
  const cur=$('#eEnd').value?new Date($('#eEnd').value+'T12:00:00'):new Date();
  const base=cur<new Date()?new Date():cur;
  base.setDate(base.getDate()+(+b.dataset.ext));
  $('#eEnd').value=localISO(base);
  paceHint($('#eTarget').value,$('#eEnd').value,'#ePaceHint','#ePreview',editUnit,$('#eStart').value);
});
$('#eTarget').oninput=()=>paceHint($('#eTarget').value,$('#eEnd').value,'#ePaceHint','#ePreview',editUnit,$('#eStart').value);
$('#eStart').oninput=()=>paceHint($('#eTarget').value,$('#eEnd').value,'#ePaceHint','#ePreview',editUnit,$('#eStart').value);
$('#eEnd').oninput=()=>paceHint($('#eTarget').value,$('#eEnd').value,'#ePaceHint','#ePreview',editUnit,$('#eStart').value);
$('#eCancel').onclick=()=>$('#editDlg').close();
$('#eClose').onclick=()=>$('#editDlg').close();
[$('#pactDlg'),$('#editDlg')].forEach(d=>d.addEventListener('click',e=>{if(e.target!==d)return;const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}));
$('#eSave').onclick=async()=>{
  const name=$('#eName').value.trim(), target=parseFloat($('#eTarget').value), start=$('#eStart').value, end=$('#eEnd').value;
  if(!name||!(target>0)||!start||!end)return toast('Fill in name, target, start and end date');
  if(target>1000000000)return toast('Target is too big');
  if(end<start)return toast('End date must be on or after the start date');
  const payload={name,target,starts_on:start,ends_on:end,is_public:editPublic,icon:editIcon};
  let {data,error}=await sb.from('pacts').update(payload).eq('id',editId).select();
  if(error && /starts_on|schema cache|column/i.test(error.message||'')){
    const retry=await sb.from('pacts').update({name,target,ends_on:end,is_public:editPublic,icon:editIcon}).eq('id',editId).select();
    data=retry.data; error=retry.error;
    if(!error) toast('Saved (start date needs DB migration to take effect)');
  }
  if(error)return toast(error.code==='42501'?"Only the owner can change this":error.message);
  if(!data?.length)return toast("You can't edit this pact");
  $('#editDlg').close(); toast('Saved'); await refresh();
};

/* ---------- events ---------- */
function bind(){
  const q=(s,fn)=>document.querySelectorAll('#main '+s).forEach(fn);
  const iv=$('#invite'); if(iv) iv.onclick=()=>shareInvite(P);
  q('[data-wrapp]',b=>b.onclick=()=>openWrapped(b.dataset.wrapp));
  q('[data-pick]',b=>b.onclick=()=>{$('#reps').value=b.dataset.pick;document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c===b));if(curLayout!=='mobile')$('#reps').focus();});
  const r=$('#reps'); if(r){r.oninput=()=>document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c.dataset.pick===r.value)); r.onkeydown=e=>{if(e.key==='Enter')$('#logBtn').click()}; $('#note').onkeydown=e=>{if(e.key==='Enter')$('#logBtn').click()};}
  const lb=$('#logBtn'); if(lb) lb.onclick=async()=>{
    const amt=Math.round(parseFloat($('#reps').value)*100)/100; if(!(amt>0)||amt>10000){toast('Enter an amount up to 10,000');return;}
    if(isSetType(P)&&!Number.isInteger(amt)){toast('Whole numbers only');return;}
    if(!hasStarted()){toast('This pact has not started yet');return;}
    if(hasEnded()){toast('This pact has ended');return;}
    lb.disabled=true;
    // The offline queue lives in js/pwa.js: it inserts directly when online and parks the
    // log in IndexedDB when the signal is bad, so a log written offline lands exactly once.
    const r=window.PACT_PWA?await trackBusy(PACT_PWA.log({user_id:me.id,pact_id:P.id,reps:amt,note:$('#note').value.trim()||null},P))
      :await trackBusy(sb.from('sets').insert({user_id:me.id,pact_id:P.id,reps:amt,note:$('#note').value.trim()||null}).select().single().then(x=>x.error?{error:x.error.message}:{data:x.data}));
    if(r.error){toast(r.error);lb.disabled=false;return;}
    if(r.data&&!S.sets.some(s=>s.id===r.data.id)){S.sets.unshift({...r.data,reps:+r.data.reps});touch();}
    $('#reps').value='';$('#note').value=''; toast(r.queued?'Saved — sending when you\'re back online':`Logged ${fmt(amt)} ${P.unit}`); render();};
  const eg=$('#editGoal'); if(eg) eg.onclick=()=>openEdit(P.id);
  const sg=$('#signBtn'); if(sg) sg.onclick=async()=>{const {error}=await sb.rpc('sign_pact',{p:P.id}); if(error)return toast(error.message); toast('Signed'); await refresh();};
  q('[data-ff]',b=>b.onclick=()=>{feedFilter=b.dataset.ff;feedLimit=0;render();});
  const mo=$('#more'); if(mo) mo.onclick=()=>{feedLimit=(feedLimit||pageSize())+pageSize();render();};
  q('[data-like]',b=>b.onclick=async()=>{
    const id=+b.dataset.like; if(likeBusy.has(id))return; likeBusy.add(id);
    try{
      const has=S.reactions.some(x=>x.set_id===id&&x.user_id===me.id);
      if(has){
        const {error}=await sb.from('reactions').delete().match({set_id:id,user_id:me.id});
        if(error){toast(error.message);return;}
        S.reactions=S.reactions.filter(x=>!(x.set_id===id&&x.user_id===me.id));
        touch(); popId=null; render();
      } else {
        const {data,error}=await sb.from('reactions').insert({set_id:id,user_id:me.id}).select().single();
        if(error){toast(error.message);return;}
        if(data&&!S.reactions.some(x=>x.set_id===data.set_id&&x.user_id===data.user_id)){S.reactions.push(data);touch();}
        popId=id; render();
        setTimeout(()=>{if(popId===id){popId=null;document.querySelector(`[data-like="${id}"]`)?.classList.remove('liked-pop');}},600);
      }
    } finally { likeBusy.delete(id); }
  });
  q('[data-cm]',b=>b.onclick=()=>{const id=+b.dataset.cm; openComments.has(id)?openComments.delete(id):openComments.add(id); render(); const i=document.querySelector(`[data-ci="${id}"]`); if(i)i.focus();});
  q('[data-cs]',b=>b.onclick=async()=>{const id=+b.dataset.cs, inp=document.querySelector(`[data-ci="${id}"]`), body=inp.value.trim(); if(!body)return; inp.value='';
    const {data,error}=await trackBusy(sb.from('comments').insert({set_id:id,user_id:me.id,body}).select().single());
    if(error){toast(error.message); inp.value=body; return;} if(data&&!S.comments.some(c=>c.id===data.id)){S.comments.push(data);touch();} render();});
  q('[data-ci]',i=>i.onkeydown=e=>{if(e.key==='Enter')document.querySelector(`[data-cs="${i.dataset.ci}"]`).click()});
  q('[data-del]',b=>b.onclick=()=>deleteEntry(+b.dataset.del));
  q('[data-edit]',b=>b.onclick=()=>{const id=+b.dataset.edit;editEntry=editEntry?.id===id?null:{id};render();if(editEntry)document.getElementById('edReps-'+id)?.focus();});
  q('[data-edcancel]',b=>b.onclick=()=>{editEntry=null;render();});
  q('[data-edsave]',b=>b.onclick=async()=>{
    const id=+b.dataset.edsave, s=S.sets.find(x=>x.id===id);if(!s)return;
    const rp=document.getElementById('edReps-'+id), nt=document.getElementById('edNote-'+id);
    const amt=Math.round(parseFloat(rp?.value)*100)/100;
    if(!(amt>0)||amt>10000){toast('Enter an amount up to 10,000');return;}
    const pp=S.pacts.find(x=>x.id===s.pact_id)||P;
    if(isSetType(pp)&&!Number.isInteger(amt)){toast('Whole numbers only');return;}
    const note=nt?nt.value.trim():s.note||'';
    b.disabled=true;
    const {data,error}=await trackBusy(sb.from('sets').update({reps:amt,note:note||null}).eq('id',id).select().single());
    b.disabled=false;
    if(error)return toast(error.message);
    if(data){const i=S.sets.findIndex(x=>x.id===id);if(i>=0){S.sets[i]={...S.sets[i],...data,reps:+data.reps};touch();}}
    editEntry=null;toast('Entry updated');render();
  });
  q('.edit-row input',i=>i.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();document.querySelector(`[data-edsave="${i.dataset.ed}"]`)?.click();}else if(e.key==='Escape'){editEntry=null;render();}});
  q('[data-qscope]',i=>i.oninput=e=>{if(e.isComposing)return;const sc=i.dataset.qscope,v=i.value;clearTimeout(qInputT);qInputT=setTimeout(()=>{qInputT=null;if(sc==='feed')feedQ=v;else boardQ=v;render();},120);});
  q('[data-clearq]',b=>b.onclick=()=>{clearTimeout(qInputT);qInputT=null;const sc=b.dataset.clearq,inp=document.getElementById(sc+'Search');if(inp)inp.value='';if(sc==='feed')feedQ='';else boardQ='';render();});
  q('[data-win]',b=>b.onclick=()=>{boardWin=b.dataset.win;render(true);});
  const seg=$('#main .seg'); if(seg) seg.addEventListener('keydown',e=>{ if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return; const bs=[...seg.querySelectorAll('[data-win]')],i=bs.indexOf(document.activeElement); if(i<0)return; e.preventDefault(); const n=bs[(i+(e.key==='ArrowRight'?1:bs.length-1))%bs.length]; n.focus(); n.click(); document.querySelector('#main .seg button.on')?.focus(); });
  const mar=$('#markAllRead'); if(mar) mar.onclick=markAllNotifsRead;
  q('[data-notif]',b=>b.onclick=()=>{markNotifRead(+b.dataset.notif);const pid=b.dataset.npact,go=b.dataset.ngo||'home',sid=+b.dataset.nset;if(sid)openComments.add(sid);if(pid&&isMemberOf(pid)&&pid!==curId)selectPact(pid);location.hash='#'+go;if(window.__v===go)render(true);});
  const comp=$('#companion'); if(comp&&!comp.dataset.bound){comp.dataset.bound='1';comp.onclick=()=>{comp.classList.remove('bounce');void comp.offsetWidth;comp.classList.add('bounce');};}
  q('[data-up]',b=>b.onclick=()=>{pendingKind=b.dataset.up;$('#fileIn').click();});
  q('[data-rm]',b=>b.onclick=()=>{draft[b.dataset.rm+'_url']='';render();});
  const sp=$('#saveProfile'); if(sp) sp.onclick=async()=>{
    const name=$('#pName').value.trim(); if(!name){toast('Name can\'t be empty');return;}
    const keys=['avatar'];
    const oldPaths=keys.map(k=>draft[k+'_url']!==me[k+'_url']?photoPath(me[k+'_url']):'').filter(Boolean);
    const payload={name,bio:$('#pBio').value.trim()||null,avatar_url:draft.avatar_url||null};
    sp.disabled=true;
    const {data,error}=await trackBusy(sb.from('profiles').update(payload).eq('id',me.id).select().single());
    sp.disabled=false; if(error)return toast(error.message);
    if(oldPaths.length)sb.storage.from('photos').remove(oldPaths).catch(()=>{});
    if(data){me={...me,...data};const i=S.profiles.findIndex(x=>x.id===me.id);if(i>=0)S.profiles[i]=me;touch();}
    draft=null; toast('Saved'); render(true);};
  const tr=$('#replayTour'); if(tr) tr.onclick=startTour;
  const so=$('#signOut2'); if(so) so.onclick=()=>sb.auth.signOut();
  const ci=$('#chatIn'); if(ci){
    const send=async()=>{const body=ci.value.trim(); if(!body)return; ci.value=''; $('#chatSend').classList.remove('ready');
      const {data,error}=await trackBusy(sb.from('messages').insert({user_id:me.id,pact_id:P.id,body}).select().single());
      if(error){toast(error.message);ci.value=body;$('#chatSend').classList.add('ready');return;}
      if(data&&!S.messages.some(m=>m.id===data.id)){S.messages.push(data);touch();}
      render(); const cb=$('#chatbox'); cb.scrollTop=cb.scrollHeight; $('#chatIn').focus();};
    $('#chatSend').onclick=send; ci.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)send()}; ci.oninput=()=>$('#chatSend').classList.toggle('ready',!!ci.value.trim());
    const cb=$('#chatbox');
    if(cb)cb.onscroll=()=>{
      const at=chatAtBottom();
      if(chatJumping&&!at)return;
      chatJumping=false;clearTimeout(chatJumpingT);chatPinned=at;
      if(at){chatNew=false;NEWM.clear();cb.querySelectorAll('.msgw.new').forEach(el=>el.classList.remove('new'));}
      updateJump();
    };
    const jb2=$('#chatJump'); if(jb2)jb2.onclick=jumpChatBottom;
  }
  const jb=$('#joinBtn'); if(jb){const go=async()=>{if(await joinCode($('#joinCode').value)){location.hash='#home';}};jb.onclick=go;$('#joinCode').onkeydown=e=>{if(e.key==='Enter')go()};}
  const np=$('#newPact'); if(np) np.onclick=openCreate;
  q('[data-open]',b=>b.onclick=()=>{selectPact(b.dataset.open);location.hash='#home';if(window.__v==='home')render(true);});
  q('[data-joinp]',b=>b.onclick=()=>joinPublic(b.dataset.joinp));
  q('[data-editpact]',b=>b.onclick=()=>openEdit(b.dataset.editpact));
  q('[data-editrulesp]',b=>b.onclick=()=>{
    const pid=b.dataset.editrulesp, it=rulesOf(S.pacts.find(x=>x.id===pid));
    pendingRulesOpen={pactId:pid,edit:it.length?it.map(r=>({t:r.t,d:r.d||''})):[{t:'',d:''}]};
    if(location.hash==='#rules')route(); else location.hash='#rules';
  });
  q('[data-togglevis]',b=>b.onclick=async()=>{
    const p=S.pacts.find(x=>x.id===b.dataset.togglevis); if(!p)return;
    const next=!p.is_public;
    if(!confirm(next?'Make this pact public? Anyone will be able to find and join it.':'Make this pact private? New people will stop seeing it.'))return;
    const {data,error}=await sb.from('pacts').update({is_public:next}).eq('id',p.id).select();
    if(error)return toast(error.message);
    if(!data?.length)return toast("You can't edit this pact");
    toast(next?'Pact is now public':'Pact is now private'); await refresh();
  });
  q('[data-extendp]',b=>b.onclick=async()=>{
    const p=S.pacts.find(x=>x.id===b.dataset.extendp); if(!p)return;
    const cur=new Date(p.ends_on+'T12:00:00'), base=cur<new Date()?new Date():cur;
    base.setDate(base.getDate()+7); const next=localISO(base);
    if(!confirm(`Extend ${p.name} by 7 days, to ${dshort(next+'T00:00:00')}?`))return;
    const {data,error}=await sb.from('pacts').update({ends_on:next}).eq('id',p.id).select();
    if(error)return toast(error.message);
    if(!data?.length)return toast("You can't edit this pact");
    toast('Extended by 7 days'); await refresh();
  });
  q('[data-exportp]',b=>b.onclick=()=>{const p=S.pacts.find(x=>x.id===b.dataset.exportp); if(p)exportPactCSV(p);});
  q('[data-sharep]',b=>b.onclick=()=>shareInvite(S.pacts.find(x=>x.id===b.dataset.sharep)));
  q('[data-copylink]',b=>b.onclick=()=>copyText(inviteLink(S.pacts.find(x=>x.id===b.dataset.copylink)),'Invite link copied'));
  q('[data-copycode]',b=>b.onclick=()=>copyText(S.pacts.find(x=>x.id===b.dataset.copycode).code,'Code copied'));
  q('[data-leave]',b=>b.onclick=()=>leavePact(b.dataset.leave));
  q('[data-delp]',b=>b.onclick=()=>deletePact(b.dataset.delp));
  q('[data-rmm]',b=>b.onclick=()=>removeMember(b.dataset.pid,b.dataset.rmm));
  q('[data-nudge]',b=>b.onclick=()=>nudgeMember(b.dataset.nudge,b.dataset.nudgepact,b));
  q('[data-own]',b=>b.onclick=()=>makeOwner(b.dataset.pid,b.dataset.own));
  q('[data-unban]',b=>b.onclick=async()=>{const {error}=await sb.from('pact_bans').delete().match({pact_id:b.dataset.pid,user_id:b.dataset.unban}); if(error)return toast(error.message); S.bans=S.bans.filter(x=>!(x.pact_id===b.dataset.pid&&x.user_id===b.dataset.unban)); touch(); toast(`${pname(b.dataset.unban)} can rejoin`); render();});
  q('[data-editrules]',b=>b.onclick=()=>{const p=(rulesPactId&&S.pacts.find(x=>x.id===rulesPactId))||P, it=rulesOf(p);rulesEdit=it.length?it.map(r=>({t:r.t,d:r.d||''})):[{t:'',d:''}];render(true);});
  q('[data-rdel]',b=>b.onclick=()=>{syncRules();rulesEdit.splice(+b.dataset.rdel,1);render(false,true);});
  const ra=$('#rAdd'); if(ra) ra.onclick=()=>{syncRules();rulesEdit.push({t:'',d:''});render(false,true);const el=document.getElementById('rt-'+(rulesEdit.length-1));if(el)el.focus();};
  document.querySelectorAll('.rfields textarea').forEach(t=>{const f=()=>{t.style.height='auto';t.style.height=(t.scrollHeight+2)+'px'};f();t.addEventListener('input',f);});
  const rc=$('#rCancel'); if(rc) rc.onclick=()=>{rulesEdit=null;render(true);};
  const rs=$('#rSave'); if(rs) rs.onclick=async()=>{
    syncRules(); const rows=rulesEdit.map(r=>({t:(r.t||'').trim(),d:(r.d||'').trim()})).filter(r=>r.t||r.d);
    if(rows.some(r=>!r.t)){toast('Every rule needs a title');return;}
    const pid=rulesPactId||P?.id; if(!pid)return;
    rs.disabled=true; const {data,error}=await sb.from('pacts').update({rules_items:rows.length?rows:null}).eq('id',pid).select(); rs.disabled=false;
    if(error)return toast(error.message); if(!data?.length)return toast("You can't edit these rules");
    rulesEdit=null; toast('Rules saved'); await load(); render(true);};
  q('[data-delmsg]',b=>b.onclick=async()=>{if(!confirm('Delete this message?'))return; const id=+b.dataset.delmsg; const {error}=await sb.from('messages').delete().eq('id',id); if(error)return toast(error.message); S.messages=S.messages.filter(m=>m.id!==id); touch(); render();});
}
addEventListener('keydown',e=>{
  if(!me||$('dialog[open]'))return;
  const t=e.target, typing=t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.isContentEditable);
  if(e.key==='Escape'&&document.activeElement===$('#chatIn')){e.preventDefault();$('#chatIn').blur();return;}
  if(typing||e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.key==='/'){e.preventDefault();if(window.__v==='chat')$('#chatIn')?.focus();else{focusChat=true;location.hash='#chat';}}
  else if(e.key==='End'&&window.__v==='chat'){e.preventDefault();jumpChatBottom();}
});

/* ---------- hooks for js/pwa.js (install shell, offline queue, push, badge) ---------- */
window.PACT_APP={
  sb, CFG, fmt, esc, initials, avatar, phrase, toast, render, touch, setCtx, applyRealtime, loadTable, route, saveFormDrafts,
  get me(){return me}, get P(){return P}, get S(){return S}, get feedQ(){return feedQ}, get view(){return window.__v}, get busy(){return inflight>0}
};
