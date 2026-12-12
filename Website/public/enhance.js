/* Y-SprintCom enhancements (deferred, separate cached file).
   Features: mic check with live level,
   unread-chat title/aria sync, service-worker update notice,
   offline/online banner, empty states, Escape-to-close overlays.
   Defensive: every feature is isolated — a failure in one never
   breaks voice, map, chat or the Android WebView hooks. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* old 'recent rooms' chips were removed: wipe what is still saved on this phone */
  try { localStorage.removeItem('sprint_recent_v1'); } catch (e) {}

  /* ================= mic check ================= */
  try {
    var micBtn = $('#micTestBtn'), micMsg = $('#micTestMsg'), micMeter = $('#micMeter'), micBar = micMeter ? micMeter.querySelector('i') : null;
    var micStream = null, micCtx = null, micRaf = 0, micTimer = 0, micPeak = 0, micTesting = false;
    function micSetMsg(text, cls) {
      if (!micMsg) return;
      micMsg.textContent = text || '';
      micMsg.className = 'micTestMsg' + (cls ? ' ' + cls : '');
    }
    function micStop(finalMsg, cls) {
      micTesting = false;
      cancelAnimationFrame(micRaf);
      clearTimeout(micTimer);
      if (micStream) { micStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); micStream = null; }
      if (micCtx) { try { micCtx.close(); } catch (e) {} micCtx = null; }
      if (micMeter) micMeter.hidden = true;
      if (micBar) micBar.style.width = '0%';
      if (micBtn) { micBtn.disabled = false; micBtn.textContent = '🎤 Check mic'; }
      if (finalMsg) micSetMsg(finalMsg, cls);
    }
    if (micBtn) micBtn.addEventListener('click', async function () {
      if (micTesting) { micStop(micPeak > 3 ? 'Mic OK — level ' + Math.round(micPeak) + '%. You are ready to join.' : 'Mic stopped. No sound detected — check the mic or mute.', micPeak > 3 ? 'ok' : 'bad'); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        micSetMsg('Mic needs HTTPS or localhost.', 'bad');
        return;
      }
      micBtn.disabled = true;
      micBtn.textContent = 'Requesting mic…';
      micSetMsg('Allow microphone access…', '');
      try {
        micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (err) {
        micBtn.disabled = false;
        micBtn.textContent = '🎤 Check mic';
        micSetMsg(
          err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
            ? 'Mic blocked. Allow the microphone in browser settings, then try again.'
            : 'Could not open the mic. Check it is not used by another app.',
          'bad'
        );
        return;
      }
      micTesting = true; micPeak = 0;
      micBtn.disabled = false;
      micBtn.textContent = '⏹ Stop check';
      if (micMeter) micMeter.hidden = false;
      micSetMsg('Listening… speak near the mic.', '');
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('no audio context');
        micCtx = new AC();
        var src = micCtx.createMediaStreamSource(micStream);
        var an = micCtx.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        var data = new Uint8Array(an.fftSize);
        var tick = function () {
          if (!micTesting) return;
          an.getByteTimeDomainData(data);
          var sum = 0;
          for (var i = 0; i < data.length; i++) { var v = (data[i] - 128) / 128; sum += v * v; }
          var rms = Math.sqrt(sum / data.length);
          var pct = Math.min(100, Math.round(rms * 320));
          if (pct > micPeak) micPeak = pct;
          if (micBar) micBar.style.width = pct + '%';
          micRaf = requestAnimationFrame(tick);
        };
        tick();
      } catch (e) {
        micSetMsg('Mic is open, but level meter is unavailable on this browser.', 'ok');
      }
      clearTimeout(micTimer);
      micTimer = setTimeout(function () {
        micStop(micPeak > 3 ? 'Mic OK — level ' + Math.round(micPeak) + '%. You are ready to join.' : 'No sound detected. Move closer to the mic or unmute it, then check again.', micPeak > 3 ? 'ok' : 'bad');
      }, 9000);
    });
  } catch (e) {}

  /* ================= unread chat: title + aria sync ================= */
  try {
    var navChatBtn = $('#nC'), badge = $('#nCb'), chatSec = $('#chat');
    var baseTitle = document.title || 'Y-SprintCom';
    function syncUnread() {
      if (!badge) return;
      var txt = (badge.textContent || '').trim();
      var on = badge.classList.contains('on') && txt && txt !== '0';
      var n = txt === '9+' ? 9 : parseInt(txt, 10) || 0;
      if (navChatBtn) navChatBtn.setAttribute('aria-label', on ? 'Chat, ' + (n > 9 ? 'more than 9' : n) + ' unread messages' : 'Chat');
      var chatOpen = chatSec && chatSec.classList.contains('on');
      document.title = (on && !chatOpen) ? '(' + txt + ') ' + baseTitle : baseTitle;
    }
    if (badge && window.MutationObserver) {
      var mo = new MutationObserver(syncUnread);
      mo.observe(badge, { childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    }
    if (chatSec && window.MutationObserver) {
      new MutationObserver(syncUnread).observe(chatSec, { attributes: true, attributeFilter: ['class'] });
    }
    setInterval(syncUnread, 1000);
    syncUnread();
  } catch (e) {}

  try { localStorage.removeItem('sprint_chathead_v1'); } catch (e) {}

  /* ================= no-internet guide (Rider / Host steps) ================= */
  try {
    var NG = {
      rider: [
        ['Sumama sa hotspot / Wi-Fi ng host', 'I-connect ang phone mo sa <b>hotspot o Wi-Fi ng host</b> (itanong ang pangalan at password). Okay lang kahit \u201cConnected, no internet\u201d \u2014 kailangan lang na iisang network kayo. Kung tanungin ng phone kung lilipat sa mobile data, piliin ang <b>Stay connected</b>.'],
        ['Buksan ang link ng host', 'I-scan ang <b>QR</b> o i-type ang link na bigay ng host, halimbawa <code>https://192.168.43.1:3443</code>. Sa Android app, lalabas ang <b>Offline Mode</b> window kapag walang internet: ilagay ang password (kung wala pa, pindutin ang <b>Add</b> para gumawa).'],
        ['Tanggapin ang certificate warning', 'Kung may \u201cnot secure / certificate\u201d warning, i-tap ang <b>Advanced \u2192 Proceed</b>. Isang beses lang ito, at kailangan para gumana ang mic.'],
        ['I-allow ang Mic at Location', 'Pindutin ang <b>Allow</b> kapag hiningi ang microphone at location.'],
        ['Join voice', 'Ilagay ang pangalan mo at ang <b>parehong Room code</b> ng grupo, tapos <b>Join voice</b>. Diretso phone-to-phone ang boses, kaya mababa ang delay.'],
        ['Walang map? Radar view', 'Walang internet = walang map tiles, kaya <b>Radar view</b> ang lalabas. Gumagana pa rin ang GPS. Para bumalik online: <b>Back to Online</b> sa \ud83d\udce1 LAN sheet.']
      ],
      host: [
        ['Pumili ng isang host', 'Isang device lang ang magpapatakbo ng server: Android phone (Termux), laptop o Raspberry Pi. Ito rin ang gumagawa ng hotspot, o nakakabit sa parehong router ng mga rider.'],
        ['Ihanda ang server', 'Android (Termux): sa unang beses lang kailangan ng internet \u2014 <code>sh termux-setup.sh</code>. Sa susunod: <code>sh start-lan.sh</code> (walang internet). Laptop/PC: <code>npm run lan</code> sa Website folder.'],
        ['I-on ang hotspot', 'I-on ang Hotspot ng host at ipa-connect ang mga rider. Sa terminal, hanapin ang linyang <b>Riders: https://\u2026</b>.'],
        ['Ibigay ang link at Room code', 'Sa app, i-tap ang <b>\ud83d\udce1 LAN</b> sa taas ng room para makita ang link at QR. Ibigay ito, kasama ang Room code, sa lahat ng rider.'],
        ['Panatilihing gising ang host', 'Huwag i-lock o patayin ang host. I-off ang battery saver para tuloy ang server (Termux: <code>termux-wake-lock</code>).']
      ]
    };
    function ngOpen() {
      var old = document.getElementById('ngSheet');
      if (old) { old.remove(); return; }
      var o = document.createElement('div'); o.id = 'ngSheet'; o.className = 'ngOv';
      o.innerHTML = '<div class="ngBox" role="dialog" aria-modal="true" aria-label="No-internet guide">' +
        '<div class="ngHd"><b>\ud83d\udce1 Paano mag-connect kapag walang internet</b><button type="button" class="ngX" aria-label="Close">\u2715</button></div>' +
        '<p class="ngIn">Gumagana ang Y-SprintCom kahit walang data \u2014 gamit ang <b>hotspot/Wi-Fi</b> ng isang host. Piliin ang role mo:</p>' +
        '<div class="ngTabs" role="tablist"><button type="button" role="tab" data-t="rider" aria-selected="true">\ud83c\udfcd Rider</button><button type="button" role="tab" data-t="host" aria-selected="false">\ud83d\udda5 Host</button></div>' +
        '<ol class="ngSteps"></ol>' +
        '<p class="ngTip">\ud83d\udca1 Hindi makakonekta? I-check na <b>iisang hotspot</b> kayo, tama ang link (<b>https</b> at port <b>3443</b>), at natanggap ang certificate warning.</p></div>';
      document.body.appendChild(o);
      var list = o.querySelector('.ngSteps'), tabs = o.querySelectorAll('.ngTabs button');
      function paint(t) {
        list.innerHTML = '';
        NG[t].forEach(function (s) {
          var li = document.createElement('li'), b = document.createElement('b'), p = document.createElement('span');
          b.className = 't'; b.textContent = s[0]; p.innerHTML = s[1]; li.appendChild(b); li.appendChild(p); list.appendChild(li);
        });
        for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', tabs[i].getAttribute('data-t') === t ? 'true' : 'false');
      }
      for (var i = 0; i < tabs.length; i++) tabs[i].onclick = function () { paint(this.getAttribute('data-t')); };
      paint('rider');
      function close() { o.remove(); document.removeEventListener('keydown', esc); }
      function esc(e) { if (e.key === 'Escape') close(); }
      document.addEventListener('keydown', esc);
      o.onclick = function (e) { if (e.target === o) close(); };
      o.querySelector('.ngX').onclick = close;
    }
    window.sprintNoNetGuide = ngOpen;
    var lnv = document.getElementById('lnav');
    if (lnv && !document.getElementById('nNg')) {
      var nb = document.createElement('button'); nb.id = 'nNg'; nb.type = 'button';
      nb.innerHTML = '<span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4C7.7 4 3.8 5.7 1 8.5l2 2C5.3 8.2 8.5 6.8 12 6.8s6.7 1.4 9 3.7l2-2C20.2 5.7 16.3 4 12 4zm0 6c-2.7 0-5.2 1.1-7 2.9l2 2c1.3-1.3 3-2 5-2s3.7.7 5 2l2-2c-1.8-1.8-4.3-2.9-7-2.9zm0 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg></span>Offline';
      nb.onclick = ngOpen; lnv.appendChild(nb);
    }
  } catch (e) {}

  /* ================= banners: SW update + offline ================= */
  function ensureBanner(id, cls) {
    var b = document.getElementById(id);
    if (b) return b;
    b = document.createElement('div');
    b.id = id;
    b.className = 'enhBanner ' + (cls || '');
    b.setAttribute('role', 'status');
    b.hidden = true;
    document.body.appendChild(b);
    return b;
  }
  function showBanner(b, title, text, actions) {
    if (!b) return;
    b.textContent = '';
    var strong = document.createElement('b');
    strong.textContent = title;
    var span = document.createElement('span');
    span.textContent = text;
    b.appendChild(strong);
    b.appendChild(span);
    (actions || []).forEach(function (a) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = a.primary ? 'enhPrimary' : 'enhGhost';
      btn.textContent = a.label;
      btn.addEventListener('click', a.onClick);
      b.appendChild(btn);
    });
    b.hidden = false;
  }
  try {
    var swBanner = ensureBanner('swBanner', '');
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(function (reg) {
        function maybeShow() {
          if (reg.waiting && navigator.serviceWorker.controller && !sessionStorage.getItem('sprint_sw_dismissed')) {
            showBanner(swBanner, 'New version available', 'Tap Update to load the latest Y-SprintCom.', [
              {
                label: 'Update now', primary: true, onClick: function () {
                  try { if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
                  try { sessionStorage.setItem('sprint_sw_reload', '1'); } catch (e) {}
                  setTimeout(function () { location.reload(); }, 350);
                }
              },
              {
                label: 'Later', onClick: function () {
                  swBanner.hidden = true;
                  try { sessionStorage.setItem('sprint_sw_dismissed', '1'); } catch (e) {}
                }
              }
            ]);
          }
        }
        reg.addEventListener('updatefound', function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', function () {
            if (nw.state === 'installed') maybeShow();
          });
        });
        maybeShow();
        setInterval(function () { try { reg.update(); } catch (e) {} }, 30 * 60 * 1000);
      }).catch(function () {});
      var reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (reloading) return;
        reloading = true;
        try {
          if (sessionStorage.getItem('sprint_sw_reload') === '1') {
            sessionStorage.removeItem('sprint_sw_reload');
            location.reload();
          }
        } catch (e) {}
      });
    }
  } catch (e) {}
  try {
    var offBanner = ensureBanner('offBanner', 'offline');
    function syncOnline() {
      if (navigator.onLine) {
        offBanner.hidden = true;
        offBanner.textContent = '';
      } else {
        showBanner(offBanner, 'You are offline', 'Connection lost — Y-SprintCom will reconnect automatically. You can keep typing in chat.', []);
      }
    }
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    syncOnline();
  } catch (e) {}

  /* ================= empty states (peers / chat) ================= */
  try {
    function paintPeersEmpty() {
      var peers = $('#peers');
      if (!peers) return;
      var real = $$(':scope > *', peers).filter(function (c) { return !c.classList.contains('enh-empty'); });
      var mine = $('.enh-empty', peers);
      if (!real.length && !mine) {
        var d = document.createElement('div');
        d.className = 'enh-empty';
        var b = document.createElement('b');
        b.textContent = 'No riders yet';
        var s = document.createElement('span');
        s.textContent = 'You are in the room. Share your invite so others can join you.';
        d.appendChild(b); d.appendChild(s);
        peers.appendChild(d);
      } else if (real.length && mine) {
        mine.remove();
      }
    }
    var peersEl = $('#peers');
    if (peersEl && window.MutationObserver) {
      new MutationObserver(paintPeersEmpty).observe(peersEl, { childList: true });
      paintPeersEmpty();
    }
  } catch (e) {}

  /* ================= Escape closes open overlays ================= */
  try {
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var pairs = [
        ['#qrs', '#qx'],
        ['#apk', '#apx'],
        ['#cdlg', '#cdno'],
        ['#rdp', null]
      ];
      for (var i = 0; i < pairs.length; i++) {
        var box = $(pairs[i][0]);
        if (box && box.classList.contains('on')) {
          e.preventDefault();
          var btn = pairs[i][1] ? $(pairs[i][1]) : null;
          if (btn) btn.click(); else box.classList.remove('on');
          var room = $('#room');
          if (room && room.classList.contains('on')) {
            var t = $('#talk'); if (t) t.focus();
          } else {
            var jb = $('#joinBtn'); if (jb) jb.focus();
          }
          return;
        }
      }
    }, true);
  } catch (e) {}

  /* ================= button ripple ================= */
  try {
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('button,.btn,.lfb,.lfi,.rdrow,.mini') : null;
      if (!b || b.disabled) return;
      var cs = getComputedStyle(b);
      if (cs.position === 'static') b.style.position = 'relative';
      if (cs.overflow !== 'hidden' && !b.querySelector('b')) b.style.overflow = 'hidden';
      var rect = b.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var size = Math.max(rect.width, rect.height);
      var sp = document.createElement('span');
      sp.className = 'enhRipple';
      sp.style.width = sp.style.height = size + 'px';
      sp.style.left = (e.clientX - rect.left - size / 2) + 'px';
      sp.style.top = (e.clientY - rect.top - size / 2) + 'px';
      b.appendChild(sp);
      setTimeout(function () { sp.remove(); }, 620);
    }, { passive: true });
  } catch (e) {}
  /* ================= floating-window pickers (v1.0.8) =================
     Inside the chat-head window the page lives in an Android overlay window, where native pop-ups (select list,
     date/time picker, color picker) cannot open (no Activity window token). While html.fw is on, tapping one of
     them opens an in-page picker instead: list for <select>, calendar + time for datetime-local, palette for color. */
  try {
    var fwPick = null;
    function fwClose() { if (fwPick) { fwPick.remove(); fwPick = null; } }
    function fwShell(title, cls) {
      fwClose();
      var wrap = document.createElement('div');
      wrap.className = 'fwPick';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      var box = document.createElement('div');
      box.className = 'fwPickBox ' + (cls || '');
      var ttl = document.createElement('div');
      ttl.className = 'fwPickT';
      ttl.textContent = title;
      box.appendChild(ttl);
      wrap.appendChild(box);
      wrap.addEventListener('click', function (e) { if (e.target === wrap) fwClose(); });
      document.body.appendChild(wrap);
      fwPick = wrap;
      return box;
    }
    function fwTitle(el, def) {
      return el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute('placeholder') || def;
    }
    function fwSet(el, v) {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function fwBtn(txt, cls, fn) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = txt; if (cls) b.className = cls;
      b.addEventListener('click', fn);
      return b;
    }
    function fwActs(box, okFn, clearFn) {
      var a = document.createElement('div');
      a.className = 'fwPickA';
      if (clearFn) a.appendChild(fwBtn('Clear', '', clearFn));
      a.appendChild(fwBtn('Cancel', '', fwClose));
      a.appendChild(fwBtn('OK', 'pri', okFn));
      box.appendChild(a);
    }
    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    /* ---- <select> ---- */
    function fwOpenSelect(sel) {
      var box = fwShell(fwTitle(sel, 'Choose'));
      var list = document.createElement('div');
      list.className = 'fwPickL';
      list.setAttribute('role', 'listbox');
      var cur = null;
      Array.prototype.forEach.call(sel.options, function (o, i) {
        var b = fwBtn(o.textContent, i === sel.selectedIndex ? 'on' : '', function () {
          sel.selectedIndex = i;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          fwClose();
        });
        b.setAttribute('role', 'option');
        if (o.disabled) b.disabled = true;
        if (i === sel.selectedIndex) { b.setAttribute('aria-selected', 'true'); cur = b; }
        list.appendChild(b);
      });
      box.appendChild(list);
      if (cur) list.scrollTop = Math.max(0, cur.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2);
    }

    /* ---- <input type=datetime-local>: month calendar + hour / minute columns ---- */
    var MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    function fwOpenDT(inp) {
      var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(inp.value || '');
      var now = new Date();
      var sel = m ? { y: +m[1], mo: +m[2] - 1, d: +m[3], h: +m[4], mi: +m[5] }
                  : { y: now.getFullYear(), mo: now.getMonth(), d: now.getDate(), h: now.getHours(), mi: Math.ceil(now.getMinutes() / 5) * 5 % 60 };
      var view = { y: sel.y, mo: sel.mo };
      var min = inp.min ? new Date(inp.min) : null, max = inp.max ? new Date(inp.max) : null;
      var box = fwShell(fwTitle(inp, 'Date & time'), 'fwDT');
      var nav = document.createElement('div'); nav.className = 'fwNav';
      var lab = document.createElement('b');
      var grid = document.createElement('div'); grid.className = 'fwCal';
      var tm = document.createElement('div'); tm.className = 'fwTime';
      var hc = document.createElement('div'), mc = document.createElement('div');
      hc.className = mc.className = 'fwCol';
      function dis(y, mo, d) {
        var t = new Date(y, mo, d, 23, 59), t0 = new Date(y, mo, d, 0, 0);
        return (min && t < min) || (max && t0 > max);
      }
      function draw() {
        lab.textContent = MON[view.mo] + ' ' + view.y;
        grid.innerHTML = '';
        ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(function (d) { var s = document.createElement('i'); s.textContent = d; grid.appendChild(s); });
        var first = new Date(view.y, view.mo, 1).getDay(), days = new Date(view.y, view.mo + 1, 0).getDate();
        for (var i = 0; i < first; i++) grid.appendChild(document.createElement('span'));
        for (var d = 1; d <= days; d++) (function (d) {
          var on = sel.y === view.y && sel.mo === view.mo && sel.d === d;
          var td = now.getFullYear() === view.y && now.getMonth() === view.mo && now.getDate() === d;
          var b = fwBtn(String(d), (on ? 'on ' : '') + (td ? 'td' : ''), function () { sel.y = view.y; sel.mo = view.mo; sel.d = d; draw(); });
          if (dis(view.y, view.mo, d)) b.disabled = true;
          grid.appendChild(b);
        })(d);
      }
      function cols() {
        hc.innerHTML = ''; mc.innerHTML = '';
        var i, b;
        for (i = 0; i < 24; i++) (function (i) {
          b = fwBtn(pad2(i), i === sel.h ? 'on' : '', function () { sel.h = i; cols(); });
          hc.appendChild(b);
        })(i);
        var mins = []; for (i = 0; i < 60; i += 5) mins.push(i);
        if (mins.indexOf(sel.mi) < 0) { mins.push(sel.mi); mins.sort(function (a, b) { return a - b; }); }
        mins.forEach(function (i) { mc.appendChild(fwBtn(pad2(i), i === sel.mi ? 'on' : '', function () { sel.mi = i; cols(); })); });
        var a = hc.querySelector('.on'), c = mc.querySelector('.on');
        if (a) hc.scrollTop = Math.max(0, a.offsetTop - 60);
        if (c) mc.scrollTop = Math.max(0, c.offsetTop - 60);
      }
      nav.appendChild(fwBtn('‹', 'nv', function () { view.mo--; if (view.mo < 0) { view.mo = 11; view.y--; } draw(); }));
      nav.appendChild(lab);
      nav.appendChild(fwBtn('›', 'nv', function () { view.mo++; if (view.mo > 11) { view.mo = 0; view.y++; } draw(); }));
      box.appendChild(nav); box.appendChild(grid);
      var tl = document.createElement('div'); tl.className = 'fwTl'; tl.textContent = 'Time';
      tm.appendChild(tl); tm.appendChild(hc); tm.appendChild(mc); box.appendChild(tm);
      draw(); cols();
      fwActs(box, function () {
        fwSet(inp, sel.y + '-' + pad2(sel.mo + 1) + '-' + pad2(sel.d) + 'T' + pad2(sel.h) + ':' + pad2(sel.mi));
        fwClose();
      }, inp.required ? null : function () { fwSet(inp, ''); fwClose(); });
      var o = hc.querySelector('.on'); if (o) hc.scrollTop = Math.max(0, o.offsetTop - 60);
    }

    /* ---- <input type=color>: palette + hex ---- */
    var PAL = ['#e4002b', '#ff4d4d', '#ff7a00', '#ffb300', '#ffd400', '#9bd400', '#1f9d55', '#00a99d', '#00b8ff', '#2557ff',
               '#0033a0', '#041a6e', '#6a3df0', '#a43df0', '#ff3da0', '#ffffff', '#cfd6e6', '#8a94a8', '#4a5368', '#1b1f2b', '#000000'];
    function fwOpenColor(inp) {
      var cur = /^#[0-9a-f]{6}$/i.test(inp.value) ? inp.value.toLowerCase() : '#000000';
      var box = fwShell(fwTitle(inp, 'Color'), 'fwCP');
      var pv = document.createElement('div'); pv.className = 'fwPv'; pv.style.background = cur;
      var hex = document.createElement('input');
      hex.type = 'text'; hex.value = cur; hex.maxLength = 7; hex.spellcheck = false; hex.autocapitalize = 'off'; hex.className = 'fwHex';
      hex.setAttribute('aria-label', 'Hex color');
      var row = document.createElement('div'); row.className = 'fwHexRow'; row.appendChild(pv); row.appendChild(hex);
      var g = document.createElement('div'); g.className = 'fwSw';
      function setC(c) {
        cur = c.toLowerCase(); pv.style.background = cur; hex.value = cur;
        Array.prototype.forEach.call(g.children, function (b) { b.classList.toggle('on', b.dataset.c === cur); });
      }
      PAL.forEach(function (c) {
        var b = fwBtn('', c === cur ? 'on' : '', function () { setC(c); });
        b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', c);
        g.appendChild(b);
      });
      hex.addEventListener('input', function () {
        var v = hex.value.trim(); if (v[0] !== '#') v = '#' + v;
        if (/^#[0-9a-f]{6}$/i.test(v)) { cur = v.toLowerCase(); pv.style.background = cur; Array.prototype.forEach.call(g.children, function (b) { b.classList.toggle('on', b.dataset.c === cur); }); }
      });
      box.appendChild(row); box.appendChild(g);
      fwActs(box, function () { fwSet(inp, cur); fwClose(); });
    }

    /* ---- wiring ---- */
    function fwTarget(e) {
      if (!document.documentElement.classList.contains('fw')) return null;
      var s = e.target && e.target.closest ? e.target.closest('select,input') : null;
      if (!s || s.disabled || s.readOnly) return null;
      if (s.tagName === 'SELECT') return s.multiple ? null : s;
      return (s.type === 'datetime-local' || s.type === 'color') ? s : null;
    }
    function fwOpen(el) {
      if (el.tagName === 'SELECT') fwOpenSelect(el);
      else if (el.type === 'color') fwOpenColor(el);
      else fwOpenDT(el);
    }
    var fwT = null;
    document.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches[0];
      fwT = fwTarget(e) && t ? { x: t.clientX, y: t.clientY } : null;
    }, { capture: true, passive: true });
    document.addEventListener('touchend', function (e) {      // a tap (not a scroll): our picker, no native pop-up and no ghost click
      var s = fwTarget(e), t = e.changedTouches && e.changedTouches[0];
      if (!s || !fwT || !t || !e.cancelable) { fwT = null; return; }
      var moved = Math.abs(t.clientX - fwT.x) > 10 || Math.abs(t.clientY - fwT.y) > 10;
      fwT = null;
      if (moved) return;
      e.preventDefault();
      
      fwOpen(s);
    }, { capture: true, passive: false });
    function fwMouse(e) {
      var s = fwTarget(e);
      if (!s) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click') fwOpen(s);
    }
    document.addEventListener('mousedown', fwMouse, true);
    document.addEventListener('click', fwMouse, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && fwPick) { fwClose(); return; }
      var s = e.target;
      if (s && !fwPick && (e.key === 'Enter' || e.key === ' ') && fwTarget({ target: s })) { e.preventDefault(); fwOpen(s); }
    }, true);
    // leaving the floating window while a picker is open: close it
    new MutationObserver(function () { if (!document.documentElement.classList.contains('fw')) fwClose(); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  } catch (e) {}

  /* ================= premium glass: pointer spotlight on the lobby card ================= */
  try {
    var fine = window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches;
    var lite = document.documentElement.classList.contains('lite');
    var pgCard = document.querySelector('#join .card');
    if (fine && !lite && pgCard) {
      var pgRaf = 0, pgX = 50, pgY = -10;
      var pgPaint = function () {
        pgRaf = 0;
        pgCard.style.setProperty('--pgx', pgX.toFixed(2) + '%');
        pgCard.style.setProperty('--pgy', pgY.toFixed(2) + '%');
      };
      pgCard.addEventListener('pointermove', function (e) {
        var r = pgCard.getBoundingClientRect();
        if (!r.width || !r.height) return;
        pgX = ((e.clientX - r.left) / r.width) * 100;
        pgY = ((e.clientY - r.top) / r.height) * 100;
        if (!pgRaf) pgRaf = requestAnimationFrame(pgPaint);
      }, { passive: true });
      pgCard.addEventListener('pointerleave', function () {
        pgX = 50; pgY = -10;
        if (!pgRaf) pgRaf = requestAnimationFrame(pgPaint);
      }, { passive: true });
    }
  } catch (e) {}
})();

