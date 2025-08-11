/* ===================================================================
   Gaming DNS Studio — script.js
   Frontend logic: load providers, render grid, ping (DoH), chart, exports
   =================================================================== */

const state = {
  providers: [],
  filtered: [],
  selectedIndex: null,
  pingHistory: {}, // { idx: [ms, ms, ...] }
  compact: false
};

const el = id => document.getElementById(id);
const qs = s => document.querySelector(s);

async function init() {
  // load providers.json
  try {
    const res = await fetch('providers.json');
    state.providers = await res.json();
  } catch (e) {
    console.error('providers.json load failed', e);
    state.providers = [];
  }

  bindUI();
  renderProviders();
  loadFavoritesUI();
  initParticles();
}

function bindUI() {
  el('searchInput').addEventListener('input', renderProviders);
  el('regionFilter').addEventListener('change', renderProviders);
  el('sortBy').addEventListener('change', renderProviders);
  el('refreshAll').addEventListener('click', testAllSequential);
  el('openAdvanced').addEventListener('click', () => {
    const a = el('advancedPanel'); a.hidden = !a.hidden;
  });
  el('downloadAllProviders').addEventListener('click', () => {
    downloadFile('providers.json', JSON.stringify(state.providers, null, 2));
  });
  el('importProviders').addEventListener('click', ()=> el('fileInput').click());
  el('fileInput').addEventListener('change', handleProvidersFile);
  el('toggleCompact').addEventListener('click', () => {
    state.compact = !state.compact;
    document.body.classList.toggle('compact', state.compact);
  });
  el('themeToggle').addEventListener('click', toggleTheme);

  // right panel actions
  el('copyDns').addEventListener('click', copySelectedDns);
  el('genWindows').addEventListener('click', genWindowsConfig);
  el('genAndroid').addEventListener('click', genAndroidConfig);
  el('genOpenWrt').addEventListener('click', genOpenWrtConfig);
  el('addFav').addEventListener('click', addSelectedToFav);
  el('exportFav').addEventListener('click', exportFavCSV);
  el('clearFav').addEventListener('click', clearFavorites);
}

function handleProvidersFile(e){
  const f = e.target.files[0];
  if(!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const json = JSON.parse(reader.result);
      state.providers = json;
      renderProviders();
      alert('providers.json جدید بارگذاری شد.');
    } catch(err) {
      alert('فرمت JSON اشتباه است.');
    }
  };
  reader.readAsText(f);
}

function renderProviders() {
  const q = el('searchInput').value.trim().toLowerCase();
  const region = el('regionFilter').value;
  const sortBy = el('sortBy').value;

  let list = state.providers.map((p,i)=> ({...p, _idx:i}));

  if(q) list = list.filter(p => (p.name||'').toLowerCase().includes(q) || (p.description||'').toLowerCase().includes(q) || (p.ipv4||'').includes(q));

  if(region) list = list.filter(p => (p.region||'').toLowerCase() === region || (p.regionTags||[]).includes(region));

  // sorting
  if(sortBy === 'name') list.sort((a,b)=>a.name.localeCompare(b.name));
  if(sortBy === 'ping') list.sort((a,b)=>{
    const pa = avg(state.pingHistory[a._idx]||[]);
    const pb = avg(state.pingHistory[b._idx]||[]);
    return (pa||9999) - (pb||9999);
  });

  state.filtered = list;
  el('resultCount').textContent = `${list.length} DNS`;

  const grid = el('providersGrid');
  grid.innerHTML = '';
  list.forEach(p => grid.appendChild(providerCard(p)));
}

