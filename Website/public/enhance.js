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
  /* ================= floating-window select picker (v1.0.7) =================
     Inside the chat-head window the page lives in an Android overlay window, where the native <select> popup
     cannot open (no Activity window token). While html.fw is on, tapping a <select> opens this in-page list instead. */
  try {
    var fwPick = null;
    function fwClose() { if (fwPick) { fwPick.remove(); fwPick = null; } }
    function fwOpen(sel) {
      fwClose();
      var wrap = document.createElement('div');
      wrap.className = 'fwPick';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      var box = document.createElement('div');
      box.className = 'fwPickBox';
      var ttl = document.createElement('div');
      ttl.className = 'fwPickT';
      ttl.textContent = sel.getAttribute('aria-label') || (sel.labels && sel.labels[0] && sel.labels[0].textContent) || 'Choose';
      var list = document.createElement('div');
      list.className = 'fwPickL';
      list.setAttribute('role', 'listbox');
      var cur = null;
      Array.prototype.forEach.call(sel.options, function (o, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'option');
        b.textContent = o.textContent;
        if (o.disabled) b.disabled = true;
        if (i === sel.selectedIndex) { b.className = 'on'; b.setAttribute('aria-selected', 'true'); cur = b; }
        b.addEventListener('click', function () {
          sel.selectedIndex = i;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          fwClose();
        });
        list.appendChild(b);
      });
      box.appendChild(ttl); box.appendChild(list);
      wrap.appendChild(box);
      wrap.addEventListener('click', function (e) { if (e.target === wrap) fwClose(); });
      document.body.appendChild(wrap);
      fwPick = wrap;
      if (cur) list.scrollTop = Math.max(0, cur.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2);
    }
    function fwSel(e) {
      var s = e.target && e.target.closest ? e.target.closest('select') : null;
      if (!s || s.disabled || s.multiple || !document.documentElement.classList.contains('fw')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click' || e.type === 'pointerup') fwOpen(s);
    }
    // block the native popup (mousedown/touchstart) and open our own on click
    document.addEventListener('mousedown', fwSel, true);
    var fwT = null;
    function fwSelOf(e) {
      var s = e.target && e.target.closest ? e.target.closest('select') : null;
      return s && !s.disabled && !s.multiple && document.documentElement.classList.contains('fw') ? s : null;
    }
    document.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches[0];
      fwT = fwSelOf(e) && t ? { x: t.clientX, y: t.clientY } : null;
    }, { capture: true, passive: true });
    document.addEventListener('touchend', function (e) {      // a tap (not a scroll) on a select: our list, and no native popup / ghost click
      var s = fwSelOf(e), t = e.changedTouches && e.changedTouches[0];
      if (!s || !fwT || !t || !e.cancelable) { fwT = null; return; }
      var moved = Math.abs(t.clientX - fwT.x) > 10 || Math.abs(t.clientY - fwT.y) > 10;
      fwT = null;
      if (moved) return;
      e.preventDefault();
      fwOpen(s);
    }, { capture: true, passive: false });
    document.addEventListener('click', fwSel, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && fwPick) { fwClose(); return; }
      var s = e.target;
      if (s && s.tagName === 'SELECT' && document.documentElement.classList.contains('fw') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fwOpen(s); }
    }, true);
    // leaving the floating window while the list is open: close it
    new MutationObserver(function () { if (!document.documentElement.classList.contains('fw')) fwClose(); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  } catch (e) {}
})();