/* ================= rider accounts: login / register + admin queue ================= */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var TOK = 'sprint_acc';
  var me = null, accToken = '', cfg = null, mode = 'login', step = 1, built = false;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function say(t) {
    try { if (typeof window.toast === 'function') { window.toast(t); return; } } catch (e) {}
    try {
      var el = $('#toast');
      if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
      el.textContent = t; el.classList.add('on');
      clearTimeout(say.t); say.t = setTimeout(function () { el.classList.remove('on'); }, 2400);
    } catch (e) {}
  }
  function readTok() { try { return localStorage.getItem(TOK) || ''; } catch (e) { return ''; } }
  function writeTok(t) { try { t ? localStorage.setItem(TOK, t) : localStorage.removeItem(TOK); } catch (e) {} }
  function api(path, opts) {
    opts = opts || {};
    var headers = opts.headers || {};
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (opts.auth) headers.Authorization = 'Bearer ' + opts.auth;
    return fetch(path, {
      method: opts.method || 'GET', headers: headers, cache: 'no-store',
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; });
    });
  }

  /* ---------- account strip on the join card ---------- */
  /* the account card sits beside the avatar (Log in for guests, Log out when signed in); only if that row is missing it falls back to under the logo/title */
  function placeBar() {
    var bar = $('#accbar'), head = $('#jf .head'), mp = $('#join .me-prev');
    if (!bar) return;
    if (mp) {
      // the account card always sits to the right of the avatar: "Log out" when signed in, "Log in" when guest
      if (bar.parentNode !== mp) { var pv = $('#pv', mp); if (pv) pv.after(bar); else mp.appendChild(bar); }
      mp.classList.add('hasacc');
      mp.classList.toggle('isguest', !me);
      return;
    }
    if (head && head.nextElementSibling !== bar) head.after(bar);
  }
  (function watchBar() {
    var jf = $('#jf');
    if (!jf || !window.MutationObserver) return;
    var t = 0;
    new MutationObserver(function () { clearTimeout(t); t = setTimeout(placeBar, 0); }).observe(jf, { childList: true, subtree: true });
  })();
  function paintBar() {
    try { placeBar(); } catch (e) {}
    try { prefill(); } catch (e) {}
    try { window.dispatchEvent(new CustomEvent('ysacc:change')); } catch (e) {}
    var bar = $('#accbar');
    if (!bar) return;
    bar.hidden = false;
    if (me) {
      var initial = esc((me.nickname || me.name || '?').trim().slice(0, 1).toUpperCase());
      var badge = (me.status === 'verified' || me.status === 'auto') ? '<span class="accbadge">✓ VERIFIED</span>' : '';
      bar.innerHTML = '<div class="accwho"><span class="accav">' + initial + '</span><span class="acct"><b><span class="accnm">' +
        esc(me.nickname || me.name) + '</span>' + badge + '</b><small><span class="accrd">Rider </span>ID ' + esc(me.id) + '<span class="accmob"> · ' + esc(me.mobile) + '</span></small></span>' +
        '<button type="button" class="accout" id="accOut">Log out</button></div>';
      var out = $('#accOut');
      if (out) out.onclick = function () { logout(); };
    } else {
      bar.innerHTML = '<div class="accwho guest"><span class="acct"><b><span class="accnm">Guest</span></b><small>Not logged in</small></span>' +
        '<button type="button" class="accout accin" id="accOpen">Log in</button></div>';
      var open = $('#accOpen');
      if (open) open.onclick = function () { openAuth('login'); };
    }
  }
  function prefill() {
    var el = $('#nm');
    if (!el) return;
    if (me) {
      // logged in: the account name is copied in at once and the box is locked
      var want = String(me.nickname || me.name || '').trim().slice(0, 16);
      if (want && el.value !== want) {
        el.value = want;
        try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
      }
      el.disabled = true; el.title = 'Name comes from your rider account';
      el.dataset.accLock = '1';
    } else if (el.dataset.accLock) {
      el.disabled = false; el.removeAttribute('title'); delete el.dataset.accLock;
    }
  }
  function logout() {
    var t = accToken || readTok();
    if (t) { try { api('/accounts/logout', { method: 'POST', auth: t }); } catch (e) {} }
    accToken = ''; me = null; writeTok(''); paintBar(); say('Logged out');
  }

  /* ---------- overlay ---------- */
  function build() {
    if (built) return;
    built = true;
    var d = document.createElement('div');
    d.id = 'accov';
    d.hidden = true;
    d.innerHTML = '<div class="acard" role="dialog" aria-modal="true" aria-labelledby="accTitle">' +
      '<div class="aswitch"><div class="aseg" role="tablist" aria-label="Account">' +
      '<button type="button" role="tab" data-m="login" aria-selected="true">Log in</button>' +
      '<button type="button" role="tab" data-m="reg" aria-selected="false">Register</button></div>' +
      '<button type="button" class="aclose" aria-label="Close">×</button></div>' +
      '<div class="abody">' +
      '<section class="apane" data-p="login">' +
      '<div class="ahead"><h2 id="accTitle">Welcome back, rider</h2><p>Log in to prefill your rider name and show your verified badge on the road.</p></div>' +
      '<div class="anote" id="accNote">Checking account settings…</div>' +
      '<div class="af"><label for="alMobile">Mobile number</label><div class="ain"><input id="alMobile" type="tel" inputmode="numeric" autocomplete="tel" placeholder="09XX XXX XXXX" maxlength="16"></div></div>' +
      '<div class="af"><label for="alPass">Password</label><div class="ain"><input id="alPass" type="password" autocomplete="current-password" placeholder="Your password" maxlength="64"><button type="button" class="eye" id="alEye">Show</button></div></div>' +
      '<div class="aerr" id="alErr" role="alert"></div>' +
      '<button type="button" class="abtn" id="alGo">Log in</button>' +
      '<div class="acenter">New here? <button type="button" class="alink" data-go="reg">Create a rider account</button></div>' +
      '<div class="acenter"><button type="button" class="alink" id="accGuest">Continue as guest</button></div>' +
      '</section>' +
      '<section class="apane" data-p="reg" hidden>' +
      '<div class="ahead"><h2>Create rider account</h2><p>Optional. You can always join as a guest without an account.</p></div>' +
      '<div class="anote" id="accReqNote">Checking approval settings…</div>' +
      '<div class="aprog"><i class="on"></i><i></i><i></i><span id="accStepN">1/3</span></div>' +
      '<div data-step="1">' +
      '<div class="af"><label for="arName">Full name</label><input id="arName" maxlength="40" autocomplete="name" placeholder="e.g. Marco Reyes" autocapitalize="words"></div>' +
      '<div class="a2"><div class="af"><label for="arNick">Nickname</label><input id="arNick" maxlength="24" autocomplete="nickname" placeholder="e.g. Marco"></div>' +
      '<div class="af"><label for="arMobile">Mobile number</label><input id="arMobile" type="tel" inputmode="numeric" autocomplete="tel" placeholder="09XX XXX XXXX" maxlength="16"></div></div>' +
      '<div class="a2"><div class="af"><label for="arPass">Password</label><div class="ain"><input id="arPass" type="password" autocomplete="new-password" placeholder="8+ characters" maxlength="64"><button type="button" class="eye" id="arEye">Show</button></div></div>' +
      '<div class="af"><label for="arPass2">Confirm password</label><input id="arPass2" type="password" autocomplete="new-password" placeholder="Repeat password" maxlength="64"></div></div>' +
      '<div class="aerr" id="arErr1" role="alert"></div>' +
      '<button type="button" class="abtn" data-next="2">Continue</button>' +
      '<div class="acenter"><button type="button" class="alink" data-go="login">Already have an account? Log in</button></div>' +
      '</div>' +
      '<div data-step="2" hidden>' +
      '<div class="a2"><div class="af"><label for="arChapter">Chapter / club</label><input id="arChapter" maxlength="40" placeholder="e.g. Cavite Riders"></div>' +
      '<div class="af"><label for="arBike">Bike</label><input id="arBike" maxlength="40" placeholder="e.g. Yamaha NMAX"></div></div>' +
      '<div class="a2"><div class="af"><label for="arPlate">Plate no.</label><input id="arPlate" maxlength="16" autocapitalize="characters" placeholder="ABC 1234"></div>' +
      '<div class="af"><label for="arExp">Years riding</label><input id="arExp" inputmode="numeric" maxlength="20" placeholder="e.g. 5"></div></div>' +
      '<div class="af"><label for="arBlood">Blood type</label><select id="arBlood"><option value="">Prefer not to say</option><option>A+</option><option>A-</option><option>B+</option><option>B-</option><option>AB+</option><option>AB-</option><option>O+</option><option>O-</option></select></div>' +
      '<div class="aerr" id="arErr2" role="alert"></div>' +
      '<div class="arow"><button type="button" class="abtn ghost" data-back="1">Back</button><button type="button" class="abtn" data-next="3">Continue</button></div>' +
      '</div>' +
      '<div data-step="3" hidden>' +
      '<div class="a2"><div class="af"><label for="arEcName">Emergency contact</label><input id="arEcName" maxlength="40" placeholder="Contact name"></div>' +
      '<div class="af"><label for="arEcMobile">Contact number</label><input id="arEcMobile" type="tel" inputmode="numeric" maxlength="16" placeholder="09XX XXX XXXX"></div></div>' +
      '<label class="achk"><input type="checkbox" id="arAlerts" checked> Share my emergency contact with the admin when I send an SOS.</label>' +
      '<p class="hint" style="margin:0 0 10px;color:var(--tx2);font-size:11.5px;line-height:1.45">Your number is never shown publicly. You can join rooms as a guest anytime.</p>' +
      '<div class="aerr" id="arErr3" role="alert"></div>' +
      '<div class="arow"><button type="button" class="abtn ghost" data-back="2">Back</button><button type="button" class="abtn" id="arGo">Create account</button></div>' +
      '</div>' +
      '</section>' +
      '<section class="apane" data-p="done" hidden></section>' +
      '</div></div>';
    document.body.appendChild(d);

    d.addEventListener('click', function (e) {
      if (e.target === d) closeAuth();
      var close = e.target.closest('.aclose');
      if (close) closeAuth();
      var seg = e.target.closest('[data-m]');
      if (seg) setMode(seg.getAttribute('data-m'));
      var go = e.target.closest('[data-go]');
      if (go) setMode(go.getAttribute('data-go'));
      var nx = e.target.closest('[data-next]');
      if (nx) nextStep(+nx.getAttribute('data-next'));
      var bk = e.target.closest('[data-back]');
      if (bk) nextStep(+bk.getAttribute('data-back'));
      if (e.target.closest('#accGuest')) closeAuth();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !d.hidden) closeAuth();
    });

    toggleEye($('#alEye'), $('#alPass'));
    toggleEye($('#arEye'), $('#arPass'));
    $('#alGo').onclick = doLogin;
    $('#arGo').onclick = doRegister;
    $('#alPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
    $('#alMobile').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); $('#alPass').focus(); } });
  }

  function toggleEye(btn, input) {
    if (!btn || !input) return;
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  }

  function setMode(m) {
    mode = m === 'reg' ? 'reg' : 'login';
    var card = $('#accov .acard');
    if (!card) return;
    card.querySelectorAll('.aseg button').forEach(function (b) {
      var on = b.getAttribute('data-m') === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    card.querySelectorAll('.apane').forEach(function (p) {
      p.hidden = p.getAttribute('data-p') !== mode;
    });
    if (mode === 'reg') setStep(1);
    var f = mode === 'reg' ? $('#arName') : $('#alMobile');
    setTimeout(function () { try { f && f.focus({ preventScroll: true }); } catch (e) {} }, 300);
  }

  function setStep(n) {
    step = Math.max(1, Math.min(3, n));
    var root = $('#accov .apane[data-p="reg"]');
    if (!root) return;
    root.querySelectorAll('[data-step]').forEach(function (s) {
      s.hidden = +s.getAttribute('data-step') !== step;
    });
    root.querySelectorAll('.aprog i').forEach(function (bar, i) {
      bar.classList.toggle('on', i < step);
    });
    var lbl = $('#accStepN');
    if (lbl) lbl.textContent = step + '/3';
    var focus = root.querySelector('[data-step="' + step + '"] input');
    if (focus) setTimeout(function () { try { focus.focus({ preventScroll: true }); } catch (e) {} }, 120);
  }

  function nextStep(n) {
    if (n === 2) {
      var err = $('#arErr1'); err.textContent = '';
      var name = $('#arName').value.trim(), mobile = $('#arMobile').value.replace(/\D/g, '');
      var pw = $('#arPass').value, pw2 = $('#arPass2').value;
      if (name.length < 2) { err.textContent = 'Enter your full name.'; $('#arName').focus(); return; }
      if (mobile.length < 10) { err.textContent = 'Enter a valid mobile number (e.g. 0917 123 4567).'; $('#arMobile').focus(); return; }
      if (pw.length < 8) { err.textContent = 'Use at least 8 characters for your password.'; $('#arPass').focus(); return; }
      if (pw !== pw2) { err.textContent = 'Passwords do not match.'; $('#arPass2').focus(); return; }
    }
    setStep(n);
  }

  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Please wait…'; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  }

  function doLogin() {
    var err = $('#alErr'), btn = $('#alGo');
    err.textContent = '';
    var mobile = $('#alMobile').value.replace(/\s+/g, ''), pw = $('#alPass').value;
    if (!mobile || !pw) { err.textContent = 'Enter your mobile number and password.'; return; }
    busy(btn, true, 'Signing in…');
    api('/accounts/login', { method: 'POST', body: { mobile: mobile, password: pw } }).then(function (r) {
      busy(btn, false);
      var d = r.data || {};
      if (d.ok) {
        accToken = d.token; me = d.rider; writeTok(accToken);
        paintBar(); prefill(); say('Welcome back, ' + (me.nickname || me.name) + '!');
        closeAuth();
        return;
      }
      if (d.err === 'pending') err.textContent = 'Your account is still waiting for admin approval. You can join as a guest for now.';
      else if (d.err === 'rejected') err.textContent = 'This account was rejected. Contact the admin or register again with another number.';
      else if (d.err === 'credentials') err.textContent = 'Wrong mobile number or password.';
      else if (d.err === 'slow' || r.status === 429) err.textContent = 'Too many attempts. Wait a minute and try again.';
      else err.textContent = 'Could not log in. Check your connection and try again.';
    }).catch(function () {
      busy(btn, false); err.textContent = 'No connection. Try again.';
    });
  }

  function doRegister() {
    var err = $('#arErr3'), btn = $('#arGo');
    err.textContent = '';
    var body = {
      name: $('#arName').value.trim(), nickname: $('#arNick').value.trim(),
      mobile: $('#arMobile').value.replace(/\s+/g, ''), password: $('#arPass').value,
      chapter: $('#arChapter').value.trim(), bike: $('#arBike').value.trim(), plate: $('#arPlate').value.trim(),
      exp: $('#arExp').value.trim(), blood: $('#arBlood').value, ecName: $('#arEcName').value.trim(),
      ecMobile: $('#arEcMobile').value.replace(/\s+/g, ''), alerts: $('#arAlerts').checked
    };
    if (!$('#arName').value.trim() || $('#arPass').value.length < 8) { setStep(1); nextStep(2); return; }
    busy(btn, true, 'Creating…');
    api('/accounts/register', { method: 'POST', body: body }).then(function (r) {
      busy(btn, false);
      var d = r.data || {};
      if (d.ok) {
        if (d.token) {
          accToken = d.token; me = d.rider; writeTok(accToken);
          paintBar(); prefill();
        }
        try { showDone(d.rider, d.status === 'pending'); } catch (e) { try { console.error(e); } catch (x) {} }
        try { window.dispatchEvent(new CustomEvent('ysacc:registered', { detail: d })); } catch (e) {}
        return;
      }
      if (d.err === 'mobile_taken') err.textContent = 'That number already has an account. Log in instead.';
      else if (d.err === 'mobile') err.textContent = 'Enter a valid PH mobile number.';
      else if (d.err === 'password') err.textContent = 'Password must be 8–64 characters.';
      else if (d.err === 'name') err.textContent = 'Enter your full name.';
      else if (d.err === 'slow' || r.status === 429) err.textContent = 'Too many attempts. Wait a minute and try again.';
      else err.textContent = 'Could not create the account. Try again.';
    }).catch(function () {
      busy(btn, false); err.textContent = 'No connection. Try again.';
    });
  }

  function showDone(rider, pending) {
    var pane = $('#accov .apane[data-p="done"]');
    if (!pane) return;
    pane.innerHTML = '<div class="adone"><div class="aic' + (pending ? ' warn' : '') + '">' + (pending ? '⏳' : '✅') + '</div>' +
      '<h2>' + (pending ? 'Account received!' : 'You are verified!') + '</h2>' +
      '<p>' + (pending ? 'Your rider account is now in the admin approval queue. You can still join rooms as a guest while you wait.' : 'Your account is active. Your rider name is prefilled on the join screen.') + '</p>' +
      '<div class="aid"><small>Y-SprintCom Rider ID</small><b>' + esc(rider.name) + '</b><span class="am">' + esc(rider.id) + ' · ' + esc(rider.mobile) + '</span><span class="ast">' + (pending ? 'Pending' : 'Verified') + '</span></div>' +
      '<button type="button" class="abtn" id="accDoneClose">' + (pending ? 'Join as guest' : 'Start riding') + '</button>' +
      (pending ? '<div class="acenter" style="margin-top:9px">You can close this and check back after the admin approves it.</div>' : '') +
      '</div>';
    Array.prototype.forEach.call(document.querySelectorAll('#accov .apane'), function (p) { p.hidden = p.getAttribute('data-p') !== 'done'; });
    var seg = $('#accov .aseg');
    if (seg) seg.style.visibility = 'hidden';
    var b = $('#accDoneClose');
    if (b) b.onclick = closeAuth;
  }

  function loadCfg() {
    api('/accounts/config').then(function (r) {
      if (r.data && r.data.ok) { cfg = r.data; paintNote(); }
    }).catch(function () { paintNote(); });
  }
  function paintNote() {
    var req = !cfg || cfg.requireApproval !== false;
    var loginNote = $('#accNote'), regNote = $('#accReqNote');
    if (loginNote) loginNote.innerHTML = req
      ? '<span aria-hidden="true">🛡️</span><span><b>Admin approval is ON.</b> New accounts can log in after the admin approves them.</span>'
      : '<span aria-hidden="true">⚡</span><span><b>Auto-approval is ON.</b> New accounts are verified instantly.</span>';
    if (regNote) regNote.innerHTML = req
      ? '<span aria-hidden="true">🛡️</span><span><b>Admin approval required.</b> You can join as a guest while waiting.</span>'
      : '<span aria-hidden="true">⚡</span><span><b>Instant verification.</b> Your account is approved right away.</span>';
  }

  function openAuth(m) {
    build();
    var d = $('#accov');
    d.hidden = false;
    document.documentElement.classList.add('acc-lock');
    trackViewport(true);
    var seg = d.querySelector('.aseg');
    if (seg) seg.style.visibility = '';
    d.querySelectorAll('.aerr').forEach(function (e) { e.textContent = ''; });
    setMode(m || 'login');
    loadCfg();
  }
  function closeAuth() {
    var d = $('#accov');
    if (!d) return;
    d.hidden = true;
    document.documentElement.classList.remove('acc-lock');
    trackViewport(false);
  }

  /* Keep the auth overlay glued to the *visual* viewport so the iOS keyboard
     doesn't pan/jump the page (that was the blinking). */
  var vvOn = false, vvRaf = 0;
  function vvApply() {
    vvRaf = 0;
    var d = $('#accov'), vv = window.visualViewport;
    if (!d || d.hidden || !vv) return;
    var h = Math.round(vv.height), t = Math.round(vv.offsetTop);
    if (d._h !== h) { d._h = h; d.style.setProperty('--accvh', h + 'px'); }
    if (d._t !== t) { d._t = t; d.style.setProperty('--accvt', t + 'px'); }
    var kb = (window.innerHeight - h) > 120;
    if (d._kb !== kb) { d._kb = kb; d.classList.toggle('kb', kb); }
    if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
  }
  function vvQueue() { if (!vvRaf) vvRaf = requestAnimationFrame(vvApply); }
  function trackViewport(on) {
    var vv = window.visualViewport, d = $('#accov');
    if (!vv || on === vvOn) { if (on) vvApply(); return; }
    vvOn = on;
    var fn = on ? 'addEventListener' : 'removeEventListener';
    vv[fn]('resize', vvQueue); vv[fn]('scroll', vvQueue);
    if (on) vvApply();
    else if (d) { d._h = d._t = d._kb = undefined; d.classList.remove('kb'); d.style.removeProperty('--accvh'); d.style.removeProperty('--accvt'); }
  }

  function restore() {
    paintBar();
    var t = readTok();
    if (!t) return;
    accToken = t;
    api('/accounts/me', { auth: t }).then(function (r) {
      if (r.data && r.data.ok) { me = r.data.rider; paintBar(); prefill(); }
      else { accToken = ''; writeTok(''); paintBar(); }
    }).catch(function () { paintBar(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', restore);
  else restore();

  /* small public API so the rider profile can show / sync the account */
  window.ysAcc = {
    me: function () { return me; },
    verified: function () { return !!me && (me.status === 'verified' || me.status === 'auto'); },
    login: function () { openAuth('login'); },
    // re-read the account from the server (picks up an admin approval) -> Promise<rider|null>
    sync: function () {
      var t = accToken || readTok();
      if (!t) return Promise.resolve(null);
      return api('/accounts/me', { auth: t }).then(function (r) {
        if (r.data && r.data.ok) { me = r.data.rider; accToken = t; paintBar(); return me; }
        if (r.status === 200 || r.status === 401) { accToken = ''; me = null; writeTok(''); paintBar(); }
        return null;
      }).catch(function () { return undefined; });   // undefined = offline, keep what we have
    }
  };

  /* ================= admin: rider account management ================= */
  window.axAccounts = function (host, getH, canManage) {
    if (!host) return;
    var manage = canManage !== false;
    var h = typeof getH === 'function' ? getH() : getH;
    var DATA = { items: [], stats: {}, requireApproval: true };
    var filter = 'all', q = '';

    host.innerHTML = '<h4 style="margin-top:6px">🪪 Rider accounts</h4>' +
      '<p style="color:var(--tx2);font-size:12.5px;margin:0 0 10px">Approve, reject and manage rider accounts. Guests can still join without one.</p>' +
      '<div class="accToggle"><div class="txt"><b>Require admin approval</b><small id="accReqDesc">Checking…</small></div><div class="accSw on" id="accReqSw" role="switch" tabindex="0" aria-checked="true"></div></div>' +
      '<div class="accStat">' +
      '<div><small>Total</small><b id="accSTotal">–</b></div>' +
      '<div class="pend"><small>Pending</small><b id="accSPending">–</b></div>' +
      '<div class="ver"><small>Verified</small><b id="accSVerified">–</b></div>' +
      '<div><small>Rejected</small><b id="accSRejected">–</b></div></div>' +
      '<div id="accBulk"></div>' +
      '<input class="accSearch" id="accSearch" type="search" placeholder="Search name, ID, number, chapter, plate…" autocomplete="off">' +
      '<div class="accTabs" id="accTabs"><button type="button" data-f="all" class="on">All</button><button type="button" data-f="pending">Pending</button><button type="button" data-f="verified">Verified</button><button type="button" data-f="auto">Auto</button><button type="button" data-f="rejected">Rejected</button></div>' +
      '<div id="accList"><div class="accEmpty">Loading accounts…</div></div>';

    var list = $('#accList', host), tabs = $('#accTabs', host), sw = $('#accReqSw', host), desc = $('#accReqDesc', host);
    if (!manage) { var tgl = host.querySelector('.accToggle'); if (tgl) tgl.style.display = 'none'; }

    function load() {
      list.innerHTML = '<div class="accEmpty">Loading accounts…</div>';
      api('/admin/accounts', { auth: h }).then(function (r) {
        if (r.status === 403) { list.innerHTML = '<div class="accEmpty"><b>🔒</b>Admin session expired. Close the dashboard and log in again.</div>'; return; }
        if (!r.data || !r.data.ok) { list.innerHTML = '<div class="accEmpty"><b>⚠️</b>Could not load accounts.</div>'; return; }
        DATA = r.data;
        paint();
      }).catch(function () {
        list.innerHTML = '<div class="accEmpty"><b>⚠️</b>No connection. Check your network and try again.</div>';
      });
    }

    function paint() {
      var s = DATA.stats || {};
      $('#accSTotal', host).textContent = s.total || 0;
      $('#accSPending', host).textContent = s.pending || 0;
      $('#accSVerified', host).textContent = (s.verified || 0) + (s.auto || 0);
      $('#accSRejected', host).textContent = s.rejected || 0;
      var req = !!DATA.requireApproval;
      sw.classList.toggle('on', req);
      sw.setAttribute('aria-checked', req ? 'true' : 'false');
      desc.textContent = req ? 'New riders stay Pending until you approve them.' : 'Auto-approval is ON — new riders are verified instantly.';

      var bulk = $('#accBulk', host);
      var pending = DATA.items.filter(function (a) { return a.status === 'pending'; }).length;
      bulk.innerHTML = (manage && pending) ? '<div class="accBulk"><span><b>' + pending + '</b> rider' + (pending === 1 ? '' : 's') + ' waiting for review</span><button type="button" id="accApproveAll">Approve all</button></div>' : (pending ? '<div class="accBulk"><span><b>' + pending + '</b> rider' + (pending === 1 ? '' : 's') + ' waiting for review</span></div>' : '');
      var all = $('#accApproveAll', host);
      if (all) all.onclick = function () {
        all.disabled = true; all.textContent = 'Approving…';
        api('/admin/accounts/decide', { method: 'POST', auth: h, body: { h: h, action: 'approveAll' } }).then(function (r) {
          if (r.data && r.data.ok) { say('Approved ' + (r.data.approved || 0) + ' rider' + (r.data.approved === 1 ? '' : 's')); load(); }
          else { all.disabled = false; all.textContent = 'Approve all'; say('Could not approve accounts'); }
        }).catch(function () { all.disabled = false; all.textContent = 'Approve all'; say('No connection'); });
      };

      var items = DATA.items.filter(function (a) {
        if (filter !== 'all' && a.status !== filter) return false;
        if (!q) return true;
        return ((a.name || '') + ' ' + (a.id || '') + ' ' + (a.mobile || '') + ' ' + (a.chapter || '') + ' ' + (a.plate || '') + ' ' + (a.bike || '')).toLowerCase().indexOf(q) >= 0;
      });
      if (!items.length) {
        list.innerHTML = '<div class="accEmpty"><b>🪪</b>' + (q || filter !== 'all' ? 'No accounts match this filter.' : 'No rider accounts yet. They will appear here after someone registers.') + '</div>';
        return;
      }
      list.innerHTML = items.map(row).join('');
    }

    function row(a) {
      var initial = esc((a.name || '?').trim().slice(0, 1).toUpperCase());
      var pill = '<span class="accPill ' + esc(a.status) + '">' + esc(a.status) + '</span>';
      var meta = [a.id, a.mobile, a.chapter, a.plate, a.bike, a.since ? 'Since ' + a.since : ''].filter(Boolean)
        .map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('');
      var acts = '';
      if (manage) {
        var okd = a.status === 'verified' || a.status === 'auto';
        if (!okd) acts += '<button type="button" class="ok" data-act="approve" data-id="' + esc(a.id) + '">Approve</button>';
        if (!okd && a.status !== 'rejected') acts += '<button type="button" class="no" data-act="reject" data-id="' + esc(a.id) + '">Reject</button>';
        if (okd) acts += '<button type="button" data-act="pending" data-id="' + esc(a.id) + '">Revoke approval</button>';
        else if (a.status !== 'pending') acts += '<button type="button" data-act="pending" data-id="' + esc(a.id) + '">Pending</button>';
        acts += '<button type="button" class="del" data-act="delete" data-id="' + esc(a.id) + '">Remove</button>';
      }
      return '<div class="accRow"><div class="accTop"><span class="accAva">' + initial + '</span>' +
        '<span class="accName"><b>' + esc(a.name) + '</b><small>' + esc(a.name) + ' · ' + esc(a.id) + '</small></span>' + pill + '</div>' +
        '<div class="accMeta">' + meta + '</div><div class="accActs">' + acts + '</div></div>';
    }

    list.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var act = b.getAttribute('data-act'), id = b.getAttribute('data-id');
      if (act === 'delete' && !confirm('Remove rider account ' + id + ' permanently?')) return;
      b.disabled = true;
      api('/admin/accounts/decide', { method: 'POST', auth: h, body: { h: h, id: id, action: act } }).then(function (r) {
        if (r.data && r.data.ok) {
          var msg = act === 'approve' ? 'Rider approved' : act === 'reject' ? 'Rider rejected' : act === 'delete' ? 'Account removed' : 'Set back to pending';
          say(msg); load();
        } else { b.disabled = false; say('Action failed. Try again.'); }
      }).catch(function () { b.disabled = false; say('No connection'); });
    });

    tabs.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-f]');
      if (!b) return;
      filter = b.getAttribute('data-f');
      tabs.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      paint();
    });

    var search = $('#accSearch', host);
    var timer = 0;
    search.addEventListener('input', function () {
      clearTimeout(timer); timer = setTimeout(function () { q = search.value.trim().toLowerCase(); paint(); }, 120);
    });

    function setReq(next) {
      sw.classList.toggle('on', next);
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      api('/admin/accounts/settings', { method: 'POST', auth: h, body: { h: h, requireApproval: next } }).then(function (r) {
        if (r.data && r.data.ok) {
          DATA.requireApproval = !!r.data.requireApproval;
          if (r.data.autoApproved) say('Approval OFF — ' + r.data.autoApproved + ' pending rider' + (r.data.autoApproved === 1 ? '' : 's') + ' auto-approved');
          else say(DATA.requireApproval ? 'Admin approval is ON' : 'Admin approval is OFF');
          load();
        } else { sw.classList.toggle('on', !next); sw.setAttribute('aria-checked', !next ? 'true' : 'false'); say('Could not save the setting'); }
      }).catch(function () { sw.classList.toggle('on', !next); sw.setAttribute('aria-checked', !next ? 'true' : 'false'); say('No connection'); });
    }
    sw.addEventListener('click', function () { setReq(!sw.classList.contains('on')); });
    sw.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setReq(!sw.classList.contains('on')); } });

    load();
  };
})();