function providerCard(p){
  const card = document.createElement('div');
  card.className = 'provider-card';
  card.dataset.idx = p._idx;

  const title = document.createElement('div'); title.className = 'provider-title';
  title.innerHTML = `<div>
    <strong>${escapeHtml(p.name)}</strong>
    <div class="provider-meta muted">${escapeHtml(p.description||'')}</div>
  </div>
  <div class="center">
    <div class="provider-meta">${escapeHtml(p.ipv4||p.doh||'—')}</div>
  </div>`;
  card.appendChild(title);

  const metaRow = document.createElement('div');
  metaRow.className = 'provider-meta';
  metaRow.innerHTML = `<small class="muted">نوع: ${p.category||'عمومی'} · منطقه: ${p.region||'global'}</small>`;
  card.appendChild(metaRow);

  const actions = document.createElement('div'); actions.className = 'provider-actions';
  const testBtn = document.createElement('button'); testBtn.className = 'btn small'; testBtn.textContent = 'تست';
  testBtn.addEventListener('click', ()=> runPingForIndex(p._idx, true));
  const copyBtn = document.createElement('button'); copyBtn.className = 'btn small ghost'; copyBtn.textContent = 'کپی';
  copyBtn.addEventListener('click', ()=> { navigator.clipboard.writeText((p.ipv4 || p.doh || '')); alert('کپی شد'); });

  const selectBtn = document.createElement('button'); selectBtn.className = 'btn small'; selectBtn.textContent = 'انتخاب';
  selectBtn.addEventListener('click', ()=> selectProvider(p._idx));

  actions.appendChild(testBtn); actions.appendChild(copyBtn); actions.appendChild(selectBtn);
  card.appendChild(actions);

  // add subtle animation delay
  card.style.animation = `cardIn .35s ease ${Math.random()*0.15}s both`;
  return card;
}

function selectProvider(idx){
  state.selectedIndex = idx;
  const p = state.providers[idx];
  el('selectedTitle').textContent = p.name;
  const hist = state.pingHistory[idx] || [];
  renderPingChart(hist);
  el('pingValue').textContent = (hist.length ? `${Math.round(hist[hist.length-1])} ms` : '— ms');
  el('pingMeta').textContent = `آخرین تست: ${hist.length ? new Date().toLocaleString() : '—'}`;
}

// simple average helper
function avg(arr){ if(!arr || arr.length===0) return null; return arr.reduce((a,b)=>a+b,0)/arr.length; }

/* =========================
   Pinging (DoH) logic
   ========================= */

async function runPingForIndex(idx, showToast=false){
  const p = state.providers[idx];
  if(!p) return;
  // first try DoH endpoint if exists
  const doh = p.doh;
  const start = performance.now();

  try {
    if(doh) {
      // try typical JSON DoH query (some endpoints support CORS)
      const url = doh + (doh.includes('?')? '&' : '?') + 'name=example.com&type=A';
      const res = await fetch(url, {mode:'cors'});
      const time = performance.now() - start;
      recordPing(idx, time);
      if(showToast) alert(`${p.name} — ${Math.round(time)} ms (DoH)`);

      // auto-select if currently not selected
      if(state.selectedIndex === idx) selectProvider(idx);
      return;
    }

    // fallback: attempt HTTP probe to known IP (may not respond)
    if(p.ipv4) {
      const url = 'https://' + p.ipv4.split(',')[0] + '/'; // attempt
      const res = await fetch(url, {mode:'cors'});
      const time = performance.now() - start;
      recordPing(idx, time);
      if(showToast) alert(`${p.name} — ${Math.round(time)} ms (HTTP)`);
      if(state.selectedIndex === idx) selectProvider(idx);
      return;
    }

    if(showToast) alert('هیچ endpoint تستی در دسترس نیست.');
  } catch(err) {
    console.warn('ping failed', err);
    if(showToast) alert(`${p.name} — تست ناموفق (CORS یا عدم پاسخ). برای نتیجهٔ دقیق‌تر از backend استفاده کنید.`);
    recordPing(idx, null); // record failure
  }
}

// record to history
function recordPing(idx, ms){
  if(!state.pingHistory[idx]) state.pingHistory[idx] = [];
  if(ms !== null) state.pingHistory[idx].push(ms);
  else state.pingHistory[idx].push(NaN);
  // keep last 20
  if(state.pingHistory[idx].length > 20) state.pingHistory[idx].shift();
  // if selected, update UI
  if(state.selectedIndex === idx) {
    const hist = state.pingHistory[idx] || [];
    renderPingChart(hist);
    el('pingValue').textContent = (hist.length && !isNaN(hist[hist.length-1]) ? `${Math.round(hist[hist.length-1])} ms` : '— ms');
    el('pingMeta').textContent = `آخرین تست: ${new Date().toLocaleString()}`;
  }
}

