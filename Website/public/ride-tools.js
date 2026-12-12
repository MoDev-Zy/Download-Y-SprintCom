/* Ride tools: SOS on map, auto alerts, quick status, regroup, roles, stops, fuel log, maintenance,
   stats + leaderboard, events/RSVP, photo album, VOX, offline map, battery saver.
   Runs after the main app script and uses its globals (map, riders, myLoc, enqueue, toast ...). */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('rt_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('rt_' + k, JSON.stringify(v)); } catch {} }
  };
  const h = (t, a, ...c) => {
    const e = document.createElement(t);
    if (a) for (const k in a) { if (k === 'class') e.className = a[k]; else if (k.startsWith('on')) e[k] = a[k]; else e.setAttribute(k, a[k]); }
    c.flat().forEach(x => { if (x != null && x !== false) e.append(x.nodeType ? x : document.createTextNode(x)); });
    return e;
  };
  const X = (k, v, keep, key) => { try { enqueue('x', null, { k, v, keep: keep ? 1 : 0, key }); } catch {} };
  const M = () => (typeof map !== 'undefined' && map) ? map : null;
  const inRoom = () => typeof running !== 'undefined' && running;
  const myName = () => (me && me.name) || 'Rider';
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };

  // ---------- settings ----------
  const CFG = Object.assign({ stopAlert: true, stopSec: 150, lagAlert: true, lagM: 2000, gapM: 1500, vox: false, voxLvl: 40, saver: false, voice: true }, LS.get('cfg', {}));
  const saveCfg = () => LS.set('cfg', CFG);

  // ---------- shared room state ----------
  const S = { rg: null, roles: {}, stops: [], evts: {}, rsvp: {}, stat: {} };
  const names = {};
  const nameOf = id => id === me.id ? myName() : (names[id] || (typeof riders !== 'undefined' && riders.get(id) && riders.get(id).name) || 'Rider');
  const locOf = id => id === me.id ? (typeof myLoc !== 'undefined' ? myLoc : null) : (typeof riders !== 'undefined' && riders.get(id) && riders.get(id).loc) || null;

  // ---------- css ----------
  const st = document.createElement('style');
  st.textContent = `
/* action bar: speed | Fuel | Tools | Alert in one rounded white bar */
#rtBar{position:absolute;left:10px;right:10px;bottom:calc(var(--sh,80px) + 6px);z-index:1100;display:flex;align-items:stretch;height:58px;overflow:hidden;background:var(--bg,#fff);color:var(--ink,#0b1b4d);border:1px solid #0b1b4d12;border-radius:22px;box-shadow:0 8px 24px #0004;--rtI:#0b2a8a}
.night #rtBar{--rtI:#9db4ff;border-color:#ffffff1f}
#map.nav #rtBar{right:auto}
#map.nav #rtBar>:not(#spd){display:none}
#rtBar>*{position:relative;flex:1 1 0;min-width:0}
#rtBar>*+*::after{content:"";position:absolute;left:0;top:50%;height:58%;width:1px;transform:translateY(-50%);background:#0b1b4d22;pointer-events:none}
.night #rtBar>*+*::after{background:#ffffff2e}
#map #rtBar #spd{position:static;flex:0 0 88px;width:auto;height:auto;margin:0;border:0!important;border-radius:0;background:transparent!important;box-shadow:none!important;isolation:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}
#map #rtBar #spd::before{display:none}
#rtBar #spd b{font:800 25px/1 var(--disp,var(--body));color:var(--ink,#0b1b4d)}
#rtBar #spd small{font:800 10px/1 var(--body);letter-spacing:.08em;text-transform:uppercase;color:var(--sub,#4f6aa8)}
#rtBar #spd.ov b{color:#f04438}
#rtBar .rtB,#rtBar .fuelB{height:auto;width:auto;margin:0;padding:0 4px;border:0;border-radius:0;background:transparent;box-shadow:none!important;color:inherit;font:800 15px var(--body);display:flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
#rtBar .rtB svg,#rtBar .fuelB svg{width:25px;height:25px;flex:none;display:block}
#rtBar .fuelB svg,#rtBar #rtTools svg{fill:#e8112d}
#rtBar #rtAlert svg{fill:var(--rtI)}
#rtBar .rtB:active,#rtBar .fuelB:active{background:#0a3fd014}
#rtBar .fuelB.on{background:#e8112d16;color:#e8112d}
#rtBar .fuelB.busy{opacity:.6}
@media (max-width:350px){#rtBar .rtB,#rtBar .fuelB{font-size:13px;gap:5px}#rtBar .rtB svg,#rtBar .fuelB svg{width:21px;height:21px}#map #rtBar #spd{flex-basis:70px}}
#rtQ{position:absolute;left:10px;bottom:calc(var(--sh,80px) + 76px);z-index:1200;width:min(280px,80vw);background:var(--bg,#fff);color:var(--ink,#0b1b4d);border-radius:16px;box-shadow:0 10px 28px #0005;padding:8px;display:none;grid-template-columns:1fr 1fr;gap:6px}
#rtQ.on{display:grid}
#rtQ button{border:0;border-radius:12px;padding:12px 8px;background:#9aa7d826;color:inherit;font:700 13px var(--body);cursor:pointer}
#rtQ button:active{background:#e8112d;color:#fff}
.rtk{transform:translate(-50%,-100%);white-space:nowrap;font:800 12px var(--body);padding:3px 9px;border-radius:14px;color:#fff;background:#1b3a8a;border:2px solid #fff;box-shadow:0 3px 10px #0006}
.rtk.sos{background:#e8112d;font-size:14px;animation:rtPulse 1s infinite;z-index:9}
.rtk.rg{background:#0b8f4a}.rtk.fl{background:#b45309}.rtk.role{transform:translate(-50%,-190%);background:#e8112d;font-size:11px}
.rtk.stp{background:#6d28d9}
.rtk.fl{transition:opacity .8s}.rtk.fl.out{opacity:0}
.rtk .rtx{pointer-events:auto;cursor:pointer;margin:-2px -6px -2px 8px;width:24px;height:24px;border:0;border-radius:50%;background:#fff;color:#c00a22;font:800 17px/24px var(--body);padding:0;vertical-align:middle;box-shadow:0 1px 4px #0005}
.rtk .rtx:active{transform:scale(.9)}
@keyframes rtPulse{0%,100%{box-shadow:0 0 0 0 #e8112dcc}50%{box-shadow:0 0 0 16px #e8112d00}}
#rtP{position:absolute;inset:0;z-index:1500;display:none;align-items:center;justify-content:center;padding:10px;box-sizing:border-box;background:#000a;backdrop-filter:blur(3px)}
#rtP.on{display:flex;animation:rtFade .2s ease both}
@keyframes rtFade{from{opacity:0}}
#rtP .bx{position:relative;width:min(400px,100%);max-height:min(86%,620px);background:var(--bg,#fff);color:var(--ink,#0b1b4d);border:2px solid #1b3a8a;border-radius:20px;box-shadow:0 18px 50px #000b;display:flex;flex-direction:column;overflow:hidden;animation:rtWin .25s cubic-bezier(.2,1.3,.4,1) both}
@keyframes rtWin{from{opacity:0;transform:scale(.92)}}
#rtP .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;background:linear-gradient(100deg,#e8112d,#0a3fd0);color:#fff;user-select:none}
#rtP .hd b{flex:1;font-size:16px}
#rtP .hd button{border:0;border-radius:50%;width:32px;height:32px;background:#ffffff30;color:#fff;font:800 16px var(--body);cursor:pointer;padding:0}
#rtP .tb{display:flex;gap:6px;padding:8px 10px;overflow-x:auto;flex:none}
#rtP .tb button{flex:none;border:0;border-radius:18px;padding:8px 12px;background:#9aa7d233;color:inherit;font:700 13px var(--body);cursor:pointer}
#rtP .tb button.on{background:#e8112d;color:#fff}
#rtP .bd{padding:4px 14px 16px;overflow:auto;font-size:14px;line-height:1.4}
#rtP h4{margin:14px 0 6px;font-size:14.5px}
#rtP p,#rtP small{color:var(--sub,#5d6b99);font-size:12.5px;line-height:1.45}
#rtP button.b{border:0;border-radius:10px;padding:9px 12px;background:#e8112d;color:#fff;font:700 13px var(--body);cursor:pointer;margin:3px 4px 3px 0}
#rtP button.b.g{background:#9aa7d233;color:inherit}
#rtP input,#rtP select{width:100%;box-sizing:border-box;padding:9px 10px;border-radius:10px;border:1.5px solid #9aa7d577;background:var(--bg,#fff);color:inherit;font:inherit;margin:3px 0}
#rtP input[type=range],#rtP input[type=checkbox]{padding:0;border:0}
#rtP .row{display:flex;gap:8px;align-items:center;padding:9px 10px;border-radius:12px;background:#9aa7d51f;margin:5px 0}
#rtP .row>div{flex:1;min-width:0}#rtP .row b{display:block;font-size:13.5px}
#rtP .row.od{background:#e8112d22}
#rtP .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
#rtP .grid img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;cursor:pointer}
#rtP label.rsw{position:relative;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 0;cursor:pointer;font-weight:700;font-size:13.5px;line-height:1.35}
#rtP label.rsw>span{flex:1;min-width:0;overflow-wrap:anywhere}
#rtP label.rsw input{position:absolute;right:0;top:50%;width:46px;height:26px;margin:-13px 0 0;padding:0;border:0;opacity:0;cursor:pointer;z-index:2}
#rtP label.rsw>i{flex:none;position:relative;width:46px;height:26px;border-radius:99px;background:#b5bddc;transition:background .2s}
#rtP label.rsw>i::after{content:"";position:absolute;left:3px;top:3px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 2px 4px #0004;transition:transform .2s}
#rtP label.rsw input:checked+i{background:#2fd27a}
#rtP label.rsw input:checked+i::after{transform:translateX(20px)}
#rtP label.rsw input:focus-visible+i{outline:2px solid #1b3a8a;outline-offset:2px}
#rtP .rng{margin:2px 0 8px;padding:8px 10px 6px;border-radius:12px;background:#9aa7d51f}
#rtP .rng small{display:block;margin:0 0 2px}
#rtP .rng input[type=range]{display:block;width:100%;height:24px;margin:0;accent-color:#e8112d}
#rtP .bd>p{margin:4px 0 8px}
html.rtSaver *{animation:none!important;transition:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;box-shadow:none!important}
`;
  document.head.append(st);

  // ---------- sounds ----------
  function beep(n, hz) {
    try {
      const A = window.AudioContext || window.webkitAudioContext, c = (typeof actx !== 'undefined' && actx && actx.state !== 'closed') ? actx : new A();
      if (c.state === 'suspended') c.resume().catch(() => {});
      for (let i = 0; i < n; i++) {
        const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + i * 0.35;
        o.frequency.value = hz || 880; o.type = 'square'; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.3);
      }
    } catch {}
    try { navigator.vibrate && navigator.vibrate(n > 1 ? [300, 120, 300, 120, 300] : 200); } catch {}
  }

  // Filipino-first spoken alerts. Uses the clearest Filipino voice installed
  // by the browser/operating system; falls back to the browser's default voice.
  function speak(t) {
    if (!CFG.voice) return;
    try {
      const sp = window.speechSynthesis;
      if (!sp || typeof SpeechSynthesisUtterance === 'undefined') return;
      const clean = String(t)
        .replace(/\bS O S\b/gi, 'es o es')
        .replace(/[📅🆘🐢↔⚠🏁]/g, ' ')
        .replace(/[^\p{L}\p{N}\s.,:!?'-]/gu, ' ')
        .replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const voices = sp.getVoices ? sp.getVoices() : [];
      const voice = voices.find(v => /^fil[-_]?ph$/i.test(v.lang))
        || voices.find(v => /^fil/i.test(v.lang))
        || voices.find(v => /^tl[-_]?ph$/i.test(v.lang))
        || voices.find(v => /^tl/i.test(v.lang));
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = voice ? voice.lang : 'fil-PH';
      if (voice) u.voice = voice;
      u.rate = 0.92;
      u.pitch = 1.0;
      u.volume = 1;
      sp.cancel();
      sp.speak(u);
    } catch {}
  }

  // ---------- map layers ----------
  const mk = (cls, txt) => L.divIcon({ html: '<div class="rtk ' + cls + '">' + esc(txt) + '</div>', className: '', iconSize: [0, 0] });
  const MK = { sos: {}, flags: [], rg: null, stops: [], roles: {}, evts: [] };
  const rmL = l => { const m = M(); if (l && m) try { m.removeLayer(l); } catch {} };

  function clearRg() { X('rg', null, true); S.rg = null; paintRegroup(); toast('Regroup point removed'); if (panelOn) draw(); }
  function paintRegroup() {
    rmL(MK.rg); MK.rg = null; const m = M(); if (!m || !S.rg) return;
    MK.rg = L.marker([S.rg.lat, S.rg.lng], { icon: mk('rg', '🏁 Regroup' + (S.rg.name ? ': ' + S.rg.name : '')), zIndexOffset: 850 }).addTo(m)
      .on('click', () => showPlace({ lat: S.rg.lat, lng: S.rg.lng, name: 'Regroup point' }));
    try {                                                    // visible X so a regroup point never gets stuck on the map
      const box = MK.rg.getElement() && MK.rg.getElement().firstChild;
      if (box) { const x = h('button', { class: 'rtx', type: 'button', 'aria-label': 'Remove regroup point' }, '×');
        x.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); clearRg(); });
        x.addEventListener('pointerdown', e => e.stopPropagation()); box.append(x); }
    } catch {}
  }
  function paintStops() {
    MK.stops.forEach(rmL); MK.stops = []; const m = M(); if (!m) return;
    S.stops.forEach((s, i) => MK.stops.push(L.marker([s.lat, s.lng], { icon: mk('stp', (i + 1) + '. ' + s.n), zIndexOffset: 600 }).addTo(m)
      .on('click', () => showPlace({ lat: s.lat, lng: s.lng, name: s.n }))));
  }
  const ALERT_MS = 60000;                                   // Alert flags stay on the map for 1 minute only
  function flag(text, lat, lng, ms, key) {
    const m = M(); if (!m || lat == null) return;
    if (key) MK.flags.filter(x => x._key === key).forEach(x => { clearTimeout(x._t1); clearTimeout(x._t2); rmL(x); });
    if (key) MK.flags = MK.flags.filter(x => x._key !== key);
    const f = L.marker([lat, lng], { icon: mk('fl', text), zIndexOffset: 900 }).addTo(m).on('click', () => showPlace({ lat, lng, name: text }));
    f._key = key;
    f._t1 = setTimeout(() => { try { const e = f.getElement(); e && e.firstChild && e.firstChild.classList.add('out'); } catch {} }, ALERT_MS - 800);
    f._t2 = setTimeout(() => { rmL(f); MK.flags = MK.flags.filter(x => x !== f); }, ALERT_MS);
    MK.flags.push(f);
  }
  function sosMark(id, nm, lat, lng) {
    rmL(MK.sos[id]); const m = M(); if (!m) return;
    MK.sos[id] = L.marker([lat, lng], { icon: mk('sos', '🆘 ' + nm), zIndexOffset: 2500 }).addTo(m).on('click', () => showPlace({ lat, lng, name: '🆘 ' + nm }));
    refreshList();
  }
  function paintRoles() {                                   // leader / sweeper badge above their rider marker
    const m = M(); if (!m) return;
    ['leader', 'sweeper'].forEach(role => {
      const id = Object.keys(S.roles).find(k => S.roles[k] === role), l = id && locOf(id);
      const cur = MK.roles[role];
      if (!l) { rmL(cur); MK.roles[role] = null; return; }
      const label = role === 'leader' ? '👑 Leader' : '🧹 Sweeper';
      if (cur && cur._rid === id) cur.setLatLng([l.lat, l.lng]);
      else { rmL(cur); const n = L.marker([l.lat, l.lng], { icon: mk('role', label), interactive: false, zIndexOffset: 1500 }).addTo(m); n._rid = id; MK.roles[role] = n; }
    });
  }
  setInterval(paintRoles, 2500);
  window.__rtInfo = id => ({ role: S.roles[id] || '', sos: !!MK.sos[id] });   // read by the rider list (badges)
  const refreshList = () => { try { renderRiders(); } catch {} };

  // ---------- incoming club events ----------
  function applyKept(k, key, v, by, name) {
    if (name && by) names[by] = name;
    if (k === 'ph') { onPhoto(key, v, by); return; }
    if (k === 'pi') { onInfo(key, v, by); return; }
    if (k === 'rg') { S.rg = v || null; paintRegroup(); }
    else if (k === 'role') { if (v && v.r) S.roles[key] = v.r; else delete S.roles[key]; }
    else if (k === 'stops') { S.stops = Array.isArray(v) ? v : []; paintStops(); }
    else if (k === 'evt') { if (v && seeIt(v)) S.evts[key] = v; else delete S.evts[key]; paintEvents(); }
    else if (k === 'rsvp') { if (v) S.rsvp[key] = v; else delete S.rsvp[key]; }
    else if (k === 'stat') { if (v) S.stat[key] = v; else delete S.stat[key]; }
    else if (k === 'av') { if (v && v.n && v.s) { AVO[v.n] = v.s; try { renderRiders(); } catch {} } }
    refreshList();
    if (panelOn) draw();
  }
  window.clubWelcome = function (cx) {
    S.rg = null; S.roles = {}; S.stops = []; S.evts = {}; S.rsvp = {}; S.stat = {};
    (cx || []).forEach(e => applyKept(e.k, e.key, e.v, e.by, e.name));
    paintRegroup(); paintStops(); paintEvents();
    shareAvatar(); sharePhoto(); shareInfo();
    try { dismissed.clear(); EM = {}; emSig = ''; arrSig = ''; loadMem(true); } catch {}
  };
  window.clubEv = function (d) {
    if (!d || !d.k) return;
    const nm = d.name || nameOf(d.by);
    if (d.k === 'evm') { loadMem(true); const v = d.v || {}; if (v.kind === 'photo') toast('📷 ' + bare(nm) + ' nag-add ng photo sa ' + (v.t || 'event')); else if (v.kind === 'att') toast('✅ ' + bare(nm) + ' naka-attend sa ' + (v.t || 'event')); return; }
    if (['rg', 'role', 'stops', 'evt', 'rsvp', 'stat', 'av', 'ph', 'pi'].includes(d.k)) {
      applyKept(d.k, d.key, d.v, d.by, d.name);
      if (d.k === 'rg' && d.v) { toast('🏁 ' + nm + ' set a regroup point'); beep(1, 660); speak(nm + ' ay nagtakda ng tagpuan'); }
      if (d.k === 'role' && d.v && d.v.r) toast(nm + ' is now ' + d.v.r);
      if (d.k === 'evt' && d.v && seeIt(d.v)) toast('📅 New event: ' + d.v.title + ' · ' + fmtWhen(d.v));
      return;
    }
    const v = d.v || {};
    if (d.k === 'sos') {
      sosMark(d.by, nm, v.lat, v.lng);   // the siren, voice and full-screen alert come from the server SOS event (sosEv in index.html)
      const m = M(); if (m && v.lat != null) m.setView([v.lat, v.lng], Math.max(m.getZoom(), 15));
      try { follow = false; } catch {}
      showPlace({ lat: v.lat, lng: v.lng, name: '🆘 ' + nm });
    } else if (d.k === 'sosx') { rmL(MK.sos[d.by]); delete MK.sos[d.by]; refreshList(); toast('✅ ' + nm + ' is safe'); }
    else if (d.k === 'stop') { beep(2, 700); toast('⚠ ' + nm + ' stopped for ' + Math.round((v.sec || 0) / 60 * 10) / 10 + ' min'); flag('⚠ ' + nm + ' stopped', v.lat, v.lng, ALERT_MS, d.by + ':stop'); speak('Babala. Huminto si ' + nm); }
    else if (d.k === 'lag') { beep(2, 600); toast('🐢 ' + nm + ' is ' + fmtD(v.m || 0) + ' behind the group'); speak('Nahuhuli na si ' + nm); }
    else if (d.k === 'gap') { toast('↔ Group is stretched: ' + fmtD(v.m || 0) + ' between leader and sweeper'); speak('Masyadong nagkakalayo ang grupo. Magbagal muna.'); }
    else if (d.k === 'st') { beep(2, 780); toast(nm + ': ' + v.t); speak('Babala mula kay ' + nm + '. ' + v.t); flag(nm + ': ' + v.t, v.lat, v.lng, ALERT_MS, d.by + ':st'); }
  };

  // ---------- 1. SOS visible on every rider's map ----------
  let mySos = false;
  function getPos() {
    return new Promise(res => {
      if (typeof myLoc !== 'undefined' && myLoc) return res({ lat: myLoc.lat, lng: myLoc.lng });
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 7000 });
    });
  }
  window.sendClubSOS = async function () {
    let ask = null;
    if (typeof sosAsk === 'function') ask = await sosAsk();
    else if (confirm('Send an SOS to everyone in this room and to the club administrators?')) ask = { type: 'Emergency', message: prompt('Describe your emergency (optional):', 'Need assistance') || '' };
    if (!ask) return;
    let msg = ask.message || '';
    try { const inf = window.__rtSosInfo && window.__rtSosInfo(); if (inf) msg = (msg ? msg + ' · ' : '') + inf; } catch {}
    const p = await getPos();
    const payload = { id: (me && me.id) || '', name: myName(), room: (typeof room !== 'undefined' && room) || '', type: ask.type || 'Emergency', message: msg };
    if (p) { payload.lat = p.lat; payload.lng = p.lng; }
    if (p && inRoom()) { X('sos', { lat: p.lat, lng: p.lng, msg }); mySos = true; sosMark(me.id, 'ME', p.lat, p.lng); }
    try { const r = await fetch('/club/sos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); toast(r.ok ? '🆘 SOS sent to the room and administrators' : 'SOS sent to the room'); }
    catch { toast('SOS sent to the room'); }
    if (!p) toast('Location unavailable: SOS sent without a map pin');
    if (panelOn) draw();
  };
  function cancelSos() { X('sosx', {}); rmL(MK.sos[me.id]); delete MK.sos[me.id]; mySos = false; toast('SOS cancelled'); if (panelOn) draw(); }

  // ---------- 3. quick status ----------
  const QS = ['🛞 Flat tire', '⛽ Need fuel', '🛑 Rest stop', '🚔 Pulis ahead', '🕳 Lubak / hazard', '🌧 Umuulan', '🔧 Need help', '👍 OK lang'];
  async function sendStatus(t) {
    if (!inRoom()) { toast('Join a room first'); return; }
    const p = await getPos(); X('st', { t, lat: p && p.lat, lng: p && p.lng });
    if (p) flag(myName() + ': ' + t, p.lat, p.lng, ALERT_MS, me.id + ':st'); beep(1, 900); speak('Naipadala na ang babala. ' + t); toast('Sent: ' + t); $('#rtQ').classList.remove('on');
  }

  // ---------- 2. auto alerts: stopped rider + falling behind ----------
  let lastMove = Date.now(), moved = false, stopSent = false, lagSent = 0, gapSent = 0, lagSince = 0;
  setInterval(() => {
    if (!inRoom() || typeof myLoc === 'undefined' || !myLoc) return;
    const sp = myLoc.spd == null ? 0 : myLoc.spd, now = Date.now();
    if (sp > 12) { lastMove = now; moved = true; stopSent = false; }
    if (CFG.stopAlert && moved && !stopSent && sp < 3 && now - lastMove > CFG.stopSec * 1000 && typeof peers !== 'undefined' && peers.size) {
      stopSent = true; X('stop', { lat: myLoc.lat, lng: myLoc.lng, sec: Math.round((now - lastMove) / 1000) });
    }
    if (CFG.lagAlert && typeof riders !== 'undefined') {
      const others = []; riders.forEach((r, id) => { if (id !== me.id && r.loc && now - (r.loc.ts || now) < 90000) others.push(r.loc); });
      if (others.length >= 2) {
        const mlat = others.map(o => o.lat).sort((a, b) => a - b)[others.length >> 1], mlng = others.map(o => o.lng).sort((a, b) => a - b)[others.length >> 1];
        const d = hav(myLoc, { lat: mlat, lng: mlng });
        if (d > CFG.lagM && sp > 5) { if (!lagSince) lagSince = now; if (now - lagSince > 30000 && now - lagSent > 180000) { lagSent = now; X('lag', { m: Math.round(d) }); toast('🐢 You are ' + fmtD(d) + ' behind the group'); beep(2, 600); } }
        else lagSince = 0;
      }
    }
    const L1 = Object.keys(S.roles).find(k => S.roles[k] === 'leader'), L2 = Object.keys(S.roles).find(k => S.roles[k] === 'sweeper');
    if (L1 && L2 && L1 !== L2 && me.id === L2 && now - gapSent > 180000) {
      const a = locOf(L1), b = locOf(L2);
      if (a && b) { const d = hav(a, b); if (d > CFG.gapM) { gapSent = now; X('gap', { m: Math.round(d) }); toast('↔ Group stretched: ' + fmtD(d)); beep(1, 520); } }
    }
  }, 5000);

  // ---------- 9. stats + odometer ----------
  const ST = Object.assign({ km: 0, rides: 0, top: 0, rideKm: 0, counted: false }, LS.get('stats', {}));
  let prevP = null, dirty = false;
  setInterval(() => {
    if (typeof myLoc === 'undefined' || !myLoc) return;
    const p = { lat: myLoc.lat, lng: myLoc.lng, ts: myLoc.ts || Date.now() };
    if (prevP && p.ts !== prevP.ts) {
      const d = hav(prevP, p), dt = Math.max(1, (p.ts - prevP.ts) / 1000);
      if (d > 3 && d < 600 && d / dt < 80) { ST.km += d / 1000; ST.rideKm += d / 1000; dirty = true; if (!ST.counted && ST.rideKm >= 1) { ST.counted = true; ST.rides++; } }
    }
    if (myLoc.spd != null && myLoc.spd > ST.top && myLoc.spd < 220) { ST.top = Math.round(myLoc.spd); dirty = true; }
    prevP = p;
  }, 3000);
  setInterval(() => { if (dirty) { LS.set('stats', ST); dirty = false; } }, 15000);
  setInterval(() => { if (inRoom()) X('stat', { n: myName(), km: Math.round(ST.km * 10) / 10, rides: ST.rides, top: ST.top }, true, me.id); }, 30000);
  const rideReset = () => { ST.rideKm = 0; ST.counted = false; };

  // ---------- 7+8. fuel log + maintenance ----------
  const FUEL = () => LS.get('fuel', []);
  const MAINT = () => LS.get('maint', [{ n: 'Oil change', i: 3000, l: 0 }, { n: 'Chain clean + lube', i: 500, l: 0 }, { n: 'Tire check / change', i: 8000, l: 0 }, { n: 'Brake pads', i: 10000, l: 0 }]);
  const ODO = () => { const o = LS.get('odo', { v: 0, k: 0 }); return Math.round(o.v + Math.max(0, ST.km - o.k)); };
  const setOdo = v => LS.set('odo', { v: num(v), k: ST.km });

  // ---------- 12. VOX ----------
  let voxT = null, voxSrc = null, voxAn = null, voxLocal = null, voxHold = 0, voxPrevMode = null;
  function voxStart() {
    if (typeof local === 'undefined' || !local || typeof actx === 'undefined' || !actx) { toast('Join a room first to use VOX'); CFG.vox = false; saveCfg(); return; }
    voxPrevMode = mode; mode = 'ptt'; applyMic();
    voxT = setInterval(() => {
      try {
        if (!local) return;
        if (voxLocal !== local) { voxLocal = local; try { voxSrc && voxSrc.disconnect(); } catch {} voxSrc = actx.createMediaStreamSource(local); voxAn = actx.createAnalyser(); voxAn.fftSize = 512; voxSrc.connect(voxAn); }
        const buf = new Uint8Array(voxAn.fftSize); voxAn.getByteTimeDomainData(buf);
        let mx = 0; for (let i = 0; i < buf.length; i++) mx = Math.max(mx, Math.abs(buf[i] - 128));
        const lvl = mx / 128 * 100, now = Date.now();
        if (lvl > (100 - CFG.voxLvl) * 0.35) voxHold = now + 900;
        const on = now < voxHold;
        if (on !== pttDown) { pttDown = on; applyMic(); }
      } catch {}
    }, 80);
  }
  function voxStop() {
    clearInterval(voxT); voxT = null; try { voxSrc && voxSrc.disconnect(); } catch {} voxSrc = null; voxLocal = null;
    pttDown = false; if (voxPrevMode) mode = voxPrevMode; voxPrevMode = null; try { applyMic(); } catch {}
  }

  // ---------- 14. battery saver ----------
  function applySaver() { document.documentElement.classList.toggle('rtSaver', !!CFG.saver); }
  const _pl = typeof pushLoc === 'function' ? pushLoc : null;
  if (_pl) pushLoc = function (l) { if (CFG.saver && l && typeof lastSend !== 'undefined' && Date.now() - lastSend < 8000) return; _pl(l); };
  applySaver();
  try {
    navigator.getBattery && navigator.getBattery().then(b => {
      let asked = false;
      const chk = () => { /* auto battery-saver prompt removed */ };
      b.addEventListener('levelchange', chk); chk();
    });
  } catch {}

  // ---------- 13. offline map ----------
  function tileXY(lat, lng, z) { const n = 2 ** z, x = Math.floor((lng + 180) / 360 * n), r = lat * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); return [x, y]; }
  async function saveArea() {
    const m = M(); if (!m) { toast('Open the map first'); return; }
    const src = SRC[tileSrc], b = m.getBounds(), z0 = Math.round(m.getZoom()), urls = [];
    for (let z = Math.max(10, z0 - 1); z <= Math.min(17, z0 + 2); z++) {
      const a = tileXY(b.getNorth(), b.getWest(), z), c = tileXY(b.getSouth(), b.getEast(), z);
      for (let x = a[0]; x <= c[0]; x++) for (let y = a[1]; y <= c[1]; y++) urls.push(src.u.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    }
    if (urls.length > 600) { toast('Area too big (' + urls.length + ' tiles). Zoom in and try again.'); return; }
    let done = 0; toast('Saving ' + urls.length + ' map tiles…');
    for (let i = 0; i < urls.length; i += 6) {
      await Promise.all(urls.slice(i, i + 6).map(u => fetch(u, { mode: 'cors' }).then(() => done++).catch(() => {})));
    }
    toast('Saved ' + done + ' tiles for offline use');
  }

  // ---------- UI: buttons ----------
  const anchor = $('#spd') ? $('#spd').parentNode : $('#map');
  const bT = h('button', { class: 'rtB', id: 'rtTools', type: 'button', 'aria-label': 'Ride tools' }, '🧰 Tools');
  const bA = h('button', { class: 'rtB', id: 'rtAlert', type: 'button', 'aria-label': 'Quick status' }, '⚑ Alert');
  const q = h('div', { id: 'rtQ' }, QS.map(t => h('button', { type: 'button', onclick: () => sendStatus(t) }, t)));
  const bar = h('div', { id: 'rtBar' }); anchor.append(q, bar);
  const fb = document.getElementById('fuelB');
  // flat icons + labels (replaces the emoji) so the three actions read as one tidy bar
  const IC = {
    fuel: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.77 7.23l.01-.01-3.72-3.72L15 4.56l2.11 2.11c-.94.36-1.61 1.26-1.61 2.33 0 1.38 1.12 2.5 2.5 2.5.36 0 .69-.08 1-.21v7.21c0 .55-.45 1-1 1s-1-.45-1-1V14c0-1.1-.9-2-2-2h-1V5c0-1.1-.9-2-2-2H6c-1.1 0-2 .9-2 2v16h10v-7.5h1.5v5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V9c0-.69-.28-1.32-.73-1.77zM12 10H6V5h6v5zm6 0c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z"/></svg>',
    tools: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M9 3.5A1.5 1.5 0 0 1 10.5 2h3A1.5 1.5 0 0 1 15 3.5V6h4a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5v-9A2.5 2.5 0 0 1 5 6h4V3.5zM10.5 4v2h3V4h-3z"/><path d="M6.5 12h11M6.5 15.5h11" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>',
    bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>'
  };
  bT.innerHTML = IC.tools + '<span>Tools</span>';
  bA.innerHTML = IC.bell + '<span>Alert</span>';
  if (fb) { fb.innerHTML = IC.fuel + '<span>Fuel</span>'; bar.append(fb); }
  bar.append(bT, bA);
  const spdEl0 = $('#spd'); if (spdEl0) bar.prepend(spdEl0);   // speed readout becomes the first segment of the bar
  // keep the speed bubble + buttons right above the rider chips (no empty gap, whatever the chips' height)
  (() => {
    const sh = $('#sheet'), mp = $('#map'); if (!sh || !mp) return;
    const sync = () => { const hgt = sh.offsetHeight; if (hgt > 0) mp.style.setProperty('--sh', hgt + 'px'); };
    if (window.ResizeObserver) new ResizeObserver(sync).observe(sh); else { sync(); addEventListener('resize', sync); }
  })();
  bA.onclick = () => q.classList.toggle('on');
  $('#map') && $('#map').addEventListener('pointerdown', e => { if (!e.target.closest('#rtQ,#rtAlert')) q.classList.remove('on'); }, true);

  // ---------- panel ----------
  let panelOn = false, tab = 'group';
  const P = h('div', { id: 'rtP' });
  (document.getElementById('map') || document.body).append(P);
  P.addEventListener('click', e => { if (e.target === P) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && panelOn) close(); });
  bT.onclick = () => { panelOn = true; P.classList.add('on'); draw(); };
  const close = () => { panelOn = false; P.classList.remove('on'); };
  const TABS = [['group', '👥 Group'], ['events', '📅 Events'], ['stats', '🏆 Stats'], ['garage', '⛽ Garage'], ['album', '📷 Album'], ['set', '⚙ Settings']];

  function eta(id) {
    const l = locOf(id); if (!l || !S.rg) return '';
    const d = hav(l, S.rg), sp = Math.max(25, l.spd || 0), min = Math.round(d / (sp * 1000 / 60));
    return fmtD(d) + ' · ~' + (min < 1 ? '<1' : min) + ' min';
  }
  function memberIds() { const ids = [me.id]; if (typeof riders !== 'undefined') riders.forEach((r, id) => { if (id !== me.id) ids.push(id); }); return ids; }

  function draw() {
    P.replaceChildren();
    const body = h('div', { class: 'bd' });
    const hd = h('div', { class: 'hd' }, h('b', null, '🧰 Ride tools'),
      h('button', { type: 'button', 'aria-label': 'Close', onclick: close }, '✕'));
    const bx = h('div', { class: 'bx', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Ride tools' },
      hd,
      h('div', { class: 'tb' }, TABS.map(t => h('button', { type: 'button', class: t[0] === tab ? 'on' : '', onclick: () => { tab = t[0]; draw(); } }, t[1]))),
      body);
    P.append(bx);
    ({ group: gGroup, events: gEvents, stats: gStats, garage: gGarage, album: gAlbum, set: gSet })[tab](body);
  }

  function gGroup(b) {
    if (mySos) b.append(h('button', { class: 'b', type: 'button', onclick: cancelSos }, '✅ I am safe: cancel my SOS'));
    b.append(h('h4', null, '🏁 Regroup point'));
    if (S.rg) {
      b.append(h('p', null, 'Set by ' + nameOf(S.rg.by) + (S.rg.name ? ' · ' + S.rg.name : '')));
      memberIds().forEach(id => { const e = eta(id); if (e) b.append(h('div', { class: 'row' }, h('div', null, h('b', null, nameOf(id)), h('small', null, e)))); });
      b.append(h('button', { class: 'b g', type: 'button', onclick: () => startRoute({ lat: S.rg.lat, lng: S.rg.lng }, 'Regroup') }, 'Route there'),
        h('button', { class: 'b g', type: 'button', onclick: clearRg }, 'Clear'));
    } else b.append(h('p', null, 'No regroup point yet. Everyone sees it on the map with their own ETA.'));
    const nm = h('input', { placeholder: 'Name (e.g. Shell Tanay)', maxlength: 40 });
    b.append(nm,
      h('button', { class: 'b', type: 'button', onclick: async () => { const p = await getPos(); if (!p) return toast('Location unavailable'); setRg(p, nm.value); } }, 'Regroup here (my location)'),
      h('button', { class: 'b g', type: 'button', onclick: () => { if (typeof pcP !== 'undefined' && pcP) setRg(pcP, nm.value || pcP.name); else toast('Tap a place on the map first'); } }, 'Use selected pin'));

    b.append(h('h4', null, '👑 Roles'));
    memberIds().forEach(id => { const r = S.roles[id]; b.append(h('div', { class: 'row' }, h('div', null, h('b', null, nameOf(id) + (id === me.id ? ' (you)' : '')), h('small', null, r === 'leader' ? '👑 Leader' : r === 'sweeper' ? '🧹 Sweeper' : 'Rider')))); });
    ['leader', 'sweeper'].forEach(r => b.append(h('button', { class: 'b g', type: 'button', onclick: () => setRole(r) }, "I'm the " + r)));
    b.append(h('button', { class: 'b g', type: 'button', onclick: () => setRole(null) }, 'Clear my role'),
      h('p', null, 'The sweeper rides last. If the gap to the leader grows past ' + fmtD(CFG.gapM) + ', everyone gets an alert.'));

    b.append(h('h4', null, '🗺 Ride stops'));
    if (!S.stops.length) b.append(h('p', null, 'Plan the ride: add stops from your location or a pin you selected on the map.'));
    S.stops.forEach((s, i) => b.append(h('div', { class: 'row' }, h('div', null, h('b', null, (i + 1) + '. ' + s.n), h('small', null, s.ty || 'stop')),
      h('button', { class: 'b g', type: 'button', onclick: () => { close(); startRoute({ lat: s.lat, lng: s.lng }, s.n); } }, 'Route'),
      h('button', { class: 'b g', type: 'button', onclick: () => { S.stops.splice(i, 1); X('stops', S.stops, true); paintStops(); draw(); } }, '✕'))));
    const sn = h('input', { placeholder: 'Stop name', maxlength: 40 });
    const sty = h('select', null, ['Gas', 'Food', 'View', 'Rest', 'Meetup'].map(t => h('option', null, t)));
    b.append(sn, sty,
      h('button', { class: 'b', type: 'button', onclick: async () => addStop(await getPos(), sn.value, sty.value) }, 'Add my location'),
      h('button', { class: 'b g', type: 'button', onclick: () => { if (typeof pcP !== 'undefined' && pcP) addStop(pcP, sn.value || pcP.name, sty.value); else toast('Tap a place on the map first'); } }, 'Add selected pin'));
  }
  function setRg(p, name) { S.rg = { lat: p.lat, lng: p.lng, name: (name || '').slice(0, 40), by: me.id }; X('rg', S.rg, true); paintRegroup(); toast('Regroup point set'); draw(); }
  function setRole(r) { if (r) S.roles[me.id] = r; else delete S.roles[me.id]; X('role', r ? { r } : null, true, me.id); paintRoles(); draw(); }
  function addStop(p, name, ty) {
    if (!p) return toast('Location unavailable'); if (S.stops.length >= 20) return toast('Max 20 stops');
    S.stops.push({ id: Date.now().toString(36), n: (name || ty || 'Stop').slice(0, 40), lat: p.lat, lng: p.lng, ty }); X('stops', S.stops, true); paintStops(); draw();
  }

  // ---------- ride events (name, place, date, start/end time, who can see it, note) ----------
  const PRIV = LS.get('privEvts', {});                       // "Only me" events live on this phone only
  const allEvts = () => Object.assign({}, S.evts, PRIV);
  const seeIt = e => !e || e.vis !== 'riders' || e.by === me.id || (Array.isArray(e.to) && e.to.includes(me.id));
  const evEnd = e => { const t = new Date(e.date); if (isNaN(t)) return 0; if (e.end) { const [H, Mi] = e.end.split(':'); t.setHours(+H, +Mi, 0, 0); } else t.setHours(t.getHours() + 3); return t.getTime(); };
  const fmtDay = e => { const t = new Date(e.date); return isNaN(t) ? '' : t.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); };
  const fmtT = hm => { if (!hm) return ''; const [H, Mi] = hm.split(':'); const t = new Date(); t.setHours(+H, +Mi, 0, 0); return t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  const fmtWhen = e => { const st = (e.date || '').split('T')[1] || ''; return fmtDay(e) + (st ? ' · ' + fmtT(st) + (e.end ? ' – ' + fmtT(e.end) : '') : ''); };
  const VIS = { all: '🌍 Everyone', riders: '👥 Selected riders', me: '🔒 Only me' };
  function delEvt(e) {
    if (PRIV[e.id]) { delete PRIV[e.id]; LS.set('privEvts', PRIV); } else { delete S.evts[e.id]; X('evt', null, true, e.id); }
    paintEvents(); if (panelOn) draw(); toast('Event removed');
  }
  function paintEvents() {
    MK.evts.forEach(rmL); MK.evts = []; const m = M(); if (!m) return; const now = Date.now();
    Object.values(allEvts()).forEach(e => {
      if (e.lat == null || !seeIt(e) || evEnd(e) < now) return;           // ended events leave the map by themselves
      const mkr = L.marker([e.lat, e.lng], { icon: mk('evm', '📅 ' + e.title), zIndexOffset: 700 }).addTo(m).on('click', () => showPlace({ lat: e.lat, lng: e.lng, name: e.title }));
      try { if (e.by === me.id || PRIV[e.id]) { const box = mkr.getElement().firstChild, x = h('button', { class: 'rtx', type: 'button', 'aria-label': 'Remove event' }, '×');
        x.addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); delEvt(e); }); x.addEventListener('pointerdown', ev => ev.stopPropagation()); box.append(x); } } catch {}
      MK.evts.push(mkr);
    });
  }
  setInterval(paintEvents, 60000);

  function gEvents(b) {
    b.append(h('button', { class: 'b', type: 'button', onclick: () => { close(); openEventForm({}); } }, '＋ New event'));
    b.append(h('h4', null, 'Upcoming'));
    const now = Date.now(), list = Object.values(allEvts()).filter(e => seeIt(e) && evEnd(e) >= now - 36e5).sort((a, c) => a.date.localeCompare(c.date));
    if (!list.length) b.append(h('p', null, 'No events yet. Long-press a place on the map and tap “New event”.'));
    list.forEach(e => {
      const priv = !!PRIV[e.id], going = Object.values(S.rsvp).filter(r => r.e === e.id && r.go), mine = S.rsvp[e.id + '_' + me.id];
      b.append(h('div', { class: 'row evc' }, h('div', null,
        h('b', null, e.title), h('small', null, '🗓 ' + fmtWhen(e)),
        e.place ? h('small', null, '📍 ' + e.place) : null,
        e.note ? h('small', { class: 'evn' }, '📝 ' + e.note) : null,
        h('small', null, (VIS[priv ? 'me' : (e.vis || 'all')]) + (priv ? '' : ' · by ' + (e.byN || 'Rider')) + (e.vis === 'riders' && e.to ? ' (' + e.to.length + ')' : '')),
        priv ? null : h('small', null, '✅ ' + going.length + ' going' + (going.length ? ': ' + going.map(r => r.n).join(', ') : '')),
        priv ? null : evAttInfo(e),
        h('div', null,
          priv ? null : evActs(e),
          priv ? null : h('button', { class: 'b' + (mine && mine.go ? '' : ' g'), type: 'button', onclick: () => rsvp(e, 1) }, "I'm going"),
          priv ? null : h('button', { class: 'b' + (mine && !mine.go ? '' : ' g'), type: 'button', onclick: () => rsvp(e, 0) }, "Can't"),
          e.lat != null ? h('button', { class: 'b g', type: 'button', onclick: () => { close(); startRoute({ lat: e.lat, lng: e.lng }, e.title); } }, 'Route') : null,
          (e.by === me.id || priv) ? h('button', { class: 'b g', type: 'button', onclick: () => delEvt(e) }, 'Delete') : null), priv ? null : evStrip(e))));
    });
    memSection(b, list);
  }

  // ---- the "New event" form (opens from the map place card or the Events tab) ----
  const evStyle = document.createElement('style');
  evStyle.textContent = `
#evF{position:fixed;inset:0;z-index:1250;display:none;align-items:flex-end;justify-content:center;background:#000a;backdrop-filter:blur(3px)}
#evF.on{display:flex}
#evF .sh{width:min(520px,100%);max-height:92vh;overflow:auto;background:var(--bg,#fff);color:var(--ink,#0b1b4d);border-radius:24px 24px 0 0;padding:0 16px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -10px 40px #0006;animation:evUp .28s cubic-bezier(.2,.9,.3,1)}
@keyframes evUp{from{transform:translateY(40px);opacity:0}}
#evF .hd{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:10px;margin:0 -16px 10px;padding:14px 16px;background:linear-gradient(100deg,#e8112d,#0a3fd0);color:#fff;border-radius:24px 24px 0 0}
#evF .hd b{flex:1;font:800 17px var(--body)}
#evF .hd button{border:0;width:32px;height:32px;border-radius:50%;background:#fff3;color:#fff;font-size:18px;cursor:pointer}
#evF label{display:block;margin:10px 0 0;font:700 11px var(--body);letter-spacing:.06em;text-transform:uppercase;color:var(--sub,#4f6aa8)}
#evF input,#evF textarea{display:block;width:100%;box-sizing:border-box;margin-top:5px;padding:11px 12px;border:1.5px solid #0a3fd033;border-radius:12px;background:transparent;color:inherit;font:600 15px var(--body);outline:0}
#evF input:focus,#evF textarea:focus{border-color:#1a6bff;box-shadow:0 0 0 3px #1a6bff22}
#evF textarea{resize:none;min-height:64px}
#evF .r2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#evF .seg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:6px}
#evF .seg button{border:1.5px solid #0a3fd033;background:transparent;color:inherit;border-radius:12px;padding:9px 4px;font:700 12.5px var(--body);cursor:pointer;line-height:1.25}
#evF .seg button.on{background:#1a6bff;border-color:#1a6bff;color:#fff}
#evF .pk{display:none;margin-top:8px;border:1.5px dashed #0a3fd044;border-radius:12px;padding:6px 10px;max-height:150px;overflow:auto}
#evF .pk.on{display:block}
#evF .pk label{display:flex;align-items:center;gap:10px;margin:0;padding:8px 0;font:600 14px var(--body);letter-spacing:0;text-transform:none;color:inherit}
#evF .pk input{width:20px;height:20px;margin:0;padding:0}
#evF .hint{margin:6px 2px 0;font:500 12px var(--body);color:var(--sub,#4f6aa8)}
#evF .go{width:100%;margin-top:16px;padding:14px;border:0;border-radius:14px;background:#1a6bff;color:#fff;font:800 16px var(--body);cursor:pointer}
#evF .go:active{transform:scale(.98)}
.rtk.evm{background:#7c3aed}
.row.evc small{display:block;margin-top:2px}.row.evc .evn{white-space:pre-wrap}`;
  document.head.appendChild(evStyle);
  const evF = h('div', { id: 'evF' }); (document.getElementById('map') || document.body).appendChild(evF);
  evF.addEventListener('pointerdown', e => { if (e.target === evF) closeEv(); });
  const closeEv = () => evF.classList.remove('on');
  const pad = n => String(n).padStart(2, '0'), ymd = t => t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()), hm = t => pad(t.getHours()) + ':' + pad(t.getMinutes());
  function openEventForm(pl) {
    pl = pl || {}; evF.replaceChildren();
    const t0 = new Date(); t0.setMinutes(0, 0, 0); t0.setHours(t0.getHours() + 1); const t1 = new Date(t0.getTime() + 2 * 36e5);
    let vis = 'all'; const chosen = new Set();
    const nm = h('input', { placeholder: 'e.g. Sunday ride to Tanay', maxlength: 60, autocomplete: 'off' });
    const loc = h('input', { placeholder: 'Meeting place / destination', maxlength: 80, value: pl.addr || pl.name || '' });
    const dt = h('input', { type: 'date', value: ymd(t0), min: ymd(new Date()) });
    const ts = h('input', { type: 'time', value: hm(t0) }), te = h('input', { type: 'time', value: hm(t1) });
    const note = h('textarea', { placeholder: 'Route, what to bring, reminders…', maxlength: 300, rows: 3 });
    if (pl.name && !pl.addr) loc.value = pl.name; else if (pl.addr) loc.value = pl.addr.split(', ').slice(0, 3).join(', ');
    const pk = h('div', { class: 'pk' }), hint = h('p', { class: 'hint' });
    const hints = { all: 'Everyone in this room can see it.', riders: 'Only the riders you tick below (and you) can see it.', me: 'Saved on this phone only. Nobody else sees it.' };
    const segB = {};
    const setVis = v => { vis = v; Object.keys(segB).forEach(k => segB[k].classList.toggle('on', k === v)); pk.classList.toggle('on', v === 'riders'); hint.textContent = hints[v]; };
    Object.keys(VIS).forEach(k => { segB[k] = h('button', { type: 'button', onclick: () => setVis(k) }, VIS[k]); });
    const others = typeof peers !== 'undefined' ? [...peers.values()].filter(p => p.id !== me.id) : [];
    if (!others.length) pk.append(h('p', { class: 'hint' }, 'No other riders in the room right now.'));
    others.forEach(p => { const cb = h('input', { type: 'checkbox' }); cb.onchange = () => { cb.checked ? chosen.add(p.id) : chosen.delete(p.id); }; pk.append(h('label', null, cb, p.name || 'Rider')); });
    const save = h('button', { class: 'go', type: 'button', onclick: () => {
      const title = nm.value.trim();
      if (!title) { nm.focus(); return toast('Enter the event name'); }
      if (!dt.value || !ts.value) return toast('Pick a date and start time');
      if (te.value && te.value <= ts.value) return toast('End time must be after the start time');
      if (vis === 'riders' && !chosen.size) return toast('Choose at least one rider');
      if (vis !== 'me' && !inRoom()) return toast('Join a room first');
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const e = { id, title, place: loc.value.trim().slice(0, 80), date: dt.value + 'T' + ts.value, end: te.value || '', note: note.value.trim().slice(0, 300), vis, by: me.id, byN: myName() };
      if (pl.lat != null) { e.lat = pl.lat; e.lng = pl.lng; }
      if (vis === 'riders') e.to = [...chosen];
      if (vis === 'me') { PRIV[id] = e; LS.set('privEvts', PRIV); }
      else { S.evts[id] = e; X('evt', e, true, id); }
      closeEv(); paintEvents(); if (panelOn) draw();
      toast('📅 Event saved · ' + VIS[vis].replace(/^\S+ /, ''));
    } }, 'Save event');
    evF.append(h('div', { class: 'sh', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New event' },
      h('div', { class: 'hd' }, h('b', null, '📅 New event'), h('button', { type: 'button', 'aria-label': 'Close', onclick: closeEv }, '✕')),
      h('label', null, 'Event name', nm), h('label', null, 'Location', loc),
      h('label', null, 'Date', dt),
      h('div', { class: 'r2' }, h('label', null, 'Start time', ts), h('label', null, 'End time', te)),
      h('label', null, 'Who can see it'), h('div', { class: 'seg' }, Object.values(segB)), pk, hint,
      h('label', null, 'Note', note), save));
    setVis('all'); evF.classList.add('on'); setTimeout(() => nm.focus(), 120);
  }
  window.openEventForm = openEventForm;

  // ---------- event attendance + photo memories (v1.8.55) ----------
  // When a rider arrives at a shared event (near its pin, during its time window) a small card appears: ✅ Attendance, then 📷 Camera / 🖼 Upload.
  // Attendance + photos are kept on the server (event-memories.json) so they stay as history in the Events tab ("Memories").
  let EM = {}, emSig = '', emAt = 0;                               // event id -> { att:[{n,t}], photos:[{id,n,t}], title, date… } from the server
  const ARRIVE_M = 300;                                            // metres from the event pin that count as "arrived"
  const meN = () => String((me && me.name) || '').slice(0, 24);   // the server keeps names at 24 characters
  const myAtt = e => { const v = EM[e.id]; return !!(v && v.att.some(a => a.n === meN())); };
  const evStart = e => { const t = new Date(e.date); return isNaN(t) ? 0 : t.getTime(); };
  const inWindow = e => { const n = Date.now(); return n >= evStart(e) - 36e5 && n <= evEnd(e) + 36e5; };
  const imgUrl = (evId, pid) => '/evt/img?room=' + encodeURIComponent(room) + '&id=' + encodeURIComponent(me.id) + '&e=' + encodeURIComponent(evId) + '&p=' + pid;
  const postJ = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {} return { ok: r.ok, j }; };
  const emRefresh = () => { paintArrive(); if (panelOn && tab === 'events') draw(); };
  async function loadMem(force) {
    if (!inRoom() || !room) return; const n = Date.now(); if (!force && n - emAt < 4000) return; emAt = n;
    try {
      const r = await fetch('/evt/mem?room=' + encodeURIComponent(room) + '&id=' + encodeURIComponent(me.id), { cache: 'no-store' }); if (!r.ok) return;
      const j = await r.json(), o = {}; (j.events || []).forEach(e => { o[e.id] = e; });
      const sig = JSON.stringify((j.events || []).map(e => [e.id, e.att.length, e.photos.map(x => x.id).join('')])); EM = o;
      if (sig !== emSig) { emSig = sig; emRefresh(); }
    } catch {}
  }
  async function attend(e) {
    if (!inRoom()) return toast('Join a room first');
    const loc = (typeof myLoc !== 'undefined' && myLoc && myLoc.lat != null) ? myLoc : null;
    if (e.lat != null && loc) { const d = hav({ lat: loc.lat, lng: loc.lng }, { lat: e.lat, lng: e.lng }); if (d > ARRIVE_M + Math.min(+loc.acc || 0, 150)) return toast('Malayo ka pa sa event (' + fmtD(d) + '). Pumunta ka muna sa lugar.'); }
    try {
      const { ok, j } = await postJ('/evt/attend', { room, from: me.id, lat: loc ? loc.lat : null, lng: loc ? loc.lng : null, ev: { id: e.id, title: e.title, place: e.place, date: e.date, end: e.end, lat: e.lat, lng: e.lng, byN: e.byN } });
      if (!ok) return toast(j.err === 'full' ? 'Puno na ang attendance ng event na ito' : 'Hindi na-save ang attendance. Subukan ulit.');
      if (j.event) EM[e.id] = j.event; emSig = '';
      toast(j.fresh ? '✅ Naka-attend ka na sa ' + e.title : '✅ Naka-attend ka na');
      emRefresh();
    } catch { toast('Walang signal. Subukan ulit.'); }
  }
  // photo → resized JPEG (max 1600 px, ≤ ~1.3 MB) so uploads stay light on mobile data
  function toJpeg(src, w, h0) {
    return new Promise((res, rej) => {
      const k = Math.min(1, 1600 / Math.max(w, h0)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h0 * k));
      try { c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); } catch (er) { return rej(er); }
      let q = 0.82; const go = () => c.toBlob(b => { if (!b) return rej(new Error('encode')); if (b.size > 1.3e6 && q > 0.4) { q -= 0.15; return go(); } res(b); }, 'image/jpeg', q); go();
    });
  }
  const fileToJpeg = f => new Promise((res, rej) => { const u = URL.createObjectURL(f), im = new Image(); im.onload = () => { URL.revokeObjectURL(u); toJpeg(im, im.naturalWidth, im.naturalHeight).then(res, rej); }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('img')); }; im.src = u; });
  const blobB64 = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || ''); f.onerror = rej; f.readAsDataURL(b); });
  async function sendPhoto(e, blob) {
    try {
      const { ok, j } = await postJ('/evt/photo', { room, from: me.id, evId: e.id, data: await blobB64(blob) });
      if (!ok) { toast(j.err === 'notin' ? 'Mag-attendance muna bago mag-photo' : j.err === 'slow' ? 'Dahan-dahan, ang dami ng upload. Subukan ulit mamaya.' : j.err === 'full' ? 'Puno na ang photos ng event' : j.err === 'toobig' ? 'Masyadong malaki ang photo' : 'Hindi na-upload ang photo'); return false; }
      if (j.event) EM[e.id] = j.event; emSig = ''; return true;
    } catch { toast('Walang signal. Hindi na-upload ang photo.'); return false; }
  }
  async function addFiles(e, files) {
    let done = 0, i = 0;
    for (const f of files) { toast('📤 Ina-upload… ' + (++i) + '/' + files.length); try { if (await sendPhoto(e, await fileToJpeg(f))) done++; } catch { toast('Hindi mabasa ang photo'); } }
    if (done) toast('📷 ' + done + ' photo ang na-save sa memories'); emRefresh();
  }
  async function delPhoto(evId, pid) {
    try { const { ok, j } = await postJ('/evt/photo/del', { room, from: me.id, evId, pid }); if (!ok) return toast('Hindi natanggal ang photo'); if (j.event) EM[evId] = j.event; emSig = ''; toast('Photo removed'); emRefresh(); } catch { toast('Walang signal. Subukan ulit.'); }
  }
  // gallery upload + plain camera fallback (used when the live camera is not available)
  const mkIn = cap => { const i = h('input', { type: 'file', accept: 'image/*', hidden: '' }); if (!cap) i.multiple = true; else i.setAttribute('capture', 'environment'); document.body.appendChild(i); return i; };
  const galIn = mkIn(false), capIn = mkIn(true); let inFor = null;
  [galIn, capIn].forEach(i => { i.onchange = () => { const e = inFor, fs = [...i.files].slice(0, 10); i.value = ''; if (e && fs.length) addFiles(e, fs); }; });
  const pickGallery = e => { inFor = e; galIn.click(); };
  // live camera: works inside the Android/iOS app too (the app already allows the camera for the QR scanner)
  const camEl = h('div', { id: 'evCam', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Camera' }); document.body.appendChild(camEl);
  let camStream = null;
  const camStop = () => { try { camStream && camStream.getTracks().forEach(t => t.stop()); } catch {} camStream = null; camEl.classList.remove('on'); camEl.replaceChildren(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden && camStream) camStop(); });
  async function openCamera(e, facing) {
    facing = facing || 'environment';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { inFor = e; return capIn.click(); }
    try { camStop(); camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 } }, audio: false }); } catch { inFor = e; return capIn.click(); }
    const v = h('video', { playsinline: '', autoplay: '' }); v.muted = true; v.srcObject = camStream; v.play().catch(() => {});
    let n = 0; const cnt = h('div', { class: 'cc' }, 'Pindutin ang puting button para kumuha');
    const shot = h('button', { class: 'shot', type: 'button', 'aria-label': 'Kumuha ng photo' }), shut = h('button', { class: 'cb', type: 'button', 'aria-label': 'Close camera' }, '✕'), flip = h('button', { class: 'cb', type: 'button', 'aria-label': 'Flip camera' }, '🔄');
    shut.onclick = camStop; flip.onclick = () => openCamera(e, facing === 'environment' ? 'user' : 'environment');
    shot.onclick = async () => {
      if (!v.videoWidth) return; shot.disabled = true; camEl.classList.add('flash'); setTimeout(() => camEl.classList.remove('flash'), 160);
      try { if (await sendPhoto(e, await toJpeg(v, v.videoWidth, v.videoHeight))) { n++; cnt.textContent = '✅ ' + n + ' photo ang na-save · kuha pa o pindutin ang ✕'; emRefresh(); } } catch { toast('Hindi nakuha ang photo'); }
      shot.disabled = false;
    };
    camEl.replaceChildren(v, cnt, h('div', { class: 'bar' }, shut, shot, flip)); camEl.classList.add('on');
  }
  // arrival card
  const arr = h('div', { id: 'evAt', role: 'dialog', 'aria-label': 'Event attendance' }); (document.getElementById('map') || document.body).appendChild(arr);
  const dismissed = new Set(), told = new Set(); let arrSig = '';
  function arriveEvt() {
    if (!inRoom()) return null;
    const loc = (typeof myLoc !== 'undefined' && myLoc && myLoc.lat != null) ? myLoc : null, now = Date.now(); let best = null, bd = 1e12;
    Object.values(S.evts).forEach(e => {                           // shared events only (private "Only me" events have no attendance)
      if (!seeIt(e) || dismissed.has(e.id)) return;
      if (e.lat != null) {
        if (!loc || !inWindow(e)) return;
        const d = hav({ lat: loc.lat, lng: loc.lng }, { lat: e.lat, lng: e.lng }); if (d > ARRIVE_M + Math.min(+loc.acc || 0, 100)) return;
        if (d < bd) { bd = d; best = e; }
      } else if (!best && now >= evStart(e) && now <= evEnd(e)) best = e;   // no pin: show during the event itself
    });
    return best;
  }
  function paintArrive() {
    const e = arriveEvt(), v = e && EM[e.id], sig = e ? e.id + '|' + myAtt(e) + '|' + (v ? v.photos.length + ',' + v.att.length : '') : '';
    if (sig === arrSig) return; arrSig = sig; arr.replaceChildren(); arr.classList.toggle('on', !!e); if (!e) return;
    const mine = myAtt(e), cnt = v ? v.att.length : 0, np = v ? v.photos.length : 0;
    const x = h('button', { class: 'x', type: 'button', 'aria-label': 'Dismiss', onclick: () => { dismissed.add(e.id); arrSig = ''; paintArrive(); } }, '✕');
    arr.append(h('div', { class: 'hd' }, h('b', null, mine ? '✅ Present ka sa event' : '📍 Nandito ka na sa event!'), x),
      h('div', { class: 'bd' }, h('b', null, e.title), h('small', null, fmtWhen(e) + (e.place ? ' · ' + e.place : '')),
        h('small', null, '✅ ' + cnt + ' naka-attend' + (np ? ' · 📷 ' + np + ' photo' + (np > 1 ? 's' : '') : '')),
        mine ? h('div', { class: 'ac' }, h('button', { type: 'button', class: 'p', onclick: () => openCamera(e) }, '📷 Camera'), h('button', { type: 'button', onclick: () => pickGallery(e) }, '🖼 Upload'))
             : h('div', { class: 'ac' }, h('button', { type: 'button', class: 'p', onclick: () => attend(e) }, '✅ Attendance'))));
    if (!mine && !told.has(e.id)) { told.add(e.id); try { beep(1, 880); speak('Nandito ka na sa event. Mag-attendance ka na.'); } catch {} }
  }
  setInterval(() => { if (!document.hidden) paintArrive(); }, 15000);
  const evStyle2 = document.createElement('style');
  evStyle2.textContent = `
#evAt{position:fixed;left:50%;top:calc(64px + env(safe-area-inset-top));transform:translateX(-50%);width:min(94vw,400px);z-index:1180;display:none;border-radius:18px;overflow:hidden;background:var(--bg,#fff);color:var(--ink,#0b1b4d);box-shadow:0 12px 36px #0006;animation:evUp .28s cubic-bezier(.2,.9,.3,1)}
#evAt.on{display:block}
#evAt .hd{display:flex;align-items:center;gap:8px;padding:9px 12px;background:linear-gradient(100deg,#e8112d,#0a3fd0);color:#fff}
#evAt .hd b{flex:1;font:800 14px var(--body)}
#evAt .x{border:0;width:26px;height:26px;border-radius:50%;background:#fff3;color:#fff;font-size:14px;cursor:pointer}
#evAt .bd{padding:10px 12px 12px}#evAt .bd b{display:block;font:800 16px var(--body)}#evAt .bd small{display:block;margin-top:2px;font:500 12px var(--body);color:var(--sub,#4f6aa8)}
#evAt .ac{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:8px;margin-top:10px}
#evAt .ac button{border:1.5px solid #1a6bff;background:transparent;color:#1a6bff;border-radius:12px;padding:12px 6px;font:800 14px var(--body);cursor:pointer}
#evAt .ac button.p{background:#1a6bff;color:#fff}#evAt .ac button:active{transform:scale(.97)}
.evph{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:6px}
.evpc{position:relative;aspect-ratio:1}.evpc img{width:100%;height:100%;object-fit:cover;border-radius:10px;display:block;background:#0b1b4d14}
.evpc .evx{position:absolute;top:4px;right:4px;min-width:22px;height:22px;padding:0 6px;border:0;border-radius:11px;background:#000a;color:#fff;font:700 11px var(--body);cursor:pointer}.evpc .evx.arm{background:#e8112d}
#evCam{position:fixed;inset:0;z-index:1400;background:#000;display:none;flex-direction:column}#evCam.on{display:flex}
#evCam video{flex:1;min-height:0;width:100%;object-fit:cover}
#evCam .cc{position:absolute;left:0;right:0;top:calc(10px + env(safe-area-inset-top));text-align:center;color:#fff;font:700 13px var(--body);text-shadow:0 1px 4px #000}
#evCam .bar{display:flex;align-items:center;justify-content:space-around;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#000}
#evCam .shot{width:68px;height:68px;border-radius:50%;border:5px solid #fff;background:#fff;box-shadow:inset 0 0 0 4px #000;cursor:pointer}#evCam .shot:active{transform:scale(.92)}#evCam .shot:disabled{opacity:.5}
#evCam .cb{width:46px;height:46px;border-radius:50%;border:0;background:#fff2;color:#fff;font-size:20px;cursor:pointer}
#evCam.flash::after{content:"";position:absolute;inset:0;background:#fff;opacity:.7;pointer-events:none}`;
  document.head.appendChild(evStyle2);
  // Events tab pieces
  const evAttInfo = e => { const v = EM[e.id]; return v && v.att.length ? h('small', null, '📍 ' + v.att.length + ' naka-attend: ' + v.att.map(a => bare(a.n)).join(', ')) : null; };
  const evActs = e => {
    if (myAtt(e)) return [h('button', { class: 'b', type: 'button', onclick: () => { close(); openCamera(e); } }, '📷 Camera'), h('button', { class: 'b g', type: 'button', onclick: () => pickGallery(e) }, '🖼 Upload')];
    return inWindow(e) ? [h('button', { class: 'b', type: 'button', onclick: () => attend(e) }, '✅ Attendance')] : [];
  };
  function evStrip(e) {
    const v = EM[e.id], ph = v ? v.photos : []; if (!ph.length) return null;
    const wrap = h('div', { class: 'evph' });
    ph.slice().reverse().forEach(x => {
      const u = imgUrl(e.id, x.id), cell = h('div', { class: 'evpc' }, h('img', { src: u, loading: 'lazy', alt: 'Photo ni ' + bare(x.n), onclick: () => { close(); lightbox(u); } }));
      if (x.n === meN()) {
        const d = h('button', { type: 'button', class: 'evx', 'aria-label': 'Delete photo' }, '✕'); let arm = 0;
        d.onclick = ev2 => { ev2.stopPropagation(); if (!arm) { arm = 1; d.textContent = 'Sure?'; d.classList.add('arm'); setTimeout(() => { arm = 0; d.textContent = '✕'; d.classList.remove('arm'); }, 3000); return; } delPhoto(e.id, x.id); };
        cell.append(d);
      }
      wrap.append(cell);
    });
    return h('div', null, h('small', null, '📷 ' + ph.length + ' photo' + (ph.length > 1 ? 's' : '') + ' · memories'), wrap);
  }
  function memSection(b, list) {                                   // finished events: attendance + photos stay here as history
    loadMem();
    const past = Object.values(EM).filter(v => !list.some(x => x.id === v.id)).sort((a, c) => (c.date || '').localeCompare(a.date || ''));
    b.append(h('h4', null, '📸 Memories & history'));
    if (!past.length) return b.append(h('p', null, 'Dito mananatili ang attendance at mga photo ng mga natapos na event.'));
    past.forEach(v => b.append(h('div', { class: 'row evc' }, h('div', null, h('b', null, v.title), h('small', null, '🗓 ' + fmtWhen(v)), v.place ? h('small', null, '📍 ' + v.place) : null,
      h('small', null, '✅ ' + v.att.length + ' naka-attend' + (v.att.length ? ': ' + v.att.map(a => bare(a.n)).join(', ') : '')), evStrip(v)))));
  }

  function rsvp(e, go) { const k = e.id + '_' + me.id, v = { e: e.id, m: me.id, n: myName(), go }; S.rsvp[k] = v; X('rsvp', v, true, k); draw(); }

  function gStats(b) {
    const all = Object.assign({}, S.stat); all[me.id] = { n: myName(), km: Math.round(ST.km * 10) / 10, rides: ST.rides, top: ST.top };
    b.append(h('h4', null, 'Your stats'),
      h('div', { class: 'row' }, h('div', null, h('b', null, (Math.round(ST.km * 10) / 10) + ' km total'), h('small', null, ST.rides + ' rides · top speed ' + ST.top + ' kph · this ride ' + (Math.round(ST.rideKm * 10) / 10) + ' km'))),
      h('h4', null, '🏆 Leaderboard (km)'));
    Object.entries(all).sort((a, c) => c[1].km - a[1].km).forEach(([id, s], i) => b.append(h('div', { class: 'row' }, h('div', null, h('b', null, (['🥇', '🥈', '🥉'][i] || (i + 1) + '.') + ' ' + s.n + (id === me.id ? ' (you)' : '')), h('small', null, s.km + ' km · ' + s.rides + ' rides · top ' + s.top + ' kph')))));
    b.append(h('p', null, 'Distance is measured from your phone GPS while the app is open. Stats are stored on this device.'),
      h('button', { class: 'b g', type: 'button', onclick: () => { if (confirm('Reset your stats?')) { Object.assign(ST, { km: 0, rides: 0, top: 0, rideKm: 0, counted: false }); LS.set('stats', ST); draw(); } } }, 'Reset my stats'));
  }

  function gGarage(b) {
    const fuel = FUEL(), odo = ODO();
    b.append(h('h4', null, 'Odometer'));
    const o = h('input', { type: 'number', inputmode: 'decimal', value: odo, placeholder: 'km' });
    b.append(o, h('button', { class: 'b g', type: 'button', onclick: () => { setOdo(o.value); toast('Odometer saved'); draw(); } }, 'Save odometer'),
      h('p', null, 'It also grows by itself from your GPS distance.'));
    b.append(h('h4', null, 'Log a fill-up'));
    const l = h('input', { type: 'number', inputmode: 'decimal', placeholder: 'Liters' }), p = h('input', { type: 'number', inputmode: 'decimal', placeholder: 'Price per liter (PHP)' }), od = h('input', { type: 'number', inputmode: 'decimal', value: odo, placeholder: 'Odometer (km)' });
    b.append(l, p, od, h('button', { class: 'b', type: 'button', onclick: () => {
      if (!(num(l.value) > 0) || !(num(p.value) > 0)) return toast('Enter liters and price');
      fuel.push({ d: Date.now(), l: num(l.value), p: num(p.value), o: num(od.value) }); LS.set('fuel', fuel.slice(-200)); if (num(od.value) > 0) setOdo(od.value); toast('Fill-up saved'); draw();
    } }, 'Save fill-up'));
    if (fuel.length) {
      const f = fuel.slice().sort((a, c) => a.o - c.o), segs = [];
      for (let i = 1; i < f.length; i++) { const km = f[i].o - f[i - 1].o; if (km > 0 && f[i].l > 0) segs.push({ kmpl: km / f[i].l, cost: f[i].l * f[i].p, km }); }
      const mo = new Date(); mo.setDate(1); mo.setHours(0, 0, 0, 0);
      const month = fuel.filter(x => x.d >= mo.getTime()).reduce((a, x) => a + x.l * x.p, 0);
      const avg = segs.length ? segs.reduce((a, s) => a + s.kmpl, 0) / segs.length : 0, tk = segs.reduce((a, s) => a + s.km, 0), tc = segs.reduce((a, s) => a + s.cost, 0);
      b.append(h('h4', null, 'Summary'), h('div', { class: 'row' }, h('div', null,
        h('b', null, avg ? avg.toFixed(1) + ' km/L average' : 'Log 2+ fill-ups to see km/L'),
        h('small', null, 'This month: PHP ' + month.toFixed(0) + (tk ? ' · PHP ' + (tc / tk).toFixed(2) + ' per km' : '')))));
      fuel.slice(-6).reverse().forEach((x, i, arr) => b.append(h('div', { class: 'row' }, h('div', null, h('b', null, x.l + ' L @ PHP ' + x.p + ' = PHP ' + (x.l * x.p).toFixed(0)), h('small', null, new Date(x.d).toLocaleDateString() + ' · ' + x.o + ' km')),
        h('button', { class: 'b g', type: 'button', onclick: () => { const all = FUEL(); const idx = all.findIndex(y => y.d === x.d); if (idx >= 0) all.splice(idx, 1); LS.set('fuel', all); draw(); } }, '✕'))));
    }
    b.append(h('h4', null, '🔧 Maintenance'));
    const mt = MAINT();
    mt.forEach((m, i) => {
      const left = m.l + m.i - odo, over = left <= 0;
      b.append(h('div', { class: 'row' + (over ? ' od' : '') }, h('div', null, h('b', null, (over ? '⚠ ' : '') + m.n), h('small', null, over ? 'Overdue by ' + Math.abs(left) + ' km' : 'Due in ' + left + ' km (every ' + m.i + ' km)')),
        h('button', { class: 'b g', type: 'button', onclick: () => { mt[i].l = odo; LS.set('maint', mt); draw(); } }, 'Done now'),
        h('button', { class: 'b g', type: 'button', onclick: () => { mt.splice(i, 1); LS.set('maint', mt); draw(); } }, '✕')));
    });
    const mn = h('input', { placeholder: 'New reminder (e.g. Coolant)', maxlength: 40 }), mi = h('input', { type: 'number', inputmode: 'numeric', placeholder: 'Every how many km?' });
    b.append(mn, mi, h('button', { class: 'b g', type: 'button', onclick: () => { if (!mn.value.trim() || !(num(mi.value) > 0)) return toast('Enter a name and interval'); mt.push({ n: mn.value.trim(), i: num(mi.value), l: odo }); LS.set('maint', mt); draw(); } }, 'Add reminder'));
  }

  function gAlbum(b) {
    b.append(h('h4', null, 'Ride photos'), h('p', null, 'Every photo sent in this room\'s chat shows up here. Send photos from the Chat tab.'));
    const imgs = (typeof chat !== 'undefined' && chat.msgs ? chat.msgs : []).filter(m => m.file && m.file.img);
    if (!imgs.length) return b.append(h('p', null, 'No photos yet.'));
    const g = h('div', { class: 'grid' });
    imgs.slice().reverse().forEach(m => { const u = fileUrl(m); g.append(h('img', { src: u, loading: 'lazy', alt: 'Photo from ' + (m.name || 'rider'), onclick: () => { close(); lightbox(u); } })); });
    b.append(g);
  }

  function gSet(b) {
    const sw = (label, key, after) => { const c = h('input', { type: 'checkbox' }); c.checked = !!CFG[key]; c.onchange = () => { CFG[key] = c.checked; saveCfg(); after && after(); }; return h('label', { class: 'rsw' }, h('span', null, label), c, h('i')); };
    const rng = (label, key, min, max, step, fmt, after) => {
      const t = h('small', null, label + ': ' + fmt(CFG[key])), r = h('input', { type: 'range', min, max, step, value: CFG[key], 'aria-label': label });
      r.oninput = () => { CFG[key] = +r.value; saveCfg(); t.textContent = label + ': ' + fmt(CFG[key]); after && after(); };
      return h('div', { class: 'rng' }, t, r);
    };
    b.append(h('h4', null, '🚨 Safety alerts'),
      sw('Alert the group when I stop for a long time', 'stopAlert'),
      rng('Stop time before alert', 'stopSec', 60, 600, 30, v => v + ' s'),
      sw('Alert the group when I fall behind', 'lagAlert'),
      rng('Behind-the-group distance', 'lagM', 500, 5000, 250, fmtD),
      h('h4', null, '🎙 Voice-activated mic (VOX)'),
      sw('Open my mic automatically when I speak', 'vox', () => { if (CFG.vox) voxStart(); else voxStop(); draw(); }),
      rng('Sensitivity (higher picks up quieter voice)', 'voxLvl', 10, 90, 5, v => v + '%'),
      h('p', null, 'Use a headset or helmet mic. Wind noise can trigger it; lower the sensitivity if it does.'),
      h('h4', null, '🔋 Battery saver'),
      sw('Reduce animations and GPS updates', 'saver', applySaver),
      h('h4', null, '🔊 Alert voice'),
      sw('Speak alerts out loud (SOS, status, stopped, behind)', 'voice', () => { if (CFG.voice) speak('Naka-on na ang mga abiso sa boses.'); }),
      h('h4', null, '🗺 Offline map'),
      h('p', null, 'Move and zoom the map to the area you ride, then save it. Tiles you already viewed are also kept automatically.'),
      h('button', { class: 'b', type: 'button', onclick: () => { close(); setTimeout(saveArea, 150); } }, 'Save this map area'),
      h('button', { class: 'b g', type: 'button', onclick: () => { try { navigator.serviceWorker.controller && navigator.serviceWorker.controller.postMessage('clearTiles'); toast('Offline map cleared'); } catch {} } }, 'Clear offline map'));
  }

  // ---------- avatar: change the look only, never the rider number ----------
  const AVO = {};                                         // full rider name -> name whose look is drawn
  const _avatar = avatar;
  avatar = function (n) { return _avatar(AVO[n] || n); };
  let AVS = LS.get('avs', '');
  const bare = n => String(n || '').replace(/^#\d+\s*/, '');
  function syncMine(nm) {
    if (!AVS) return;
    const full = fullName(nm); AVO[full] = tagName(nm, AVS);
  }
  function shareAvatar() {
    if (!AVS || typeof me === 'undefined' || !me.name) return;
    AVO[me.name] = tagName(bare(me.name), AVS);
    X('av', { n: me.name, s: AVO[me.name] }, true, me.id);
  }
  const _preview = preview;
  preview = function (b) { syncMine(document.querySelector('#nm').value.trim()); _preview(b); };
  apFill = function () {
    const n = document.querySelector('#nm').value.trim(), cur = AVS || TG.value, set = new Set([cur]);
    while (set.size < 20) set.add(pad4(1 + Math.floor(Math.random() * 1000)));
    apg.innerHTML = '';
    [...set].forEach(t => {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', 'Avatar');
      if (t === cur) b.classList.add('on');
      b.innerHTML = _avatar(tagName(n, t));
      b.onclick = () => { AVS = t; LS.set('avs', t); apg.querySelectorAll('.on').forEach(x => x.classList.remove('on')); b.classList.add('on'); preview(true); };
      apg.appendChild(b);
    });
  };
  const apm = document.querySelector('#apm'); if (apm) apm.onclick = apFill;
  preview(false);

  // ---------- profile: photo (gallery / camera), name, rider number, bike, emergency info ----------
  const PHO = {}, PHBY = {};                               // full rider name -> photo (data URL); sender id -> that name
  const PH_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/;
  const _avatar2 = avatar;
  let MYPH = ''; try { MYPH = localStorage.getItem('sprint_photo') || ''; } catch {}
  if (!PH_RE.test(MYPH)) MYPH = '';
  const nmIn = () => document.querySelector('#nm');
  const mineKey = () => (inRoom() && me && me.name) ? me.name : fullName((nmIn() && nmIn().value.trim()) || '');
  const photoSvg = src => '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><clipPath id="phClip"><circle cx="50" cy="50" r="50"/></clipPath></defs><image href="' + src + '" x="0" y="0" width="100" height="100" preserveAspectRatio="xMidYMid slice" clip-path="url(#phClip)"/></svg>';
  avatar = function (n) {
    if (MYPH && n === mineKey()) return photoSvg(MYPH);
    if (PHO[n]) return photoSvg(PHO[n]);
    return _avatar2(n);
  };
  const refreshFaces = () => {
    try { preview(false); } catch {}
    try { renderRiders(); } catch {}
    try { renderSheet(); } catch {}
    try { if (typeof peers !== 'undefined') peers.forEach(P => { try { renameCard(P, P.name); } catch {} }); } catch {}
    try { const c = typeof cards !== 'undefined' && cards.get(me.id); if (c) c.querySelector('.face').innerHTML = avatar(me.name); } catch {}
    try { pfPaint(); } catch {}
  };
  function sharePhoto() {
    if (!inRoom() || !me || !me.name) return;
    if (MYPH) X('ph', { n: me.name, s: MYPH }, true, me.id); else X('ph', null, true, me.id);
  }
  function setPhoto(d) {
    MYPH = d || '';
    try { MYPH ? localStorage.setItem('sprint_photo', MYPH) : localStorage.removeItem('sprint_photo'); } catch {}
    sharePhoto(); refreshFaces();
  }
  function onPhoto(key, v, by) {                           // someone else's photo arrived (or was removed)
    if (v && v.n && typeof v.s === 'string' && v.s.length < 8000 && PH_RE.test(v.s)) { PHBY[key || by] = v.n; PHO[v.n] = v.s; }
    else { const n = PHBY[key || by]; if (n) delete PHO[n]; delete PHBY[key || by]; }
    refreshFaces();
  }
  function cropPhoto(file) {                               // centre-crop to a small square JPEG so it can be shared with the room
    return new Promise((ok, no) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onerror = () => { URL.revokeObjectURL(url); no(new Error('read')); };
      im.onload = () => {
        URL.revokeObjectURL(url);
        const w = im.naturalWidth, hh = im.naturalHeight, side = Math.min(w, hh), sx = (w - side) / 2, sy = (hh - side) / 2;
        for (const px of [112, 96, 80, 64]) {
          const c = document.createElement('canvas'); c.width = c.height = px;
          const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, px, px); x.drawImage(im, sx, sy, side, side, 0, 0, px, px);
          for (const q of [0.8, 0.7, 0.6, 0.5, 0.4]) { const d = c.toDataURL('image/jpeg', q); if (d.length < 6500 && PH_RE.test(d)) return ok(d); }
        }
        no(new Error('big'));
      };
      im.src = url;
    });
  }
  const PF0 = { bike: '', plate: '', club: '', bio: '', blood: '', ecN: '', ecP: '', med: '', sosInfo: false };
  const PF = Object.assign({}, PF0, LS.get('profile', {}));

  const pfStyle = document.createElement('style');
  pfStyle.textContent = `
#pfS{position:fixed;inset:0;z-index:1290;display:none;align-items:flex-end;justify-content:center;background:#000b;backdrop-filter:blur(3px)}
#pfS.on{display:flex}
#pfS .sh{position:relative;width:min(520px,100%);max-height:94vh;max-height:94dvh;overflow:auto;overscroll-behavior:contain;background:var(--d1);color:var(--tx);border-radius:26px 26px 0 0;box-shadow:0 -12px 44px #0009;animation:evUp .28s cubic-bezier(.2,.9,.3,1)}
#pfS .pf-hero{position:relative;height:104px;margin-bottom:58px}
#pfS .pf-ban{position:absolute;inset:0;border-radius:26px 26px 0 0;background:linear-gradient(105deg,var(--pb) 0,var(--pa) 40%,#fff 40% 41.5%,var(--pr) 41.5%,var(--prd) 100%)}
#pfS .pf-ban::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(105deg,#ffffff0f 0 2px,transparent 2px 14px)}
#pfS .pf-hd{position:absolute;top:0;left:0;right:0;z-index:2;display:flex;align-items:center;gap:10px;padding:14px 16px;color:#fff}
#pfS .pf-hd b{flex:1;font:800 17px var(--body);text-shadow:0 1px 6px #0006}
#pfS .pf-hd button{border:0;width:34px;height:34px;border-radius:50%;background:#0000004d;color:#fff;font-size:16px;cursor:pointer;backdrop-filter:blur(4px)}
#pfS .big{position:absolute;left:50%;bottom:-52px;transform:translateX(-50%);z-index:1;width:104px;height:104px;padding:4px;box-sizing:border-box;border-radius:50%;background:var(--rg);box-shadow:0 0 0 5px var(--d1),var(--sh-2);cursor:pointer}
#pfS .big>svg{width:100%;height:100%;display:block;border-radius:50%;background:#fff}
#pfS .big i{position:absolute;right:-4px;bottom:0;width:34px;height:34px;border-radius:50%;background:var(--pa);border:3px solid var(--d1);display:grid;place-items:center;font-style:normal;font-size:15px}
#pfS .pf-bd{padding:0 16px}
#pfS .nmB{text-align:center}
#pfS .nmB strong{display:block;font:800 22px var(--body);overflow-wrap:anywhere}
#pfS .nmB small{display:inline-flex;align-items:center;gap:7px;margin-top:6px;padding:3px 12px;border-radius:999px;background:var(--d2);border:1px solid var(--line);font:700 12.5px var(--body);color:var(--tx2)}
#pfS .nmB .dot{width:8px;height:8px;border-radius:50%;background:var(--gr,#23c55e);box-shadow:0 0 0 3px color-mix(in srgb,var(--gr,#23c55e) 30%,transparent)}
#pfS .pf-acts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:16px}
#pfS .pf-acts button{display:flex;flex-direction:column;align-items:center;gap:5px;padding:10px 4px 9px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--d2);color:var(--tx);font:700 12.5px/1.2 var(--body);cursor:pointer;transition:border-color .18s,transform .12s}
#pfS .pf-acts button b{display:grid;place-items:center;width:36px;height:36px;border-radius:12px;font-size:18px;background:color-mix(in srgb,var(--pa) 22%,transparent)}
#pfS .pf-acts button:hover{border-color:var(--pa)}
#pfS .pf-acts button:active{transform:scale(.97)}
#pfS .pf-acts button.pri{border-color:var(--pa);background:color-mix(in srgb,var(--pa) 14%,var(--d2))}
#pfS .pf-acts button.pri b{background:var(--pa)}
#pfS .pf-rmv{display:block;margin:8px auto 0;padding:6px 12px;border:0;background:none;color:var(--prl);font:700 13px var(--body);cursor:pointer}
#pfS .pf-rmv[hidden]{display:none}
#pfS .pf-st{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#pfS .pf-st div{padding:10px 6px;text-align:center;border-radius:var(--r-md);background:var(--d2);border:1px solid var(--line)}
#pfS .pf-st b{display:block;font:800 18px var(--body)}
#pfS .pf-st small{font:600 12px var(--body);color:var(--tx2)}
#pfS .pf-sc{margin-top:14px;padding:14px;border-radius:var(--r-lg);background:var(--d2);border:1px solid var(--line)}
#pfS .pf-sch{display:flex;align-items:center;gap:10px;margin-bottom:12px}
#pfS .pf-sch i{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:12px;font-style:normal;font-size:18px;background:color-mix(in srgb,var(--pa) 24%,transparent)}
#pfS .pf-sch b{display:block;font:800 15.5px var(--body)}
#pfS .pf-sch small{display:block;font:500 12.5px var(--body);color:var(--tx2)}
#pfS .pf-sc.em{border-color:color-mix(in srgb,var(--pr) 45%,var(--line));background:color-mix(in srgb,var(--pr) 8%,var(--d2))}
#pfS .pf-sc.em .pf-sch i{background:color-mix(in srgb,var(--pr) 28%,transparent)}
#pfS .pf-gr{display:grid;gap:12px}
#pfS .pf-gr+.pf-gr,#pfS .pf-gr+.pf-f,#pfS .pf-f+.pf-gr,#pfS .pf-f+.pf-f{margin-top:12px}
#pfS .pf-gr.c2{grid-template-columns:1fr 1fr}
#pfS .pf-f{display:block;min-width:0}
#pfS .pf-f .lb{display:flex;justify-content:space-between;align-items:baseline;margin:0 2px 5px;font:700 13px var(--body);color:var(--tx2)}
#pfS .pf-f .cnt{font:600 11.5px var(--body);opacity:.85}
#pfS input,#pfS select,#pfS textarea{display:block;width:100%;box-sizing:border-box;min-height:46px;margin:0;padding:11px 13px;border:1.5px solid var(--line);border-radius:var(--r-md);background:var(--d0);color:var(--tx);font:600 15.5px var(--body);outline:0;transition:border-color .18s,box-shadow .18s}
html[data-theme=light] #pfS input,html[data-theme=light] #pfS select,html[data-theme=light] #pfS textarea{background:#fff}
#pfS input::placeholder,#pfS textarea::placeholder{color:var(--tx2);opacity:.7;font-weight:500}
#pfS input:focus,#pfS select:focus,#pfS textarea:focus{border-color:var(--pa);box-shadow:0 0 0 3px color-mix(in srgb,var(--pa) 30%,transparent)}
#pfS textarea{resize:none;line-height:1.4}
#pfS select option{color:#0b1b4d}
#pfS .plt{text-transform:uppercase;letter-spacing:.08em}
#pfS .pf-tg{display:flex;align-items:center;gap:12px;margin-top:12px;padding:12px;border-radius:var(--r-md);background:var(--d0);border:1.5px solid var(--line);cursor:pointer}
html[data-theme=light] #pfS .pf-tg{background:#fff}
#pfS .pf-tg span{flex:1;font:600 13.5px/1.35 var(--body)}
#pfS .pf-tg input{-webkit-appearance:none;appearance:none;position:relative;flex:none;width:46px;height:28px;min-height:0;padding:0;border:0;border-radius:999px;background:var(--d3);box-shadow:inset 0 0 0 1.5px var(--line);cursor:pointer;transition:background .2s}
#pfS .pf-tg input::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 4px #0005;transition:transform .2s cubic-bezier(.3,1.4,.5,1)}
#pfS .pf-tg input:checked{background:var(--gr,#23c55e);box-shadow:none}
#pfS .pf-tg input:checked::after{transform:translateX(18px)}
#pfS .pf-note{display:flex;gap:8px;align-items:flex-start;margin:10px 2px 0;font:500 12.5px/1.4 var(--body);color:var(--tx2)}
#pfS .pf-note::before{content:"🔒";flex:none}
#pfS .pf-ft{position:sticky;bottom:0;z-index:3;display:flex;gap:10px;margin-top:16px;padding:12px 16px calc(12px + env(safe-area-inset-bottom));background:var(--d1);border-top:1px solid var(--line)}
#pfS .pf-ft button{min-height:48px;border-radius:var(--r-md);font:800 16px var(--body);cursor:pointer;transition:transform .12s}
#pfS .pf-ft button:active{transform:scale(.98)}
#pfS .pf-cancel{flex:0 0 auto;padding:0 20px;border:1.5px solid var(--line);background:transparent;color:var(--tx)}
#pfS .pf-save{flex:1;border:0;background:var(--bg2);color:#fff;box-shadow:0 6px 18px color-mix(in srgb,var(--pa) 40%,transparent)}
#pfS button:focus-visible,#pfS .big:focus-visible{outline:2px solid var(--pl);outline-offset:2px}
@media (max-width:359px){#pfS .pf-gr.c2{grid-template-columns:1fr}#pfS .pf-hero{height:92px}}
@media (prefers-reduced-motion:reduce){#pfS .sh{animation:none}#pfS *{transition:none!important}}
.rdd button.rdd-pf{margin-bottom:2px;padding:10px 12px;background:linear-gradient(135deg,color-mix(in srgb,var(--pb) 26%,transparent),color-mix(in srgb,var(--pr) 18%,transparent));border:1px solid color-mix(in srgb,var(--pa) 45%,var(--line))}
.rdd button.rdd-pf:hover{background:linear-gradient(135deg,color-mix(in srgb,var(--pb) 38%,transparent),color-mix(in srgb,var(--pr) 28%,transparent))}
.rdd button.rdd-pf .pfa{width:48px;height:48px;flex:none;box-sizing:border-box;padding:2px;border-radius:50%;overflow:hidden;background:var(--rg);box-shadow:0 0 0 2px var(--d1);display:block}
.rdd button.rdd-pf .pfa svg{width:100%;height:100%;display:block;border-radius:50%;background:#fff}
.rdd button.rdd-pf .pft{display:block;min-width:0;flex:1}
.rdd button.rdd-pf .pft strong{display:block;font:800 16px var(--body);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rdd button.rdd-pf .pft small{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:12px;white-space:nowrap}
.rdd button.rdd-pf .pfg{padding:1px 7px;border-radius:999px;background:var(--d0);border:1px solid var(--line);font:700 11.5px var(--body);color:var(--tx)}
.rdd button.rdd-pf em{display:grid;place-items:center;flex:none;width:26px;height:26px;border-radius:50%;background:var(--d3);font-style:normal;font-size:18px;line-height:1}
#pfS .pf-vb{display:inline-flex;align-items:center;gap:3px;margin-left:6px;padding:1px 7px;border-radius:999px;background:#12b76a;color:#fff;font:800 10.5px var(--body);letter-spacing:.3px;vertical-align:middle}
#pfS .pf-acc{display:flex;align-items:center;gap:10px;padding:12px;border-radius:var(--r-md);background:var(--d2);border:1px solid var(--line)}
#pfS .pf-acc.ok{border-color:#12b76a88;background:color-mix(in srgb,#12b76a 12%,var(--d2))}
#pfS .pf-acc .ai{font-size:22px;flex:none}
#pfS .pf-acc .at{flex:1;min-width:0}
#pfS .pf-acc .at b{display:block;font:800 14px var(--body)}
#pfS .pf-acc .at small{display:block;margin-top:2px;font:500 12px/1.35 var(--body);color:var(--tx2)}
#pfS .pf-acc button{flex:none;min-height:40px;padding:0 14px;border:0;border-radius:var(--r-md);background:var(--bg2);color:#fff;font:800 13.5px var(--body);cursor:pointer}
#pfS .pf-acc button[disabled]{opacity:.6}
`;
  document.head.appendChild(pfStyle);

  const pfS = h('div', { id: 'pfS' }); document.body.appendChild(pfS);
  pfS.addEventListener('pointerdown', e => { if (e.target === pfS) closePf(); });
  const closePf = () => pfS.classList.remove('on');
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pfS.classList.contains('on')) closePf(); });
  const bareName = () => bare((nmIn() && nmIn().value.trim()) || (me && me.name) || '') || 'Rider';

  const isVer = () => !!(window.ysAcc && window.ysAcc.verified());
  function openProfile() {
    pfS.replaceChildren();
    const tagNow = () => (typeof TG !== 'undefined' && TG.value) || '0001';
    const big = h('div', { class: 'big', role: 'button', tabindex: '0', 'aria-label': 'Change profile photo' }), nmB = h('div', { class: 'nmB' });
    const paint = () => { big.innerHTML = avatar(mineKey()); big.append(h('i', null, '📷')); nmB.replaceChildren(h('strong', null, bareName(), isVer() ? h('span', { class: 'pf-vb' }, '✓ VERIFIED') : null), h('small', null, inRoom() ? h('span', { class: 'dot' }) : null, '#' + tagNow() + (inRoom() ? ' · in room ' + ((typeof room !== 'undefined' && room) || '') : ''))); rm.hidden = !MYPH; };
    window.pfPaint = () => { if (pfS.classList.contains('on')) paint(); };
    const mkFile = cap => { const f = h('input', { type: 'file', accept: 'image/*', style: 'display:none' }); if (cap) f.setAttribute('capture', 'user');
      f.onchange = async () => { const file = f.files && f.files[0]; f.value = ''; if (!file) return;
        try { setPhoto(await cropPhoto(file)); toast(inRoom() ? '📷 Profile photo updated' : '📷 Photo saved. Shared once you join a room'); } catch (er) { toast(er && er.message === 'big' ? 'That photo is too detailed. Try another one' : 'Could not read that image'); } };
      return f; };
    const fGal = mkFile(false), fCam = mkFile(true);
    const rm = h('button', { type: 'button', class: 'pf-rmv', onclick: () => { setPhoto(''); toast('Photo removed'); } }, '🗑 Remove photo');
    const tile = (ico, txt, fn, cls) => h('button', { type: 'button', class: cls || '', onclick: fn }, h('b', null, ico), txt);
    const acts = h('div', { class: 'pf-acts' },
      tile('🖼', 'Gallery', () => fGal.click(), 'pri'),
      tile('📷', 'Camera', () => fCam.click()),
      tile('🏍', 'Avatars', () => { closePf(); try { apOpen(); } catch {} }), fGal, fCam);
    big.onclick = () => fGal.click();
    big.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fGal.click(); } };

    const nm = h('input', { maxlength: 16, value: (nmIn() && nmIn().value.trim()) || '', placeholder: 'Your name', autocomplete: 'off' });
    const tg = h('select'); tg.innerHTML = TG.innerHTML; tg.value = tagNow();
    const bike = h('input', { maxlength: 40, value: PF.bike, placeholder: 'e.g. Yamaha Aerox 155' }), plate = h('input', { class: 'plt', maxlength: 12, value: PF.plate, placeholder: 'ABC 1234', autocapitalize: 'characters' }), club = h('input', { maxlength: 40, value: PF.club, placeholder: 'Club / team' });
    const bio = h('textarea', { rows: 2, maxlength: 140, placeholder: 'Short intro: where you ride, favorite routes…' }); bio.value = PF.bio;
    const cnt = h('span', { class: 'cnt' }, bio.value.length + '/140'); bio.oninput = () => { cnt.textContent = bio.value.length + '/140'; };
    const blood = h('select'); ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].forEach(v => blood.append(h('option', { value: v }, v || 'Not set'))); blood.value = PF.blood;
    const ecN = h('input', { maxlength: 40, value: PF.ecN, placeholder: 'Contact person' }), ecP = h('input', { type: 'tel', maxlength: 20, value: PF.ecP, placeholder: '09xx xxx xxxx', inputmode: 'tel' });
    const med = h('textarea', { rows: 2, maxlength: 120, placeholder: 'Allergies, conditions, medicines…' }); med.value = PF.med;
    const sosCb = h('input', { type: 'checkbox' }); sosCb.checked = !!PF.sosInfo;
    const km = Math.round(ST.km * 10) / 10;
    const save = h('button', { class: 'pf-save', type: 'button', onclick: () => {
      const n = nm.value.trim().slice(0, 16);
      if (!n) { nm.focus(); return toast('Enter your name'); }
      Object.assign(PF, { bike: bike.value.trim(), plate: plate.value.trim().toUpperCase(), club: club.value.trim(), bio: bio.value.trim(), blood: blood.value, ecN: ecN.value.trim(), ecP: ecP.value.trim(), med: med.value.trim(), sosInfo: sosCb.checked });
      LS.set('profile', PF); shareInfo();
      const nameChanged = n !== ((nmIn() && nmIn().value.trim()) || '') || tg.value !== tagNow();
      if (nmIn()) nmIn().value = n; TG.value = tg.value;
      try { localStorage.setItem('sprint_name', n); localStorage.setItem('sprint_tag', TG.value); } catch {}
      refreshFaces(); closePf();
      toast(nameChanged && inRoom() ? '✅ Saved. New name/number applies when you rejoin' : '✅ Profile saved');
    } }, 'Save profile');
    const fld = (lab, el, extra) => h('label', { class: 'pf-f' }, h('span', { class: 'lb' }, lab, extra), el);
    const gr = (c2, ...k) => h('div', { class: 'pf-gr' + (c2 ? ' c2' : '') }, ...k);
    const sec = (ico, title, sub, cls, ...k) => h('section', { class: 'pf-sc' + (cls ? ' ' + cls : '') }, h('div', { class: 'pf-sch' }, h('i', null, ico), h('div', null, h('b', null, title), h('small', null, sub))), ...k);
    const stat = (v, l) => h('div', null, h('b', null, v), h('small', null, l));
    // ---- rider account: shows verified status; tap Sync to pull the account into this profile ----
    const accBox = h('div', { class: 'pf-acc' });
    const paintAcc = () => {
      const A = window.ysAcc, a = A && A.me();
      accBox.className = 'pf-acc' + (A && A.verified() ? ' ok' : '');
      let ico = '🪪', t = 'Rider account', sub = 'Log in to get your verified badge', btn = '🔐 Log in', fn = () => { if (A) A.login(); else toast('Account login is not ready yet'); };
      if (a) {
        const ver = A.verified();
        ico = ver ? '✅' : '⏳'; t = ver ? 'Verified rider' : 'Waiting for approval';
        sub = (a.nickname || a.name) + ' · ' + a.id + (ver ? '' : ' · the admin has not approved yet');
        btn = '🔄 Sync'; fn = doSync;
      }
      const b = h('button', { type: 'button', onclick: fn }, btn);
      accBox.replaceChildren(h('span', { class: 'ai' }, ico), h('span', { class: 'at' }, h('b', null, t), h('small', null, sub)), b);
    };
    // logged in: profile mirrors the account (what was filled at registration) and those boxes are locked
    const LOCK = () => [nm, bike, plate, club, blood, ecN, ecP];
    const applyAcc = r => {
      if (!r) { LOCK().forEach(e => { e.disabled = false; }); return; }
      nm.value = String(r.nickname || r.name || nm.value).trim().slice(0, 16);
      bike.value = (r.bike || '').slice(0, 40); plate.value = (r.plate || '').slice(0, 12).toUpperCase(); club.value = (r.chapter || '').slice(0, 40);
      blood.value = r.blood || ''; ecN.value = (r.ecName || '').slice(0, 40); ecP.value = (r.ecMobile || '').slice(0, 20);
      LOCK().forEach(e => { e.disabled = true; });
      Object.assign(PF, { bike: bike.value.trim(), plate: plate.value.trim().toUpperCase(), club: club.value.trim(), blood: blood.value, ecN: ecN.value.trim(), ecP: ecP.value.trim() });
      LS.set('profile', PF); shareInfo();
    };
    const doSync = async () => {
      const A = window.ysAcc; if (!A) return;
      const b = accBox.querySelector('button'); if (b) { b.disabled = true; b.textContent = 'Syncing…'; }
      const r = await A.sync();
      if (r === undefined) { paintAcc(); return toast('No connection. Try again'); }
      if (!r) { paintAcc(); return toast('Session expired. Please log in again'); }
      applyAcc(r);
      LS.set('profile', PF); shareInfo(); paint(); paintAcc();
      toast(r.verified ? '✅ Synced. You are a verified rider' : '🔄 Synced. Still waiting for admin approval');
    };
    const onAcc = () => { if (!pfS.classList.contains('on')) { window.removeEventListener('ysacc:change', onAcc); return; } applyAcc(window.ysAcc && window.ysAcc.me()); paint(); paintAcc(); };
    window.addEventListener('ysacc:change', onAcc);
    if (window.ysAcc && window.ysAcc.me()) window.ysAcc.sync();   // refresh status quietly when the profile opens
    paintAcc();
    pfS.append(h('div', { class: 'sh', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'My profile' },
      h('div', { class: 'pf-hero' }, h('div', { class: 'pf-ban' }),
        h('div', { class: 'pf-hd' }, h('b', null, 'My profile'), h('button', { type: 'button', 'aria-label': 'Close', onclick: closePf }, '✕')), big),
      h('div', { class: 'pf-bd' },
        nmB, acts, rm,
        h('div', { class: 'pf-st' }, stat(km + ' km', 'Distance'), stat(String(ST.rides), 'Rides'), stat(ST.top + ' kph', 'Top speed')),
        accBox,
        sec('👤', 'Rider', 'Your name and number in the room', '',
          gr(true, fld('Name', nm), fld('Rider number', tg)),
          fld('About me', bio, cnt),
          h('p', { class: 'pf-note' }, 'Your photo is shown to everyone in the room. Name and number apply the next time you join. When logged in, your details come from your rider account.')),
        sec('🏍', 'Motorcycle', 'Your bike and riding group', '',
          fld('Bike', bike), gr(true, fld('Plate no.', plate), fld('Club / team', club))),
        sec('🚑', 'Emergency info', 'Shared only when you send an SOS', 'em',
          gr(true, fld('Blood type', blood), fld('Contact number', ecP)),
          fld('Contact person', ecN), fld('Medical notes', med),
          h('label', { class: 'pf-tg' }, h('span', null, 'Include blood type & emergency contact when I send an SOS'), sosCb),
          h('p', { class: 'pf-note' }, 'Your photo, bike, club and About me are shown to riders in the room. Plate number, emergency details and medical notes stay on this phone.'))),
      h('div', { class: 'pf-ft' }, h('button', { class: 'pf-cancel', type: 'button', onclick: closePf }, 'Cancel'), save)));
    applyAcc(window.ysAcc && window.ysAcc.me());
    paint(); pfS.classList.add('on');
  }
  window.openProfile = openProfile;
  window.__rtProfile = () => ({ name: bareName(), tag: (typeof TG !== 'undefined' && TG.value) || '', key: mineKey(), verified: isVer() });

  // ---------- other riders' profile: tap their card ----------
  const INFO = {};                                          // sender id -> { b: bike, c: club, o: about }
  function shareInfo() {
    if (!inRoom() || !me || !me.name) return;
    const v = { b: PF.bike, c: PF.club, o: PF.bio };
    X('pi', (v.b || v.c || v.o) ? v : null, true, me.id);
  }
  function onInfo(key, v, by) {
    const id = by || key; if (!id) return;
    if (v && typeof v === 'object') { const s = (x, n) => typeof x === 'string' ? x.slice(0, n) : ''; INFO[id] = { b: s(v.b, 40), c: s(v.c, 40), o: s(v.o, 140) }; }
    else delete INFO[id];
  }
  const rvStyle = document.createElement('style');
  rvStyle.textContent = '#pfS .rv-l{display:grid;gap:10px;margin:14px 0 0}#pfS .rv-l>div{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--d2)}#pfS .rv-l small{font:700 11.5px var(--body);color:var(--tx2);text-transform:uppercase;letter-spacing:.04em}#pfS .rv-l b{font:600 15px/1.4 var(--body);color:var(--tx);overflow-wrap:anywhere;white-space:pre-wrap}#pfS .rv-e{margin:14px 2px 0;font:500 13px/1.4 var(--body);color:var(--tx2)}';
  document.head.appendChild(rvStyle);
  function openRider(id, opt) {
    if (!me || id === me.id) { openProfile(); return; }
    const off = !!(opt && opt.off), nm = (opt && opt.name) || nameOf(id), I = INFO[id] || {}, card = typeof cards !== 'undefined' && cards.get(id), inf = (window.__rtInfo && window.__rtInfo(id)) || {};
    const tag = (String(nm).match(/^#(\d+)/) || [])[1] || '';
    const big = h('div', { class: 'big' }); big.innerHTML = avatar(nm);
    const kph = off ? '—' : card && card._kp ? card._kp.textContent : '0', st = off ? 'Offline' : card && card._st ? card._st.textContent : '';
    const ago = (() => { if (!off || !opt.t) return ''; const m = Math.max(1, Math.round((Date.now() - opt.t) / 60000)); return m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; })();
    const row = (lab, val) => val ? h('div', null, h('small', null, lab), h('b', null, val)) : null;
    const list = [row('Last seen', ago), row('Bike', I.b), row('Club / team', I.c), row('About', I.o)].filter(Boolean);
    pfS.replaceChildren(h('div', { class: 'sh', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Rider profile' },
      h('div', { class: 'pf-hero' }, h('div', { class: 'pf-ban' }),
        h('div', { class: 'pf-hd' }, h('b', null, 'Rider profile'), h('button', { type: 'button', 'aria-label': 'Close', onclick: closePf }, '✕')), big),
      h('div', { class: 'pf-bd' },
        h('div', { class: 'nmB' }, h('strong', null, bare(nm) || 'Rider'), h('small', null, tag ? '#' + tag : '', inf.role ? ' · ' + inf.role : '')),
        h('div', { class: 'pf-st' }, h('div', null, h('b', null, off ? kph : kph + ' kph'), h('small', null, 'Speed')), h('div', null, h('b', null, st || '—'), h('small', null, 'Status'))),
        list.length ? h('div', { class: 'rv-l' }, ...list) : h('p', { class: 'rv-e' }, 'This rider has not added bike or club details yet.')),
      h('div', { class: 'pf-ft' }, h('button', { class: 'pf-cancel', type: 'button', style: 'flex:1', onclick: closePf }, 'Close'))));
    pfS.classList.add('on');
  }
  window.openRider = openRider;
  window.__rtSosInfo = () => PF.sosInfo ? ((PF.blood ? '🩸 ' + PF.blood : '') + (PF.ecP ? (PF.blood ? ' · ' : '') + '☎ ' + (PF.ecN ? PF.ecN + ' ' : '') + PF.ecP : '') + (PF.med ? ' · ' + PF.med : '')).slice(0, 120) : '';

  // ---------- lifecycle ----------
  if (typeof mapCleanup === 'function') {
    const prev = mapCleanup;
    mapCleanup = function () {
      Object.values(MK.sos).forEach(rmL); MK.sos = {}; MK.flags.forEach(rmL); MK.flags = [];
      rmL(MK.rg); MK.rg = null; MK.stops.forEach(rmL); MK.stops = []; ['leader', 'sweeper'].forEach(r => { rmL(MK.roles[r]); MK.roles[r] = null; });
      S.rg = null; S.roles = {}; S.stops = []; S.evts = {}; S.rsvp = {}; S.stat = {}; mySos = false; rideReset(); close(); q.classList.remove('on');
      prev();
    };
  }
  if (CFG.vox) setTimeout(() => { if (inRoom()) voxStart(); }, 4000);
})();
