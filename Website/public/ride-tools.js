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
  const MK = { sos: {}, flags: [], rg: null, stops: [], roles: {} };
  const rmL = l => { const m = M(); if (l && m) try { m.removeLayer(l); } catch {} };

  function paintRegroup() {
    rmL(MK.rg); MK.rg = null; const m = M(); if (!m || !S.rg) return;
    MK.rg = L.marker([S.rg.lat, S.rg.lng], { icon: mk('rg', '🏁 Regroup' + (S.rg.name ? ': ' + S.rg.name : '')), zIndexOffset: 850 }).addTo(m)
      .on('click', () => showPlace({ lat: S.rg.lat, lng: S.rg.lng, name: 'Regroup point' }));
  }
  function paintStops() {
    MK.stops.forEach(rmL); MK.stops = []; const m = M(); if (!m) return;
    S.stops.forEach((s, i) => MK.stops.push(L.marker([s.lat, s.lng], { icon: mk('stp', (i + 1) + '. ' + s.n), zIndexOffset: 600 }).addTo(m)
      .on('click', () => showPlace({ lat: s.lat, lng: s.lng, name: s.n }))));
  }
  function flag(text, lat, lng, ms) {
    const m = M(); if (!m || lat == null) return;
    const f = L.marker([lat, lng], { icon: mk('fl', text), zIndexOffset: 900 }).addTo(m).on('click', () => showPlace({ lat, lng, name: text }));
    MK.flags.push(f); setTimeout(() => { rmL(f); MK.flags = MK.flags.filter(x => x !== f); }, ms || 480000);
  }
  function sosMark(id, nm, lat, lng) {
    rmL(MK.sos[id]); const m = M(); if (!m) return;
    MK.sos[id] = L.marker([lat, lng], { icon: mk('sos', '🆘 ' + nm), zIndexOffset: 2500 }).addTo(m).on('click', () => showPlace({ lat, lng, name: '🆘 ' + nm }));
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

  // ---------- incoming club events ----------
  function applyKept(k, key, v, by, name) {
    if (name && by) names[by] = name;
    if (k === 'rg') { S.rg = v || null; paintRegroup(); }
    else if (k === 'role') { if (v && v.r) S.roles[key] = v.r; else delete S.roles[key]; }
    else if (k === 'stops') { S.stops = Array.isArray(v) ? v : []; paintStops(); }
    else if (k === 'evt') { if (v) S.evts[key] = v; else delete S.evts[key]; }
    else if (k === 'rsvp') { if (v) S.rsvp[key] = v; else delete S.rsvp[key]; }
    else if (k === 'stat') { if (v) S.stat[key] = v; else delete S.stat[key]; }
    else if (k === 'av') { if (v && v.n && v.s) { AVO[v.n] = v.s; try { renderRiders(); } catch {} } }
    if (panelOn) draw();
  }
  window.clubWelcome = function (cx) {
    S.rg = null; S.roles = {}; S.stops = []; S.evts = {}; S.rsvp = {}; S.stat = {};
    (cx || []).forEach(e => applyKept(e.k, e.key, e.v, e.by, e.name));
    paintRegroup(); paintStops();
    shareAvatar();
  };
  window.clubEv = function (d) {
    if (!d || !d.k) return;
    const nm = d.name || nameOf(d.by);
    if (['rg', 'role', 'stops', 'evt', 'rsvp', 'stat', 'av'].includes(d.k)) {
      applyKept(d.k, d.key, d.v, d.by, d.name);
      if (d.k === 'rg' && d.v) { toast('🏁 ' + nm + ' set a regroup point'); beep(1, 660); speak(nm + ' ay nagtakda ng tagpuan'); }
      if (d.k === 'role' && d.v && d.v.r) toast(nm + ' is now ' + d.v.r);
      if (d.k === 'evt' && d.v) toast('📅 New ride event: ' + d.v.title);
      return;
    }
    const v = d.v || {};
    if (d.k === 'sos') {
      sosMark(d.by, nm, v.lat, v.lng);   // the siren, voice and full-screen alert come from the server SOS event (sosEv in index.html)
      const m = M(); if (m && v.lat != null) m.setView([v.lat, v.lng], Math.max(m.getZoom(), 15));
      try { follow = false; } catch {}
      showPlace({ lat: v.lat, lng: v.lng, name: '🆘 ' + nm });
    } else if (d.k === 'sosx') { rmL(MK.sos[d.by]); delete MK.sos[d.by]; toast('✅ ' + nm + ' is safe'); }
    else if (d.k === 'stop') { beep(2, 700); toast('⚠ ' + nm + ' stopped for ' + Math.round((v.sec || 0) / 60 * 10) / 10 + ' min'); flag('⚠ ' + nm + ' stopped', v.lat, v.lng, 600000); speak('Babala. Huminto si ' + nm); }
    else if (d.k === 'lag') { beep(2, 600); toast('🐢 ' + nm + ' is ' + fmtD(v.m || 0) + ' behind the group'); speak('Nahuhuli na si ' + nm); }
    else if (d.k === 'gap') { toast('↔ Group is stretched: ' + fmtD(v.m || 0) + ' between leader and sweeper'); speak('Masyadong nagkakalayo ang grupo. Magbagal muna.'); }
    else if (d.k === 'st') { beep(2, 780); toast(nm + ': ' + v.t); speak('Babala mula kay ' + nm + '. ' + v.t); flag(nm + ': ' + v.t, v.lat, v.lng, 480000); }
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
    const msg = ask.message || '';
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
    if (p) flag(myName() + ': ' + t, p.lat, p.lng); beep(1, 900); speak('Naipadala na ang babala. ' + t); toast('Sent: ' + t); $('#rtQ').classList.remove('on');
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
        h('button', { class: 'b g', type: 'button', onclick: () => { X('rg', null, true); S.rg = null; paintRegroup(); draw(); } }, 'Clear'));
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

  function gEvents(b) {
    b.append(h('h4', null, 'New ride event'));
    const t = h('input', { placeholder: 'Title (e.g. Sunday ride to Tanay)', maxlength: 60 }), d = h('input', { type: 'datetime-local' }), pl = h('input', { placeholder: 'Meeting place', maxlength: 60 });
    b.append(t, d, pl, h('button', { class: 'b', type: 'button', onclick: () => {
      if (!t.value.trim() || !d.value) return toast('Enter a title and date');
      if (!inRoom()) return toast('Join a room first');
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5), e = { id, title: t.value.trim(), date: d.value, place: pl.value.trim(), by: me.id, byN: myName() };
      S.evts[id] = e; X('evt', e, true, id); toast('Event posted'); draw();
    } }, 'Post event'));
    b.append(h('h4', null, 'Upcoming'));
    const list = Object.values(S.evts).sort((a, c) => a.date.localeCompare(c.date));
    if (!list.length) b.append(h('p', null, 'No events yet.'));
    list.forEach(e => {
      const going = Object.values(S.rsvp).filter(r => r.e === e.id && r.go), mine = S.rsvp[e.id + '_' + me.id];
      b.append(h('div', { class: 'row' }, h('div', null,
        h('b', null, e.title), h('small', null, new Date(e.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + (e.place ? ' · ' + e.place : '') + ' · by ' + e.byN),
        h('small', null, '✅ ' + going.length + ' going' + (going.length ? ': ' + going.map(r => r.n).join(', ') : '')),
        h('div', null,
          h('button', { class: 'b' + (mine && mine.go ? '' : ' g'), type: 'button', onclick: () => rsvp(e, 1) }, "I'm going"),
          h('button', { class: 'b' + (mine && !mine.go ? '' : ' g'), type: 'button', onclick: () => rsvp(e, 0) }, "Can't"),
          e.by === me.id ? h('button', { class: 'b g', type: 'button', onclick: () => { delete S.evts[e.id]; X('evt', null, true, e.id); draw(); } }, 'Delete') : null))));
    });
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