// sequential test for all providers (staggered)
function testAllSequential(){
  state.filtered.forEach((p,i)=> {
    setTimeout(()=> runPingForIndex(p._idx, false), i*400);
  });
  alert('شروع تست ترتیب‌دار؛ نتایج در پنل راست به‌روزرسانی می‌شود.');
}

/* =========================
   Chart rendering (Chart.js)
   ========================= */

let pingChart = null;
function renderPingChart(data){
  const ctx = el('pingChart').getContext('2d');
  const labels = data.map((_,i)=> i+1);
  const dataset = data.map(x => isNaN(x)? null : Math.round(x));
  if(pingChart) { pingChart.data.labels = labels; pingChart.data.datasets[0].data = dataset; pingChart.update(); return; }
  pingChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Ping (ms)',
        data: dataset,
        tension: 0.3,
        fill: true,
        segment: { borderColor: ctx => ctx.p0.parsed.y < ctx.p1.parsed.y ? '#f97316' : '#34d399' },
        pointRadius: 3
      }]
    },
    options: {
      responsive: true,
      plugins: { legend: { display:false } },
      scales: {
        x: { display:false },
        y: { beginAtZero:true, suggestedMax: 200 }
      }
    }
  });
}

/* =========================
   Exports / Config generation
   ========================= */

function copySelectedDns(){
  const idx = state.selectedIndex;
  if(idx === null) { alert('ابتدا یک DNS انتخاب کنید.'); return; }
  const p = state.providers[idx];
  const text = `DNS: ${p.ipv4 || ''}\nDoH: ${p.doh || ''}`;
  navigator.clipboard.writeText(text).then(()=> alert('کپی شد'));
}

function genWindowsConfig(){
  const idx = state.selectedIndex;
  if(idx === null) { alert('ابتدا یک DNS انتخاب کنید.'); return; }
  const p = state.providers[idx];
  const content = [
    ':: تنظیم DNS در Windows (PowerShell)',
    `Set-DnsClientServerAddress -InterfaceAlias "Wi-Fi" -ServerAddresses ("${(p.ipv4||'').split(',').map(s=>s.trim()).join('","')}")`,
    '# یا به صورت دستی در Network adapter تنظیم کنید'
  ].join('\n');
  downloadFile(`${p.name.replace(/\s+/g,'_')}_windows.ps1`, content);
}

function genAndroidConfig(){
  const idx = state.selectedIndex;
  if(idx === null) { alert('ابتدا یک DNS انتخاب کنید.'); return; }
  const p = state.providers[idx];
  const content = `# Android (تنظیم دستی)\nDNS1=${(p.ipv4||'').split(',')[0]}\nDNS2=${(p.ipv4||'').split(',')[1]||''}\n# یا در تنظیمات Wi-Fi -> Advanced -> IP settings -> Static وارد کنید.`;
  downloadFile(`${p.name.replace(/\s+/g,'_')}_android.txt`, content);
}

function genOpenWrtConfig(){
  const idx = state.selectedIndex;
  if(idx === null) { alert('ابتدا یک DNS انتخاب کنید.'); return; }
  const p = state.providers[idx];
  const ips = (p.ipv4||'').split(',').map(s=>s.trim()).filter(Boolean);
  const lines = [
    '# OpenWRT / UCI config',
    'uci set network.wan.dns="' + ips.join(' ') + '"',
    'uci commit network',
    '/etc/init.d/network restart'
  ];
  downloadFile(`${p.name.replace(/\s+/g,'_')}_openwrt.sh`, lines.join('\n'));
}

/* =========================
   Favorites (localStorage)
   ========================= */

