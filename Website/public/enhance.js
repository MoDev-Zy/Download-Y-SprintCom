/* Y-SprintCom enhancements (deferred, separate cached file).
   Features: recent rooms quick-rejoin, mic check with live level,
   unread-chat title/aria sync, service-worker update notice,
   offline/online banner, empty states, Escape-to-close overlays.
   Defensive: every feature is isolated — a failure in one never
   breaks voice, map, chat or the Android WebView hooks. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* ================= recent rooms ================= */
  var RECENT_KEY = 'sprint_recent_v1', RECENT_MAX = 5;
  function recentLoad() {
    try {
      var v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(v) ? v.filter(function (x) { return x && x.room; }).slice(0, RECENT_MAX) : [];
    } catch (e) { return []; }
  }
  function recentSave(entry) {
    try {
      var list = recentLoad().filter(function (x) {
        return !(x.room === entry.room && x.tag === entry.tag && (x.name || '') === entry.name);
      });
      list.unshift(entry);
      list = list.slice(0, RECENT_MAX);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
      recentRender();
      return list;
    } catch (e) { return []; }
  }
  function recentFormValues() {
    var rm = $('#rm'), nm = $('#nm'), tg = $('#tg');
    if (!rm) return null;
    var room = rm.value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!room) return null;
    return {
      room: room,
      name: nm ? nm.value.trim().slice(0, 16) : '',
      tag: tg ? tg.value : '',
      ts: Date.now()
    };
  }
  function recentRender() {
    var wrap = $('#recentWrap');
    if (!wrap) return;
    var list = recentLoad();
    wrap.textContent = '';
    if (!list.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    var label = document.createElement('span');
    label.className = 'recentLabel';
    label.textContent = 'Recent';
    wrap.appendChild(label);
    list.forEach(function (entry) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'recentChip';
      chip.setAttribute('aria-label', 'Fill room ' + entry.room + (entry.name ? ' as ' + entry.name : '') + ' and join');
      var top = document.createElement('span');
      top.textContent = entry.room;
      chip.appendChild(top);
      var subText = [entry.tag ? '#' + entry.tag : '', entry.name || ''].filter(Boolean).join(' ');
      if (subText) {
        var small = document.createElement('small');
        small.textContent = subText;
        chip.appendChild(small);
      }
      chip.addEventListener('click', function () {
        var rm = $('#rm'), nm = $('#nm'), tg = $('#tg');
        if (nm && entry.name) { nm.value = entry.name; nm.dispatchEvent(new Event('input', { bubbles: true })); nm.dispatchEvent(new Event('change', { bubbles: true })); }
        if (tg && entry.tag && /^\d{4}$/.test(entry.tag)) { tg.value = entry.tag; tg.dispatchEvent(new Event('change', { bubbles: true })); }
        if (rm) { rm.value = entry.room; rm.dispatchEvent(new Event('input', { bubbles: true })); rm.dispatchEvent(new Event('change', { bubbles: true })); }
        var jb = $('#joinBtn');
        if (jb) jb.focus({ preventScroll: false });
        else if (rm) rm.focus();
      });
      wrap.appendChild(chip);
    });
    var clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'recentClear';
    clear.textContent = 'Clear';
    clear.setAttribute('aria-label', 'Clear recent rooms');
    clear.addEventListener('click', function () {
      try { localStorage.removeItem(RECENT_KEY); } catch (e) {}
      recentRender();
    });
    wrap.appendChild(clear);
  }
  try {
    var form = $('#jf');
    if (form) form.addEventListener('submit', function () {
      var v = recentFormValues();
      if (v) recentSave(v);
    });
    recentRender();
    var joinSec = $('#join');
    if (joinSec && window.MutationObserver) {
      new MutationObserver(function () { recentRender(); }).observe(joinSec, { attributes: true, attributeFilter: ['class'] });
    }
  } catch (e) {}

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
})();
