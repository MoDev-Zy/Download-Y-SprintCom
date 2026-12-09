/* Y-SprintCom v1.6.0 - LAN / offline helpers
   1) "LAN" chip in the header when there is no internet (hotspot / Wi-Fi only). Tap it for the join link + QR.
   2) Offline radar: when the map library cannot load, riders are drawn on a radar around you (GPS still works with no internet).
   3) Inside the Android app's Offline Mode (after the password window) the join sheet also has "Back to Online" (restarts the app).
   Needs nothing from the internet. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const st = { net: true, lan: false, info: null };
  const ce = (t, css, html) => { const e = document.createElement(t); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; };

  /* ---------- internet probe (tiny no-cors request) ---------- */
  async function probe() {
    if (navigator.onLine === false) return false;
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 4000);
    try { await fetch('https://www.gstatic.com/generate_204', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal }); return true; }
    catch { return false; } finally { clearTimeout(t); }
  }
  async function getInfo() { try { const r = await fetch('/lan', { cache: 'no-store' }); return await r.json(); } catch { return null; } }

  /* ---------- chip ---------- */
  const chip = ce('button', 'display:none;margin-left:8px;padding:2px 9px;border-radius:999px;border:1px solid #f79009;background:#f7900922;color:#f79009;font:700 11px/1.5 system-ui,sans-serif;cursor:pointer;-webkit-tap-highlight-color:transparent', '📡 LAN');
  chip.id = 'lanChip'; chip.type = 'button'; chip.setAttribute('aria-label', 'LAN mode - tap for the join link');
  function mountChip() {
    const host = $('.rn small');
    if (host) host.appendChild(chip);
    else { chip.style.cssText += ';position:fixed;top:calc(env(safe-area-inset-top,0px) + 6px);right:8px;z-index:60'; document.body.appendChild(chip); }
  }
  function paint() {
    const show = !st.net || st.lan;
    chip.style.display = show ? 'inline-block' : 'none';
    chip.textContent = !st.net ? '📡 LAN · no internet' : '📡 LAN';
  }

  /* ---------- join sheet ---------- */
  function sheet() {
    const old = $('#lanSheet'); if (old) { old.remove(); return; }
    const i = st.info || {}, urls = (i.urls || []);
    const best = u => u.https || u.http, first = urls[0], link = first ? best(first) : location.origin;
    const o = ce('div', 'position:fixed;inset:0;z-index:2000;background:#000a;display:flex;align-items:flex-end;justify-content:center');
    o.id = 'lanSheet'; o.onclick = e => { if (e.target === o) o.remove(); };
    const c = ce('div', 'width:min(480px,100%);max-height:88vh;overflow:auto;background:var(--bg,#14161c);color:var(--ink,#fff);border-radius:22px 22px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom,0px));font:14px/1.5 system-ui,sans-serif');
    c.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:17px">📡 Connect with no internet</b><button id="lanX" style="background:none;border:0;color:inherit;font-size:22px;cursor:pointer">✕</button></div>' +
      '<p style="margin:8px 0">Lahat ng rider ay dapat <b>nasa iisang hotspot o Wi-Fi</b> (kahit walang data). Buksan ang link na ito sa phone nila, o i-scan ang QR:</p>' +
      '<div style="text-align:center"><img id="lanQr" alt="QR" width="200" height="200" style="background:#fff;padding:8px;border-radius:12px;display:none"></div>' +
      '<div id="lanLinks" style="margin:10px 0;word-break:break-all"></div>' +
      '<div style="font-size:12.5px;opacity:.85">' +
      '<p style="margin:6px 0">🔒 Kung may lumabas na <b>“not secure / certificate”</b> warning, i-tap ang <i>Advanced → Proceed</i> nang isang beses lang. Kailangan ito para gumana ang mic.</p>' +
      '<p style="margin:6px 0">🗺️ Walang internet = walang map tiles. Gagamitin ang <b>Radar view</b> (GPS gumagana pa rin) at ang mga lugar na na-ride na dati ay naka-cache.</p>' +
      '<p style="margin:6px 0">👥 Voice ay diretso phone-to-phone sa local network, kaya mababa ang delay.</p></div>';
    o.appendChild(c); document.body.appendChild(o);
    c.querySelector('#lanX').onclick = () => o.remove();
    const gd = ce('button', 'width:100%;margin-top:12px;padding:12px;border-radius:12px;border:1px solid #2e90fa;background:transparent;color:#2e90fa;font:700 14px system-ui,sans-serif;cursor:pointer', '\ud83d\udcd6 Step-by-step guide');
    gd.onclick = () => { try { window.sprintNoNetGuide && window.sprintNoNetGuide(); } catch {} };
    c.appendChild(gd);
    // Android app, Offline Mode: way back to the online website (restarts the app)
    let inOffApp = false; try { inOffApp = !!(window.SprintApp && typeof SprintApp.restartOnline === 'function' && SprintApp.isOffline()); } catch {}
    if (inOffApp) {
      const bo = ce('button', 'width:100%;margin-top:12px;padding:12px;border-radius:12px;border:0;background:#e8112d;color:#fff;font:700 14px system-ui,sans-serif;cursor:pointer', '↩ Back to Online (restart app)');
      bo.onclick = () => { try { SprintApp.restartOnline(); } catch {} };
      c.appendChild(bo);
    }
    const L = c.querySelector('#lanLinks');
    if (!urls.length) L.innerHTML = '<span style="opacity:.8">Hindi makuha ang LAN address. Tingnan ang terminal ng server para sa “Riders:” link.</span>';
    urls.forEach(u => {
      [u.https, u.http].filter(Boolean).forEach(x => {
        const row = ce('div', 'display:flex;gap:8px;align-items:center;margin:4px 0');
        const a = ce('code', 'flex:1;background:#8882;padding:6px 8px;border-radius:8px', x);
        const b = ce('button', 'padding:6px 10px;border-radius:8px;border:0;background:#2e90fa;color:#fff;font-weight:700;cursor:pointer', 'Copy');
        b.onclick = async () => { try { await navigator.clipboard.writeText(x); b.textContent = '✓'; } catch { b.textContent = '…'; } setTimeout(() => b.textContent = 'Copy', 1200); };
        row.append(a, b); L.appendChild(row);
      });
    });
    const q = c.querySelector('#lanQr');
    const mk = () => (typeof qrData === 'function' ? qrData(link, 200) : Promise.reject()).then(u => { q.src = u; q.style.display = 'inline-block'; }).catch(() => {});
    if (urls.length) mk();
  }
  chip.onclick = sheet;

  /* ---------- offline radar (shown when the map library did not load) ---------- */
  const R = { on: false, cv: null, northUp: true, t: 0 };
  const rad = d => d * Math.PI / 180;
  const brg = (a, b) => { const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat)), x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng)); return Math.atan2(y, x); };
  const fm = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
  const STEPS = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
  function radarStart() {
    if (R.on) return; const host = $('#mapc'); if (!host) return;
    R.on = true; host.innerHTML = '';
    const cv = ce('canvas', 'width:100%;height:100%;display:block;background:var(--bg,#0e1117);touch-action:manipulation'); host.appendChild(cv); R.cv = cv;
    const tag = ce('div', 'position:absolute;left:10px;bottom:96px;right:10px;text-align:center;pointer-events:none;font:700 12px system-ui,sans-serif;color:#f79009', '📡 Radar view · walang map (offline) · tap para North-up / Heading-up');
    host.style.position = host.style.position || 'relative'; host.appendChild(tag);
    cv.onclick = () => { R.northUp = !R.northUp; draw(); };
    try { if (typeof startGeo === 'function') startGeo(); } catch {}   // GPS needs no internet; the normal path skips it when the map is missing
    R.t = setInterval(draw, 1000); addEventListener('resize', draw); draw();
  }
  function draw() {
    const cv = R.cv; if (!cv || !cv.isConnected) return;
    if (!cv.offsetParent) return;                       // map screen not visible
    const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const cs = getComputedStyle(document.documentElement), ink = (cs.getPropertyValue('--ink') || '#fff').trim() || '#fff';
    const cx = w / 2, cy = h * 0.46, rmax = Math.min(w, h * 0.9) / 2 - 24;
    let me; try { me = myLoc; } catch { me = null; }
    const list = []; try { riders.forEach((r, id) => { if (r && r.loc && r.loc.lat != null) list.push({ id, name: r.name || 'Rider', loc: r.loc }); }); } catch {}
    g.font = '600 12px system-ui,sans-serif'; g.textAlign = 'center';
    if (!me) { g.fillStyle = ink; g.globalAlpha = .75; g.fillText('Naghahanap ng GPS…  (labas ng bahay / allow Location)', cx, cy); g.globalAlpha = 1; return; }
    const ds = list.map(r => ({ ...r, d: hav(me, r.loc), b: brg(me, r.loc) }));
    const far = ds.reduce((m, r) => Math.max(m, r.d), 0), span = STEPS.find(s => s >= far * 1.1) || STEPS[STEPS.length - 1];
    const rot = R.northUp || me.hd == null ? 0 : -rad(me.hd);
    g.strokeStyle = ink; g.lineWidth = 1;
    for (let k = 1; k <= 4; k++) {
      const rr = rmax * k / 4; g.globalAlpha = .18; g.beginPath(); g.arc(cx, cy, rr, 0, 7); g.stroke();
      g.globalAlpha = .55; g.fillStyle = ink; g.fillText(fm(span * k / 4), cx, cy - rr - 3);
    }
    g.globalAlpha = .18; g.beginPath(); g.moveTo(cx - rmax, cy); g.lineTo(cx + rmax, cy); g.moveTo(cx, cy - rmax); g.lineTo(cx, cy + rmax); g.stroke(); g.globalAlpha = 1;
    // N marker
    const nx = cx + Math.sin(rot) * (rmax + 14), ny = cy - Math.cos(rot) * (rmax + 14);
    g.fillStyle = '#f04438'; g.font = '800 13px system-ui,sans-serif'; g.fillText('N', nx, ny + 4);
    g.font = '600 12px system-ui,sans-serif';
    ds.forEach(r => {
      const rr = Math.min(r.d / span, 1) * rmax, a = r.b + rot, x = cx + Math.sin(a) * rr, y = cy - Math.cos(a) * rr;
      g.fillStyle = '#12b76a'; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
      g.fillStyle = ink; const lab = r.name + ' · ' + fm(r.d); g.textAlign = x > w - 90 ? 'right' : x < 90 ? 'left' : 'center';
      g.fillText(lab, g.textAlign === 'right' ? x - 12 : g.textAlign === 'left' ? x + 12 : x, y - 14); g.textAlign = 'center';
    });
    // me (arrow shows your heading)
    g.save(); g.translate(cx, cy); g.rotate(me.hd == null ? 0 : rad(me.hd) + rot);
    g.fillStyle = '#2e90fa'; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath(); g.fill(); g.stroke(); g.restore();
    g.fillStyle = ink; g.globalAlpha = .7; g.fillText(ds.length ? ds.length + ' rider' + (ds.length > 1 ? 's' : '') + ' sa radar' : 'Wala pang ibang rider na nagshe-share ng location', cx, cy + rmax + 30); g.globalAlpha = 1;
  }
  window.offRadar = { start: radarStart };

  /* ---------- boot ---------- */
  async function tick() {
    st.net = await probe();
    const i = await getInfo(); if (i) { st.info = i; st.lan = !!i.lan; }
    paint();
  }
  const boot = () => { mountChip(); tick(); setInterval(tick, 25000); addEventListener('online', tick); addEventListener('offline', tick); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