function loadFavoritesUI(){
  const fav = JSON.parse(localStorage.getItem('gds_fav')||'[]');
  const ul = el('favList'); ul.innerHTML = '';
  fav.forEach(i => {
    const p = state.providers[i];
    const li = document.createElement('li');
    li.textContent = p ? p.name : `#${i}`;
    const rm = document.createElement('button'); rm.className='btn small ghost'; rm.textContent='حذف';
    rm.addEventListener('click', ()=> {
      const arr = JSON.parse(localStorage.getItem('gds_fav')||'[]').filter(x=>x!==i);
      localStorage.setItem('gds_fav', JSON.stringify(arr));
      loadFavoritesUI();
    });
    li.appendChild(rm); ul.appendChild(li);
  });
}

function addSelectedToFav(){
  if(state.selectedIndex === null) { alert('ابتدا یک DNS انتخاب کنید.'); return; }
  const arr = JSON.parse(localStorage.getItem('gds_fav')||'[]');
  if(!arr.includes(state.selectedIndex)) arr.push(state.selectedIndex);
  localStorage.setItem('gds_fav', JSON.stringify(arr));
  loadFavoritesUI();
  alert('اضافه شد');
}

function exportFavCSV(){
  const fav = JSON.parse(localStorage.getItem('gds_fav')||'[]');
  const rows = [['name','ipv4','doh']].concat(fav.map(i => {
    const p = state.providers[i] || {};
    return [p.name||'', p.ipv4||'', p.doh||''];
  }));
  const csv = rows.map(r=> r.map(cell=> `"${(cell||'').replace(/"/g,'""')}"`).join(',')).join('\n');
  downloadFile('favorites.csv', csv);
}

function clearFavorites(){ localStorage.removeItem('gds_fav'); loadFavoritesUI(); }

/* =========================
   Util & small helpers
   ========================= */

function downloadFile(filename, contents){
  const a = document.createElement('a');
  const blob = new Blob([contents], {type:'text/plain;charset=utf-8'});
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function escapeHtml(s){ if(!s) return ''; return s.replace(/[&<>"']/g, function(m){return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])}); }

/* =========================
   Particles background (light weight)
   ========================= */

function initParticles(){
  const canvas = document.getElementById('particle-canvas');
  if(!canvas) return;
  const ctx = canvas.getContext('2d');
  let w=canvas.width=innerWidth, h=canvas.height=innerHeight;
  const particles = [];
  const count = Math.round((w*h)/80000);

  for(let i=0;i<count;i++){
    particles.push({
      x: Math.random()*w,
      y: Math.random()*h,
      r: Math.random()*1.8+0.6,
      vx: (Math.random()-0.5)*0.3,
      vy: (Math.random()-0.5)*0.3,
      hue: 220 + Math.random()*60
    });
  }

  function resize(){ w=canvas.width=innerWidth; h=canvas.height=innerHeight; }
  addEventListener('resize', resize);

  function draw(){
    ctx.clearRect(0,0,w,h);
    for(const p of particles){
      p.x += p.vx; p.y += p.vy;
      if(p.x<0) p.x=w; if(p.x>w) p.x=0;
      if(p.y<0) p.y=h; if(p.y>h) p.y=0;
      ctx.beginPath();
      const g = ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,p.r*10);
      g.addColorStop(0, `hsla(${p.hue}, 90%, 60%, 0.12)`);
      g.addColorStop(1, `hsla(${p.hue}, 80%, 50%, 0)`);
      ctx.fillStyle = g;
      ctx.arc(p.x,p.y,p.r,0,Math.PI*2);
      ctx.fill();
    }
    requestAnimationFrame(draw);
  }
  draw();
}

/* =========================
   Theme toggle
   ========================= */

function toggleTheme(){
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  if(isLight) {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme','light');
    // optional: adjust CSS variables for light
  }
}

/* =========================
   Init
   ========================= */

window.addEventListener('DOMContentLoaded', init);

/* small animation keyframes injection */
const style = document.createElement('style');
style.textContent = `
@keyframes cardIn { from { transform: translateY(12px); opacity:0 } to { transform:none; opacity:1 } }
`;
document.head.appendChild(style);