/* typing mode: toggled while a text field has focus (see enhance.css) */
(function () {
  var root = document.documentElement, t = 0;
  function isField(el) {
    if (!el || !el.tagName) return false;
    var n = el.tagName;
    if (n === 'TEXTAREA' || n === 'SELECT') return true;
    if (n !== 'INPUT') return false;
    return !/^(checkbox|radio|range|color|button|submit|file)$/i.test(el.type || 'text');
  }
  document.addEventListener('focusin', function (e) {
    if (!isField(e.target)) return;
    clearTimeout(t); root.classList.add('typing');
  }, true);
  document.addEventListener('focusout', function () {
    clearTimeout(t);
    t = setTimeout(function () { if (!isField(document.activeElement)) root.classList.remove('typing'); }, 250);
  }, true);
})();

/* outlined labels: the label sits on the textbox border (join card) */
(function () {
  var root = document.documentElement;
  function sample() {
    try {
      var body = getComputedStyle(document.body).backgroundColor;
      var nm = document.getElementById('nm'), cs = nm && getComputedStyle(nm);
      var c = cs && cs.backgroundColor, bi = cs && cs.backgroundImage;
      if (bi && bi.indexOf('gradient') > -1) { var m = bi.match(/rgba?\([^)]+\)/); if (m) c = m[0]; }
      if (!c || /rgba\([^)]*,\s*0\)$/.test(c) || c === 'transparent') c = body;
      root.style.setProperty('--olt', body);
      root.style.setProperty('--olb', c);
    } catch (e) {}
  }
  function mk(host, text) {
    if (!host || host.querySelector(':scope > .olt')) return;
    var s = document.createElement('span');
    s.className = 'olt'; s.setAttribute('aria-hidden', 'true'); s.textContent = text;
    host.appendChild(s);
  }
  function init() {
    var jf = document.getElementById('jf'); if (!jf) return;
    var nrow = jf.querySelector('.nrow'), rmrow = jf.querySelector('.rmrow');
    var nmw = nrow && nrow.querySelector('.nmw');
    if (nmw) mk(nmw, 'Rider name');
    if (nrow) { nrow.classList.add('olh'); mk(nrow, 'No.'); }
    if (rmrow) { rmrow.classList.add('olh'); mk(rmrow, 'Room code'); }
    root.classList.add('ol-on');
    sample();
    new MutationObserver(sample).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-skin'] });
    setTimeout(sample, 600);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 0); });
  else setTimeout(init, 0);
})();
