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
})();
