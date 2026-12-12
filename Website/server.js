// Y-SprintCom - zero-dependency signaling + static server (Node 16+)
//
// Stability design
//  * A rider's slot survives network blips: it is only released after GRACE ms with no sign of life
//    (any /events, /poll, /send or /ping request), or immediately on an explicit /leave.
//  * Every event for a rider gets a sequence number and is kept in a short queue, so a client that
//    reconnects with ?since=<last seq> is replayed whatever it missed - nobody sees join/leave flicker
//    and no WebRTC offer/answer/candidate is ever lost.
//  * Two transports: SSE (preferred) and long-polling (fallback for proxies that buffer/kill streams).
//  * Client->server messages go through /send with per-client counters (idempotent, safe to retry).
//  * /ping lets the client measure server round-trip time in real time and notice a restarted server.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), zlib = require('zlib');
const PUB = path.join(__dirname, 'public');
const MAX_PER_ROOM = Math.max(2, +process.env.MAX_PER_ROOM || 60);   // riders per room (override with MAX_PER_ROOM=...)
const GRACE = +process.env.GRACE_MS || 180000;   // weak signal / tunnels: a silent rider keeps their slot for 3 min (explicit /leave still frees it at once)
const RACE_SECONDS = Math.min(300, Math.max(8, +process.env.RACE_SECONDS || 35));   // length of the Racing Na! race itself (after the 9 s intro): 35 s, 3 laps   // how long a silent rider keeps their slot
const HB = 8000;                                // SSE heartbeat event interval
const POLL_WAIT = 15000;                        // long-poll hold time
const QMAX = 500, QTTL = 300000;                // replay queue limits per rider
const MAX_ROOMS = Math.max(1, +process.env.MAX_ROOMS || 500);        // hard cap on simultaneous rooms
const TRUST_PROXY = process.env.TRUST_PROXY === '1';                 // set TRUST_PROXY=1 behind Render/Railway/Cloudflare so rate limits use the real rider IP
const DATA = process.env.DATA_DIR || __dirname;                      // point DATA_DIR at a persistent volume so club/site/admin data survive redeploys
try { fs.mkdirSync(DATA, { recursive: true }); } catch {}
const ipOf = req => { if (TRUST_PROXY) { const x = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (x) return x.slice(0, 64); } return req.socket.remoteAddress || '?'; };
const rooms = new Map();                        // room -> Map(id -> member)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };

const J = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const sse = (res, ev, d) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`); } catch {} };
const readJSON = (req, res, max, cb) => {
  let b = '', dead = false;
  req.on('data', c => { b += c; if (b.length > max && !dead) { dead = true; req.destroy(); } });
  req.on('end', () => { if (dead) return; let m; try { m = JSON.parse(b || '{}'); } catch { res.writeHead(400); return res.end(); } cb(m || {}); });
};
const clean = (s, n) => String(s == null ? '' : s).slice(0, n);

// ---------- site customization (admin) + free wheel ----------
const NEWS_FILE = path.join(DATA, 'news.json');
const SITE_FILE = path.join(DATA, 'site.json'), CLUB_FILE = path.join(DATA, 'club-data.json'), wheels = new Map(), races = new Map(), spects = new Map();   // spects: room -> Map(riderId -> { c: prize claimed, at: ms when that win became official })
const shuf = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };   // Fisher-Yates with a crypto RNG
let CLUB = { members: [], rides: [], sos: [] };
try { const d = JSON.parse(fs.readFileSync(CLUB_FILE, 'utf8')); CLUB = { members: Array.isArray(d.members)?d.members:[], rides: Array.isArray(d.rides)?d.rides:[], sos: Array.isArray(d.sos)?d.sos:[] }; } catch {}
function saveClub(){ try { fs.writeFileSync(CLUB_FILE, JSON.stringify(CLUB, null, 2)); } catch(e){ console.error('club data save failed:', e.message); } }
// ---------- Tuning results (v1.8): every finished Tuning race is saved here so riders can see the Results list + Ranking ----------
// Times come from the simulator that runs in the rider's browser, so they are sanity-checked (plausible range, not absurdly faster than stock) but not cryptographically verified.
const TUNE_FILE = path.join(DATA, 'tune-results.json'), TUNE_MAX = 2000, TUNE_PER = 25, TUNE_DISTS = [100, 201, 402, 1000];
let TUNE = [];
const tuneClean = (a) => (Array.isArray(a) ? a : []).filter(e => e && typeof e === 'object' && e.id && e.uid && TUNE_DISTS.includes(+e.dist) && isFinite(+e.time)).slice(0, TUNE_MAX);
try { TUNE = tuneClean(JSON.parse(fs.readFileSync(TUNE_FILE, 'utf8'))); } catch {}
let tuneTimer = null;
const flushTune = () => { clearTimeout(tuneTimer); tuneTimer = null; try { const tmp = TUNE_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(TUNE)); fs.renameSync(tmp, TUNE_FILE); } catch (e) { console.error('tuning results save failed:', e.message); } };
const saveTune = () => { if (!tuneTimer) tuneTimer = setTimeout(flushTune, 1500); };
const tuneUid = new Map();   // uid -> public id (the uid itself is a private token and is never sent to other riders)
const tuneU = uid => { let u = tuneUid.get(uid); if (!u) { u = crypto.createHash('sha256').update('tune:' + uid).digest('hex').slice(0, 10); tuneUid.set(uid, u); } return u; };
const tnum = (v, lo, hi) => { v = +v; return isFinite(v) && v >= lo && v <= hi ? v : null; };
const tstr = (v, n) => clean(v, n).replace(/[\u0000-\u001f<>]/g, '').trim();
const tkey = (v, n) => { v = clean(v, n); return /^[A-Za-z0-9_.\-]+$/.test(v) ? v : ''; };
function tuneSetup(m) {
  m = m && typeof m === 'object' ? m : {}; const t = m.t && typeof m.t === 'object' ? m.t : {};
  const s = { a: tnum(m.a, 5, 40), b: tnum(m.b, 5, 40), cs: tnum(m.cs, 300, 4000), ks: tnum(m.ks, 300, 4000), pul: tkey(m.pul, 10), pA: tnum(m.pA, 8, 25), pL: tnum(m.pL, 2, 3.2), pH: tnum(m.pH, 0.6, 1.1), gear: tkey(m.gear, 10), gr: tnum(m.gr, 1.5, 5), exh: ['stock', 'slip', 'full'].includes(m.exh) ? m.exh : 'stock', rider: tnum(m.rider, 40, 150), obr: tnum(m.obr, 0, 150) || 0, box: tnum(m.box, 0, 30) || 0, road: tkey(m.road, 12), roadC: tnum(m.roadC, 0, 35), roadF: tnum(m.roadF, 50, 5000), env: tkey(m.env, 8), wnd: tkey(m.wnd, 8) };
  if (s.a == null || s.b == null || s.cs == null || s.ks == null || s.rider == null || !s.pul || !s.gear) return null;
  s.t = { fly: tstr(t.fly, 40), pul: tstr(t.pul, 50), gear: tstr(t.gear, 50), cs: tstr(t.cs, 30), ks: tstr(t.ks, 30), exh: tstr(t.exh, 50), road: tstr(t.road, 50), env: tstr(t.env, 50) };
  return s;
}
const tuneCat = e => e.bike + '|' + e.dist + '|' + (e.mode || 'auto');
const tunePub = (e, me) => ({ id: e.id, u: tuneU(e.uid), name: e.name, t: e.t, bike: e.bike, dist: e.dist, mode: e.mode || 'auto', time: e.time, st: e.st, v: e.v, res: e.res, rn: e.rn, rt: e.rt, s: e.s, me: !!me && e.uid === me });
function tuneRank(e) {   // position of this rider among all riders for the same bike / distance / mode (best time per rider)
  const best = new Map(); TUNE.forEach(x => { if (tuneCat(x) !== tuneCat(e)) return; const b = best.get(x.uid); if (b == null || x.time < b) best.set(x.uid, x.time); });
  const mine = best.get(e.uid); let rank = 1; best.forEach(t => { if (t < mine) rank++; }); return { rank, total: best.size };
}
const tuneHits = new Map(), tuneLimit = key => { const n = Date.now(), a = (tuneHits.get(key) || []).filter(t => n - t < 60000); a.push(n); tuneHits.set(key, a); if (tuneHits.size > 5000) tuneHits.clear(); return a.length > 12; };

function clubClean(list, kind){ if(!Array.isArray(list)) return []; return list.slice(0, kind==='members'?3000:1000).map(x=>({ id: clean(x.id || crypto.randomUUID(), 64), name: clean(x.name,80), role: clean(x.role,40), motorcycle: clean(x.motorcycle,80), phone: clean(x.phone,40), status: clean(x.status,20)||(kind==='members'?'Active':'Planned'), title: clean(x.title,100), destination: clean(x.destination,180), date: clean(x.date,40), leader: clean(x.leader,80), notes: clean(x.notes,500), startedAt: clean(x.startedAt,40), endedAt: clean(x.endedAt,40), createdAt: clean(x.createdAt,40)||new Date().toISOString() })); }
// ---------- notifications: admin posts (ride schedule / announcements / developer updates) ----------
let NEWS = []; try { const d = JSON.parse(fs.readFileSync(NEWS_FILE, 'utf8')); if (Array.isArray(d)) NEWS = d; } catch {}
const saveNews = () => { try { fs.writeFileSync(NEWS_FILE, JSON.stringify(NEWS)); } catch (e) { console.error('news save failed:', e.message); } };
const NEWS_TYPES = ['ride', 'post', 'dev'];
let SITE = {}; try { SITE = JSON.parse(fs.readFileSync(SITE_FILE, 'utf8')); } catch {}
// default look = Soft Minimal. Applied once per data folder (flag file) so an older saved theme is replaced; admins can still change it afterwards.
const SKIN_FLAG = path.join(DATA, '.skin-soft-default');
if (!fs.existsSync(SKIN_FLAG)) { SITE.skin = 'soft'; try { fs.writeFileSync(SITE_FILE, JSON.stringify(SITE)); fs.writeFileSync(SKIN_FLAG, '1'); } catch {} }
if (!SITE.skin) SITE.skin = 'soft';
// ---------- Under Maintenance / Update notice (Admin -> Maint tab) ----------
// mode 'maint'  = riders cannot join; the login card shows UNDER MAINTENANCE instead of the join form.
// mode 'update' = riders can still join; a "new update" banner is shown (and pushed to riders already inside).
const MAINT_FILE = path.join(DATA, 'maint.json');
const MAINT_DEF = { on: false, mode: 'maint', title: 'UNDER MAINTENANCE', message: 'Inaayos pa namin ang app para mas maganda ang takbo. Babalik kami agad!', eta: '', until: '', contactUrl: '', contactLabel: '', kick: true, version: '', changes: '', updatedAt: '', by: '' };
const maintClean = (c, strict) => {
  c = c || {};
  const url = clean(c.contactUrl, 300).trim(), until = clean(c.until, 40).trim();
  return {
    on: !!c.on, mode: c.mode === 'update' ? 'update' : 'maint',
    title: clean(c.title, 60).trim() || (c.mode === 'update' ? 'MAY BAGONG UPDATE' : MAINT_DEF.title), message: clean(c.message, 400).trim(),
    eta: clean(c.eta, 60).trim(), until: until && Number.isFinite(Date.parse(until)) ? new Date(until).toISOString() : '',
    contactUrl: /^(https?:\/\/|mailto:|tel:)/i.test(url) ? url : '', contactLabel: clean(c.contactLabel, 40).trim(),
    kick: c.kick !== false, version: clean(c.version, 30).trim(), changes: clean(c.changes, 800).trim(),
    updatedAt: clean(c.updatedAt, 40), by: clean(c.by, 24)
  };
};
let MAINT = { ...MAINT_DEF }; try { MAINT = maintClean(JSON.parse(fs.readFileSync(MAINT_FILE, 'utf8'))); } catch {}
const maintLive = () => MAINT.on && !(MAINT.until && Date.parse(MAINT.until) <= Date.now());   // "until" passed = switches itself off
const maintBlocks = () => maintLive() && MAINT.mode === 'maint';
const maintView = () => ({ on: maintLive(), mode: MAINT.mode, title: MAINT.title, message: MAINT.message, eta: MAINT.eta, until: MAINT.until, contactUrl: MAINT.contactUrl, contactLabel: MAINT.contactLabel, version: MAINT.version, changes: MAINT.changes, updatedAt: MAINT.updatedAt });
const saveMaint = () => { try { fs.writeFileSync(MAINT_FILE, JSON.stringify(MAINT, null, 2)); return true; } catch (e) { console.error('maintenance save failed:', e.message); return false; } };
const HEX = /^#[0-9a-f]{6}$/i, FONTS = ['Atkinson Hyperlegible', 'Inter', 'Lexend', 'Poppins', 'Nunito', 'Roboto', 'Montserrat', 'DM Sans', 'Fira Sans', 'Anton', 'Archivo Black', 'Lora', 'system'];
const SKINS = ['night', 'daylight', 'glass', 'track', 'sunset', 'forest', 'pop', 'gold', 'ocean', 'minimal', 'minidark', 'soft', 'ultra', 'pulse'];   // ready-made themes the admin can pick in Admin -> Look
const num = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; };
const cleanSite = c => { c = c || {}; return { name: clean(c.name, 30).trim() || 'Y-SprintCom', tag: clean(c.tag, 80).trim(), c1: HEX.test(c.c1) ? c.c1 : '#0b3dd6', c2: HEX.test(c.c2) ? c.c2 : '#e4102d', mode: c.mode === 'light' || c.mode === 'dark' ? c.mode : '', font: FONTS.includes(c.font) ? c.font : FONTS[0], ui: num(c.ui, 80, 130, 80), w: num(c.w, 360, 1000, 360), rad: num(c.rad, 0, 32, 0), anim: c.anim !== false, stripe: c.stripe !== false, road: c.road !== false, bg: c.bg === 'flat' ? 'flat' : 'aurora', skin: SKINS.includes(c.skin) ? c.skin : '' }; };
// ---------- shared FM / music (admin controls, the whole room listens) ----------
// Admin = anyone who sends the correct password hash (sha256 of the password) in the Authorization header.
// There is NO default password: set RADIO_HASH=<sha256 hex> (run `npm run hash -- "your password"`), or the admin stays disabled.
// The "Change password" form inside the Admin panel saves to admin.json, which then wins over RADIO_HASH.
// Music search uses the YouTube Data API: set YT_API_KEY (free key from Google Cloud, "YouTube Data API v3").
const ADMIN_FILE = path.join(DATA, 'admin.json');
const ADMIN_RECOVERY_FILE = path.join(DATA, 'admin-recovery.json');
const HEXHASH = /^[0-9a-f]{64}$/i;
let RADIO_HASH = (process.env.RADIO_HASH || '').toLowerCase(); if (!/^[0-9a-f]{64}$/.test(RADIO_HASH)) RADIO_HASH = '';
let ADMIN_RECOVERY_HASH = '';
try { const saved = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8')).h; if (HEXHASH.test(saved || '')) RADIO_HASH = saved.toLowerCase(); } catch {}
try { const saved = JSON.parse(fs.readFileSync(ADMIN_RECOVERY_FILE, 'utf8')).h; if (HEXHASH.test(saved || '')) ADMIN_RECOVERY_HASH = saved.toLowerCase(); } catch {}
const YT_KEY = process.env.YT_API_KEY || '';
const hdrH = req => { const a = String(req.headers.authorization || ''); return /^Bearer /i.test(a) ? a.slice(7).trim().slice(0, 128) : ''; };   // admin hash travels in a header, never in the URL
let ACTOR = '';   // name of the moderator behind the current request (shown in the activity log); '' = the admin
const okHash = h => { ACTOR = ''; return !!RADIO_HASH && typeof h === 'string' && h.length === RADIO_HASH.length && crypto.timingSafeEqual(Buffer.from(h.toLowerCase()), Buffer.from(RADIO_HASH)); };

// ---------- moderators: the admin picks exactly what each moderator can access ----------
// Each moderator has their own password (stored as sha256, like the admin one) and a list of permissions.
// Only the admin can add / edit / remove moderators or change passwords.
const PERMS = {
  'live.view':   ['Monitor', 'View live rooms and riders'],
  'live.kick':   ['Monitor', 'Disconnect riders'],
  'live.room':   ['Monitor', 'Close rooms and clear room chat'],
  'broadcast':   ['Messaging', 'Send broadcasts to riders'],
  'posts':       ['Messaging', 'Post and delete announcements'],
  'radio':       ['Messaging', 'Control FM and music'],
  'rooms':       ['Rooms', 'Create rooms, set passwords, lock and manage rooms'],
  'club.view':   ['Club', 'View club members, rides and SOS'],
  'club.edit':   ['Club', 'Edit club members, rides and SOS'],
  'accounts.view':   ['Riders', 'View rider accounts and approval queue'],
  'accounts.manage': ['Riders', 'Approve, reject and remove rider accounts'],
  'backup':      ['Club', 'Download and restore backups'],
  'logs.view':   ['Website', 'View the activity log'],
  'logs.clear':  ['Website', 'Clear the activity log'],
  'site':        ['Website', 'Change the website look'],
  'maint':       ['Website', 'Turn Under Maintenance / Update notice on or off']
};
const MODS_FILE = path.join(DATA, 'moderators.json');
let MODS = []; try { const d = JSON.parse(fs.readFileSync(MODS_FILE, 'utf8')); if (Array.isArray(d)) MODS = d.filter(m => m && HEXHASH.test(m.h || '')); } catch {}
const saveMods = () => { try { fs.writeFileSync(MODS_FILE, JSON.stringify(MODS, null, 2), { mode: 0o600 }); return true; } catch (e) { console.error('moderators save failed:', e.message); return false; } };
const modOf = h => { if (typeof h !== 'string' || h.length !== 64) return null; let f = null; const hb = Buffer.from(h.toLowerCase()); for (const m of MODS) { if (crypto.timingSafeEqual(hb, Buffer.from(m.h.toLowerCase())) && m.active && !f) f = m; } return f; };
const authOf = h => { if (okHash(h)) return { role: 'admin', name: 'Admin', perms: Object.keys(PERMS) }; const m = modOf(h); return m ? { role: 'mod', name: m.name, perms: (m.perms || []).filter(x => PERMS[x]), rooms: Array.isArray(m.rooms) ? m.rooms : [] } : null; };
const can = (h, perm) => { const a = authOf(h); if (!a) return false; if (a.role === 'admin') return true; if (a.perms.includes(perm)) { ACTOR = a.name; return true; } return false; };
const denied = (res, h) => J(res, 403, { err: authOf(h) ? 'perm' : 'auth' });
// ---------- moderator per room: a moderator with a room list can only act on those rooms (empty list = all rooms, like before) ----------
const cleanModRooms = v => [...new Set((Array.isArray(v) ? v : []).map(roomName).filter(Boolean))].slice(0, 100);
const roomsOf = h => { const keep = ACTOR; const a = authOf(h); ACTOR = keep; if (!a || a.role === 'admin') return null; return a.rooms && a.rooms.length ? a.rooms : null; };   // null = every room
const inScope = (h, rn) => { const sc = roomsOf(h); return !sc || sc.includes(roomName(rn)); };
const scopeErr = res => J(res, 403, { err: 'room_scope' });
const VID = /^[\w-]{11}$/;
function cleanRadio(s) {
  if (!s || typeof s !== 'object') return null;
  const mode = s.mode === 'fm' || s.mode === 'yt' ? s.mode : 'off';
  const out = { mode, name: '', url: '', vid: '', title: '', ch: '', playing: false, pos: 0, q: [], qi: -1 };
  if (mode === 'off') return out;
  out.playing = !!s.playing;
  if (mode === 'fm') {
    const url = clean(s.url, 300);
    if (!/^https:\/\//i.test(url)) return null;
    out.url = url; out.name = clean(s.name, 60) || 'FM';
  } else {
    if (!VID.test(String(s.vid || ''))) return null;
    out.vid = s.vid; out.title = clean(s.title, 120); out.ch = clean(s.ch, 80);
    out.pos = Number.isFinite(+s.pos) ? Math.min(Math.max(+s.pos, 0), 86400) : 0;
    out.q = (Array.isArray(s.q) ? s.q : []).slice(0, 25).filter(t => t && VID.test(String(t.vid || ''))).map(t => ({ vid: t.vid, title: clean(t.title, 120), ch: clean(t.ch, 80) }));
    out.qi = Number.isInteger(s.qi) && s.qi >= 0 && s.qi < out.q.length ? s.qi : -1;
  }
  return out;
}
// what a rider should apply right now (position moves forward while it plays)
const radioView = r => !r.radio ? null : { ...r.radio.s, v: r.radio.v, pos: r.radio.s.mode === 'yt' && r.radio.s.playing ? r.radio.s.pos + (Date.now() - r.radio.ts) / 1000 : r.radio.s.pos };
const unent = t => String(t).replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  e = e.toLowerCase(); if (e === 'amp') return '&'; if (e === 'lt') return '<'; if (e === 'gt') return '>'; if (e === 'quot') return '"'; if (e === 'apos') return "'";
  const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(c); } catch { return ''; }
});
function getJSON(url, cb) {
  const rq = https.get(url, { headers: { 'User-Agent': 'sprint-intercom' } }, res => {
    let b = ''; res.setEncoding('utf8'); res.on('data', c => { b += c; if (b.length > 2e6) rq.destroy(); });
    res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} cb(res.statusCode, j); });
  });
  rq.setTimeout(8000, () => rq.destroy());
  rq.on('error', () => cb(0, null));
}
// ---------- group chat: text + pictures + files, history kept per room (also while the room is empty, 24 h) ----------
const chats = new Map();                          // room -> { msgs, files: Map(fileId -> {name,type,img,buf}), bytes, n, last }
const CH_MAX = 300, CH_BYTES = 40e6, CH_FILE = 2.2e6, CH_TTL = 24 * 3600e3;
const chatOf = room => { let c = chats.get(room); if (!c) { c = { msgs: [], files: new Map(), bytes: 0, n: 0, last: Date.now() }; chats.set(room, c); } c.last = Date.now(); return c; };
const chatDel = (c, m) => { if (m.file) { const f = c.files.get(m.file.id); if (f) { c.bytes -= f.buf.length; c.files.delete(m.file.id); } } };
const MAGIC = { 'image/jpeg': b => b[0] === 0xFF && b[1] === 0xD8, 'image/png': b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47,
  'image/gif': b => b.slice(0, 4).toString() === 'GIF8', 'image/webp': b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' };
const badHits = new Map();
const badLimit = ip => { const n = Date.now(), a = (badHits.get(ip) || []).filter(t => n - t < 60000); a.push(n); badHits.set(ip, a); return a.length > 8; };

// ---------- Event attendance + memories (v1.8.55): riders check in when they arrive at a club event and can add photos that stay as history ----------
// Kept in event-memories.json (+ event-photos/ for the images). Only riders really inside the room can check in, look or upload; only checked-in riders can add photos.
const EVM_FILE = path.join(DATA, 'event-memories.json'), EVM_DIR = path.join(DATA, 'event-photos');
const EVM_PHOTO_MAX = 1.8e6, EVM_PER_EVENT = 80, EVM_EVENTS = 60, EVM_ATT_MAX = 300, EVM_UP_PER_10MIN = 15;
let EVM = {}; try { const d = JSON.parse(fs.readFileSync(EVM_FILE, 'utf8')); if (d && typeof d === 'object' && !Array.isArray(d)) EVM = d; } catch {}
let evmLast = '', evmTimer = null;
const saveEvm = () => { clearTimeout(evmTimer); evmTimer = setTimeout(() => { try { const s = JSON.stringify(EVM); if (s === evmLast) return; fs.writeFileSync(EVM_FILE + '.tmp', s, { mode: 0o600 }); fs.renameSync(EVM_FILE + '.tmp', EVM_FILE); evmLast = s; } catch (e) { console.error('event memories save failed:', e.message); } }, 800); evmTimer.unref && evmTimer.unref(); };
const evmPhotoPath = pid => path.join(EVM_DIR, pid + '.img');
const evmDelPhoto = pid => { try { fs.unlinkSync(evmPhotoPath(pid)); } catch {} };
const evmUp = new Map();   // rider name+room -> upload times (rate limit)
const evmSlow = key => { const n = Date.now(), a = (evmUp.get(key) || []).filter(t => n - t < 600000); a.push(n); evmUp.set(key, a); return a.length > EVM_UP_PER_10MIN; };
const evmRoom = rn => EVM[rn] || (EVM[rn] = {});
function evmEvent(rn, ev) {   // find or create the memory record of one event (metadata is sanitized, never trusted)
  const id = tkey(ev && ev.id, 40); if (!id) return null;
  const R = evmRoom(rn); let e = R[id];
  if (!e) {
    const ids = Object.keys(R);
    if (ids.length >= EVM_EVENTS) { const old = ids.sort((a, b) => (R[a].date || '').localeCompare(R[b].date || ''))[0]; (R[old].photos || []).forEach(x => evmDelPhoto(x.id)); delete R[old]; }
    const lat = Number.isFinite(+ev.lat) && Math.abs(+ev.lat) <= 90 ? +ev.lat : null, lng = Number.isFinite(+ev.lng) && Math.abs(+ev.lng) <= 180 ? +ev.lng : null;
    e = R[id] = { id, title: tstr(ev.title, 60) || 'Event', place: tstr(ev.place, 80), date: tstr(ev.date, 20), end: tstr(ev.end, 8), lat: lat != null && lng != null ? lat : null, lng: lat != null && lng != null ? lng : null, by: tstr(ev.byN, 24), att: [], photos: [], created: Date.now() };
  }
  return e;
}
const evmView = e => ({ id: e.id, title: e.title, place: e.place, date: e.date, end: e.end, lat: e.lat, lng: e.lng, by: e.by, att: e.att.map(a => ({ n: a.n, t: a.t })), photos: e.photos.map(x => ({ id: x.id, n: x.n, t: x.t })) });
const sosHits = new Map();                        // SOS rate limit: per IP and per rider (default 3 per 10 min)
function sosLimit(ip, id, max) { max = max || 3; const n = Date.now(); let hit = false; for (const k of [ip, id]) { const a = (sosHits.get(k) || []).filter(t => n - t < 600000); if (a.length >= max) hit = true; else a.push(n); sosHits.set(k, a); } if (sosHits.size > 5000) sosHits.clear(); return hit; }
const ytCache = new Map(), ytHits = new Map();   // search cache (saves API quota) and a tiny per-ip rate limit
function ytLimit(ip) { const n = Date.now(), a = (ytHits.get(ip) || []).filter(t => n - t < 60000); a.push(n); ytHits.set(ip, a); return a.length > 20; }

// ---------- room settings: password, lock, rider limit, welcome message (managed by admin / moderators) ----------
// A room that has a password needs it BEFORE a rider can enter. The rider's browser sends sha256(ROOM + "\n" + password), never the plain text.
const ROOMS_FILE = path.join(DATA, 'rooms.json');
const ROOMCFG = new Map();
const roomName = v => clean(v, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
const DAY_MS = 86400000, MAX_EXP_DAYS = 3650;
const expTime = c => { const t = c && c.expiresAt ? Date.parse(c.expiresAt) : NaN; return Number.isFinite(t) ? t : 0; };
const roomExpired = c => { const t = expTime(c); return !!t && Date.now() >= t; };
const expDaysLeft = c => { const t = expTime(c); return t ? Math.max(0, Math.ceil((t - Date.now()) / DAY_MS)) : 0; };
const cleanExpDays = v => Math.max(0, Math.min(MAX_EXP_DAYS, Math.floor(+v) || 0));
const cleanExpAt = v => { const s2 = clean(v, 40); return Number.isFinite(Date.parse(s2)) ? s2 : ''; };
try { const d = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8')); (Array.isArray(d) ? d : []).forEach(c => { const n = roomName(c && c.name); if (n) ROOMCFG.set(n, { name: n, ph: HEXHASH.test(c.ph || '') ? c.ph.toLowerCase() : '', locked: !!c.locked, max: Math.min(MAX_PER_ROOM, Math.max(0, +c.max || 0)), welcome: clean(c.welcome, 200), createdAt: clean(c.createdAt, 40), by: clean(c.by, 24), src: c.src === 'rider' ? 'rider' : 'admin', lastUsed: clean(c.lastUsed, 40), joins: Math.max(0, +c.joins || 0), expDays: cleanExpDays(c.expDays), expiresAt: cleanExpAt(c.expiresAt) }); }); } catch {}
const saveRoomsCfg = () => { try { fs.writeFileSync(ROOMS_FILE, JSON.stringify([...ROOMCFG.values()], null, 2), { mode: 0o600 }); return true; } catch (e) { console.error('rooms save failed:', e.message); return false; } };
const rpOk = (rp, c) => !c.ph || (typeof rp === 'string' && rp.length === 64 && crypto.timingSafeEqual(Buffer.from(rp.toLowerCase()), Buffer.from(c.ph)));
// ---------- room registry policy ----------
// Only rooms that are REGISTERED (listed in Admin -> Rooms) can be entered. A rider who types an unknown room code is asked for the
// "room creation password" (which registers the room and adds it to the dashboard) or is pointed to "Contact Developer".
// Set in Admin -> Rooms -> Registration, or by env: REQUIRE_REGISTERED_ROOMS=0 (off), ROOM_CREATE_HASH=<sha256 of "create\n"+password>, DEV_CONTACT_URL, DEV_CONTACT_LABEL.
const POLICY_FILE = path.join(DATA, 'room-policy.json');
const REG = { enforce: process.env.REQUIRE_REGISTERED_ROOMS !== '0', createPh: HEXHASH.test(process.env.ROOM_CREATE_HASH || '') ? process.env.ROOM_CREATE_HASH.toLowerCase() : '', contactLabel: clean(process.env.DEV_CONTACT_LABEL, 40) || 'Contact Developer', contactUrl: clean(process.env.DEV_CONTACT_URL, 300) };
const okContact = u => !u || /^(https?:\/\/|mailto:|tel:)/i.test(u);
if (!okContact(REG.contactUrl)) REG.contactUrl = '';
try { const d = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8')); if (typeof d.enforce === 'boolean') REG.enforce = d.enforce; if (HEXHASH.test(d.createPh || '')) REG.createPh = d.createPh.toLowerCase(); if ('createPh' in d && !d.createPh) REG.createPh = ''; if (typeof d.contactLabel === 'string' && d.contactLabel) REG.contactLabel = clean(d.contactLabel, 40); if (typeof d.contactUrl === 'string' && okContact(d.contactUrl)) REG.contactUrl = clean(d.contactUrl, 300); } catch {}
const BCST_FILE = path.join(DATA, 'bc-style.json'), BC_STYLES = ['race', 'neon', 'clean', 'pit', 'gauge', 'cloud', 'mint', 'peach', 'lilac', 'minimal', 'chat', 'ticket', 'sand'];
// ---------- Scheduled broadcasts (v1.8.71): admin sets a time, the server sends the pop-up when it is due ----------
const SCHED_FILE = path.join(DATA, 'broadcast-schedule.json');
let SCHED = []; try { const a = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8')); if (Array.isArray(a)) SCHED = a.filter(x => x && x.text && x.at).slice(0, 50); } catch {}
const saveSched = () => { try { fs.writeFileSync(SCHED_FILE, JSON.stringify(SCHED)); } catch (e) { console.error('schedule save failed:', e.message); } };
setInterval(() => {
  const now = Date.now(), due = SCHED.filter(x => x.at <= now); if (!due.length) return;
  SCHED = SCHED.filter(x => x.at > now); saveSched();
  due.forEach(x => {
    let sent = 0; const d = { text: x.text, level: x.level, style: BC_STYLES.includes(x.style) ? x.style : BCSTYLE, t: now };
    rooms.forEach((r, rn) => { if (x.room && rn !== x.room) return; r.forEach(o => { push(o, 'bcast', d); sent++; }); });
    STATS.bcast++; logEv('admin', '⏰ Scheduled broadcast sent (' + x.level + ') to ' + (x.room || 'all rooms') + ' [' + sent + ' riders]: ' + x.text.slice(0, 60));
  });
}, 15000).unref();
let BCSTYLE = 'race'; try { const d = JSON.parse(fs.readFileSync(BCST_FILE, 'utf8')); if (BC_STYLES.includes(d.style)) BCSTYLE = d.style; } catch {}   // pop-up style chosen in Admin → Tools
const savePolicy = () => { try { fs.writeFileSync(POLICY_FILE, JSON.stringify(REG, null, 2), { mode: 0o600 }); return true; } catch (e) { console.error('policy save failed:', e.message); return false; } };

// --- login options (admin Login tab): which extras riders see on the login screen ---
const LOGIN_FILE = path.join(DATA, 'login-config.json');
const DEFAULT_APK = 'https://github.com/MoDev-Zy/Y-SprintCom/releases/download/apk-latest/Y-SprintCom.apk';
const LOGIN_DEF = { randomNumber: 1, recentRooms: 1, listener: 1, preRide: 1, roles: 1, roomPreview: 1, qrScan: 1, gloveMode: 1, forgetMe: 1, locConsent: 1, reserved: 1, downloadApp: 1, updateApp: 1, apkUrl: '', apkVer: 0, apkName: '', apkNotes: '', welcome: '', reservedNames: 'admin,mod,moderator,sprint' };
const LOGINCFG = { ...LOGIN_DEF };
const cleanUrl = v => { const u = clean(v, 2000).trim(); return /^https?:\/\/[^\s"'<>\\]+$/i.test(u) ? u : ''; };
const mergeLogin = c => { for (const k in LOGIN_DEF) if (c && k in c) LOGINCFG[k] = k === 'apkUrl' ? cleanUrl(c[k]) : k === 'apkVer' ? Math.max(0, Math.min(9999999, parseInt(c[k], 10) || 0)) : typeof LOGIN_DEF[k] === 'string' ? clean(c[k], 200).trim() : (c[k] ? 1 : 0); };
try { mergeLogin(JSON.parse(fs.readFileSync(LOGIN_FILE, 'utf8'))); } catch {}
const regInfo = () => ({ canCreate: !!REG.createPh, contact: REG.contactUrl ? { label: REG.contactLabel, url: REG.contactUrl } : null });
let roomsDirty = false; const touchRooms = () => { if (roomsDirty) return; roomsDirty = true; setTimeout(() => { roomsDirty = false; saveRoomsCfg(); }, 5000).unref(); };
const roomGate = (room, rp) => { const c = ROOMCFG.get(room); if (!c) return REG.enforce ? { unreg: 1 } : null; if (roomExpired(c)) return { expired: 1 }; if (c.locked) return { locked: 1 }; if (!rpOk(rp, c)) return { pw: rp ? 'bad' : 'need' }; return null; };

// ---------- rooms / members ----------
// rider number = the 4 digits after '#' in the name ("#0001 Marco"). One number per rider in a room.
const isLeader = m => !!m && /\u{1F3C1}\s*$/u.test(String(m.name || ''));   // Ride Leader badge (🏁) is added to the rider name by the login role picker; only a Leader may start the Free Wheel / Racing Na!
const tagOf = n => { const t = /^#(\d{4})(?:\s|$)/.exec(String(n || '')); return t ? t[1] : ''; };
function freeTags(r, tag, k) {                          // nearest free numbers around the one that is taken
  const used = new Set(); r.forEach(p => used.add(tagOf(p.name)));
  const out = [], base = +tag || 1;
  for (let d = 1; out.length < k && d <= 1000; d++) for (const t of [base + d, base - d]) { if (t >= 1 && t <= 1000 && out.length < k) { const s = String(t).padStart(4, '0'); if (!used.has(s) && !out.includes(s)) out.push(s); } }
  return out;
}
function takenBy(r, id, tag, dv) {                      // -> { ghosts:[ids of this same device's old sessions] } or { taken:true }
  const ghosts = [];
  for (const [pid, p] of r) if (pid !== id && tagOf(p.name) === tag) { if (dv && p.dv === dv) ghosts.push(pid); else return { taken: true }; }
  return { ghosts };
}
// ---------- admin: counters + activity log ----------
const APP_VER = 'v1.2', STATS = { joins: 0, peak: 0, chat: 0, sos: 0, posts: 0, bcast: 0, started: Date.now(), since: Date.now() }, LOG = [];
const logEv = (type, text) => { if (type === 'admin' && ACTOR) text = String(text) + ' (by ' + ACTOR + ')'; ACTOR = ''; LOG.unshift({ t: Date.now(), type, text: String(text).slice(0, 160) }); if (LOG.length > LOG_MAX) LOG.length = LOG_MAX; };
const totalRiders = () => { let n = 0; rooms.forEach(r => n += r.size); return n; };
// ---------- activity log + overall totals now survive restarts / redeploys (kept in activity-log.json, up to 1000 events) ----------
const ACT_FILE = path.join(DATA, 'activity-log.json'), LOG_MAX = 1000, STAT_KEYS = ['joins', 'peak', 'chat', 'sos', 'posts', 'bcast'];
const cleanEvents = a => (Array.isArray(a) ? a : []).filter(e => e && typeof e === 'object').slice(0, LOG_MAX).map(e => ({ t: +e.t || Date.now(), type: clean(e.type, 12), text: clean(e.text, 160) }));
const applyTotals = t => { if (!t || typeof t !== 'object') return; STAT_KEYS.forEach(k => { if (Number.isFinite(+t[k])) STATS[k] = Math.max(0, +t[k]); }); if (Number.isFinite(+t.since) && +t.since > 0) STATS.since = +t.since; };
try { const d = JSON.parse(fs.readFileSync(ACT_FILE, 'utf8')); applyTotals(Object.assign({}, d.totals, { since: d.since })); LOG.push(...cleanEvents(d.events)); } catch {}
let actLast = '';
const saveAct = () => { try { const s = JSON.stringify({ v: 1, since: STATS.since, totals: Object.fromEntries(STAT_KEYS.map(k => [k, STATS[k]])), events: LOG }); if (s === actLast) return; fs.writeFileSync(ACT_FILE + '.tmp', s, { mode: 0o600 }); fs.renameSync(ACT_FILE + '.tmp', ACT_FILE); actLast = s; } catch (e) { console.error('activity log save failed:', e.message); } };
setInterval(saveAct, 20000).unref();
// ---------- per-room statistics (v1.2): rides (joins), unique users, km, peak, chat, SOS, usage by hour ----------
const RSFILE = path.join(DATA, 'room-stats.json');
let RSTAT = {}; try { const d = JSON.parse(fs.readFileSync(RSFILE, 'utf8')); if (d && typeof d === 'object' && !Array.isArray(d)) RSTAT = d; } catch {}
let rsDirty = false;
const rs = room => { room = String(room || '').slice(0, 40); if (!room) return null; let o = RSTAT[room]; if (!o) { if (Object.keys(RSTAT).length >= 500) return null; o = RSTAT[room] = { joins: 0, users: [], peak: 0, chat: 0, sos: 0, km: 0, top: 0, hours: new Array(24).fill(0), first: Date.now(), last: Date.now() }; } rsDirty = true; return o; };
const hvM = (a, b) => { const R = 6371000, q = Math.PI / 180, dl = (b.lat - a.lat) * q, dg = (b.lng - a.lng) * q, x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * q) * Math.cos(b.lat * q) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
const saveRS = () => { if (!rsDirty) return; rsDirty = false; try { fs.writeFileSync(RSFILE, JSON.stringify(RSTAT)); } catch (e) { console.error('room stats save failed:', e.message); } };
setInterval(saveRS, 30000).unref();

// ---------- rider accounts (optional; joining as a guest still works) ----------
// Admin decides whether new riders need approval: pending -> verified/rejected, or auto-approved.
// Passwords are scrypt-hashed with a per-account salt; sessions are random tokens (stored hashed, 30 days).
const ACC_FILE = path.join(DATA, 'accounts.json'), ACC_MAX = 3000, SESSION_TTL = 30 * 24 * 3600e3;
let ACC = { requireApproval: true, seq: 0, accounts: [], sessions: [] };
try {
  const d = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8'));
  if (d && typeof d === 'object') {
    if (typeof d.requireApproval === 'boolean') ACC.requireApproval = d.requireApproval;
    if (Array.isArray(d.accounts)) ACC.accounts = d.accounts.filter(a => a && typeof a.id === 'string' && /^(?:[a-f0-9]{64}|[a-f0-9]{128})$/i.test(a.h || '') && /^[a-f0-9]{32}$/i.test(a.s || '')).slice(0, ACC_MAX);
    if (Array.isArray(d.sessions)) ACC.sessions = d.sessions.filter(s => s && typeof s.t === 'string' && typeof s.a === 'string' && +s.e > Date.now()).slice(-4000);
    ACC.seq = Math.max(0, ...ACC.accounts.map(a => +a.n || 0), +d.seq || 0);
  }
} catch {}
const saveAcc = () => { try { const tmp = ACC_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(ACC), { mode: 0o600 }); fs.renameSync(tmp, ACC_FILE); return true; } catch (e) { console.error('accounts save failed:', e.message); return false; } };
const pwRaw = (pw, salt) => crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64).toString('hex');
const pwSet = pw => { const s = crypto.randomBytes(16).toString('hex'); return { s, h: pwRaw(pw, s) }; };
const pwOk = (a, pw) => { try { const x = Buffer.from(pwRaw(pw, a.s), 'hex'), y = Buffer.from(a.h, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); } catch { return false; } };
const ACC_DUMMY = (() => { const s = crypto.randomBytes(16).toString('hex'); return { s, h: pwRaw('not-a-real-password', s) }; })();
const ACC_HITS = new Map();
const accLimit = (key, max) => { const n = Date.now(), a = (ACC_HITS.get(key) || []).filter(t => n - t < 60000); a.push(n); ACC_HITS.set(key, a); if (ACC_HITS.size > 5000) ACC_HITS.clear(); return a.length > max; };
const accId = () => { const used = new Set(ACC.accounts.map(a => a.id)); let n = Math.max(0, +ACC.seq || 0) + 1, id; do { id = 'YS-' + String(n).padStart(4, '0'); n++; } while (used.has(id)); ACC.seq = n - 1; return id; };
const newAccSession = a => {
  const tok = crypto.randomBytes(24).toString('hex'), t = crypto.createHash('sha256').update(tok).digest('hex');
  ACC.sessions = ACC.sessions.filter(x => +x.e > Date.now());
  const mine = ACC.sessions.filter(x => x.a === a.id);
  if (mine.length >= 8) { const drop = new Set(mine.slice(0, mine.length - 7).map(x => x.t)); ACC.sessions = ACC.sessions.filter(x => !drop.has(x.t)); }
  ACC.sessions.push({ t, a: a.id, e: Date.now() + SESSION_TTL, at: Date.now() });
  if (ACC.sessions.length > 4000) ACC.sessions = ACC.sessions.slice(-4000);
  saveAcc();
  return tok;
};
const sessTok = req => { const a = String(req.headers.authorization || ''); return /^Bearer /i.test(a) ? a.slice(7).trim().slice(0, 128) : ''; };
const sessAcc = tok => {
  if (!tok) return null;
  const t = crypto.createHash('sha256').update(tok).digest('hex'), s = ACC.sessions.find(x => x.t === t);
  if (!s) return null;
  if (+s.e <= Date.now()) { ACC.sessions = ACC.sessions.filter(x => x !== s); saveAcc(); return null; }
  return ACC.accounts.find(a => a.id === s.a) || null;
};
const ACC_STATUS = ['pending', 'verified', 'rejected', 'auto'];
const accRider = a => ({ id: a.id, name: a.name, nickname: a.nickname || '', chapter: a.chapter || '', bike: a.bike || '', plate: a.plate || '', mobile: a.mobile, status: a.status, verified: a.status === 'verified' || a.status === 'auto', pending: a.status === 'pending', since: (a.createdAt || '').slice(0, 10) });
const accMine = a => ({ ...accRider(a), ecName: a.ecName || '', ecMobile: a.ecMobile || '', blood: a.blood || '' }); // owner's own view only
const accAdmin = a => ({ ...accRider(a), exp: a.exp || '', ecName: a.ecName || '', ecMobile: a.ecMobile || '', blood: a.blood || '', alerts: !!a.alerts, createdAt: a.createdAt || '', decidedAt: a.decidedAt || '', decidedBy: a.decidedBy || '' });
const normMobile = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('63')) d = d.slice(2); if (d.startsWith('0')) d = d.slice(1); return d.length === 10 && d[0] === '9' ? '0' + d : ''; };
const roomStatRows = () => Object.entries(RSTAT).map(([room, o]) => ({ room, joins: o.joins || 0, users: (o.users || []).length, peak: o.peak || 0, chat: o.chat || 0, sos: o.sos || 0, km: Math.round((o.km || 0) * 10) / 10, top: o.top || 0, hours: Array.isArray(o.hours) && o.hours.length === 24 ? o.hours : new Array(24).fill(0), first: o.first || 0, last: o.last || 0 })).sort((a, b) => b.joins - a.joins);
// full export (no password hashes) + automatic daily backup kept in DATA/backups (last 14 days)
const fullExport = () => ({ app: 'sprint-intercom', version: APP_VER, exportedAt: new Date().toISOString(), rooms: [...ROOMCFG.values()].map(c => ({ name: c.name, hasPassword: !!c.ph, locked: !!c.locked, max: c.max || 0, welcome: c.welcome || '', joins: c.joins || 0, createdAt: c.createdAt || '', lastUsed: c.lastUsed || '', expDays: c.expDays || 0, expiresAt: c.expiresAt || '', daysLeft: expDaysLeft(c) })), moderators: MODS.map(m => ({ name: m.name, active: !!m.active, perms: m.perms || [], createdAt: m.createdAt })), roomStats: roomStatRows(), totals: STATS, log: LOG.slice(0, 300) });
const BK_DIR = path.join(DATA, 'backups');
const keepNewest = (re, n) => { try { const f = fs.readdirSync(BK_DIR).filter(x => re.test(x)).sort(); while (f.length > n) fs.unlinkSync(path.join(BK_DIR, f.shift())); } catch {} };
const stampNow = (plus) => { const d = new Date(Date.now() + (plus || 0) * 1000), z = n => String(n).padStart(2, '0'); return d.getUTCFullYear() + z(d.getUTCMonth() + 1) + z(d.getUTCDate()) + '-' + z(d.getUTCHours()) + z(d.getUTCMinutes()) + z(d.getUTCSeconds()); };
const writeBackup = (name, secrets, incAdmin) => { fs.mkdirSync(BK_DIR, { recursive: true }); const f = path.join(BK_DIR, name); fs.writeFileSync(f + '.tmp', JSON.stringify(collectBackup(secrets, incAdmin)), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
// automatic copy: every 6 hours (the file of the day is refreshed), last 30 days kept; contains everything incl. passwords, so saved copies can only be downloaded by the admin
const autoBackup = () => { try { if (isBlank()) return; /* never let a blank/just-reset server overwrite a good saved copy */ saveRS(); saveAct(); writeBackup('sprint-backup-' + new Date().toISOString().slice(0, 10) + '.json', true, true); keepNewest(/^sprint-backup-\d{4}-\d{2}-\d{2}\.json$/, 30); } catch (e) { console.error('auto backup failed:', e.message); } };
setInterval(autoBackup, 6 * 3600 * 1000).unref(); setTimeout(autoBackup, 60000).unref();
// on shutdown / redeploy (Render sends SIGTERM): flush everything to disk and take one last copy
let bye = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { if (bye) return; bye = true; try { saveRoomsCfg(); } catch {} try { flushTune(); } catch {} autoBackup(); process.exit(0); });

// ---------- FULL BACKUP / IMPORT (v1.4.1) ----------
// One JSON file holds everything the website stores: club data, site look, news, rooms, room policy, moderators, login options, pop-up style and room statistics.
// Password hashes (rooms, moderators, room-creation password) are only inside when "secrets" is ticked, and the admin password only when explicitly asked for.
const BK_PARTS = ['club', 'site', 'news', 'rooms', 'policy', 'moderators', 'login', 'style', 'stats', 'log', 'maint', 'tune', 'accounts', 'admin'];
const bkSum = d => crypto.createHash('sha256').update(JSON.stringify(d)).digest('hex');
const BK_FILE_RE = /^(?:sprint-backup-\d{4}-\d{2}-\d{2}|pre-restore-\d{8}-\d{6}|manual-\d{8}-\d{6})\.json$/;
// every file the server keeps on disk and the backup part that covers it (shown in Admin -> Tools -> Backup)
const BK_COVER = [['club-data.json', 'club'], ['site.json', 'site'], ['news.json', 'news'], ['rooms.json', 'rooms'], ['room-policy.json', 'policy'], ['moderators.json', 'moderators'], ['login-config.json', 'login'], ['bc-style.json', 'style'], ['room-stats.json', 'stats'], ['activity-log.json', 'log'], ['maint.json', 'maint'], ['tune-results.json', 'tune'], ['accounts.json', 'accounts'], ['admin.json', 'admin'], ['admin-recovery.json', 'admin']];
const backupCoverage = () => BK_COVER.map(([file, part]) => { let size = -1; try { size = fs.statSync(path.join(DATA, file)).size; } catch {} return { file, part, size }; });
const collectBackup = (secrets, incAdmin) => {
  const data = {
    club: CLUB, site: SITE, news: NEWS,
    rooms: [...ROOMCFG.values()].map(c => { const o = { ...c }; if (!secrets) delete o.ph; return o; }),
    policy: { enforce: REG.enforce, createPh: secrets ? REG.createPh : '', contactLabel: REG.contactLabel, contactUrl: REG.contactUrl },
    login: { ...LOGINCFG }, style: BCSTYLE, stats: RSTAT,
    log: { events: LOG.slice(0, LOG_MAX), totals: { joins: STATS.joins, peak: STATS.peak, chat: STATS.chat, sos: STATS.sos, posts: STATS.posts, bcast: STATS.bcast, since: STATS.since } },
    maint: MAINT, tune: TUNE,
    // rider accounts: profile data always; password hashes/salts + login sessions only with secrets
    accounts: { requireApproval: ACC.requireApproval, seq: ACC.seq, accounts: ACC.accounts.map(a => { const o = { ...a }; if (!secrets) { delete o.h; delete o.s; } return o; }), sessions: secrets ? ACC.sessions : [] }
  };
  if (secrets) data.moderators = MODS;
  if (secrets && incAdmin && RADIO_HASH) data.admin = { h: RADIO_HASH, recovery: ADMIN_RECOVERY_HASH || '' };
  return { app: 'sprint-intercom', format: 'sprint-full-backup', v: 2, version: APP_VER, exportedAt: new Date().toISOString(), secrets: !!secrets, parts: Object.keys(data), counts: backupCounts(data), checksum: bkSum(data), meta: { node: process.version, persistent: !!process.env.DATA_DIR, files: backupCoverage() }, data };
};
const backupCounts = d => ({ members: (d.club && d.club.members || []).length, rides: (d.club && d.club.rides || []).length, sos: (d.club && d.club.sos || []).length, news: (d.news || []).length, rooms: (d.rooms || []).length, moderators: (d.moderators || []).length, statRooms: d.stats ? Object.keys(d.stats).length : 0, logEvents: d.log && Array.isArray(d.log.events) ? d.log.events.length : 0, joins: d.log && d.log.totals ? (+d.log.totals.joins || 0) : 0, maint: d.maint ? 1 : 0, tuneRuns: Array.isArray(d.tune) ? d.tune.length : 0, accounts: d.accounts && Array.isArray(d.accounts.accounts) ? d.accounts.accounts.length : 0 });
const normalizeBackup = b => {      // accepts the new full backup and the older club-only / daily-auto backups
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  let data = null, secrets = false;
  let integrity = null;
  if (b.format === 'sprint-full-backup' && b.data && typeof b.data === 'object') { data = b.data; secrets = !!b.secrets; if (b.checksum) { try { integrity = b.checksum === bkSum(b.data); } catch { integrity = false; } } }
  else if (b.club || b.site) { data = {}; if (b.club) data.club = b.club; if (b.site) data.site = b.site; }
  else if (Array.isArray(b.members) && Array.isArray(b.rides)) data = { club: b };
  if (!data) return null;
  const parts = BK_PARTS.filter(k => data[k] != null && !(k === 'moderators' && !secrets) && !(k === 'admin' && !(data.admin && (HEXHASH.test(data.admin.h || '') || HEXHASH.test(data.admin.recovery || '')))));
  if (!parts.length) return null;
  return { data, secrets, parts, integrity, exportedAt: b.exportedAt || '', version: b.version || '' };
};
const saveJSON = (file, obj, mode) => { try { fs.writeFileSync(file, JSON.stringify(obj, null, 2), mode ? { mode } : undefined); return true; } catch (e) { console.error('restore save failed:', file, e.message); return false; } };
const preRestoreSnapshot = () => {
  try {
    fs.mkdirSync(BK_DIR, { recursive: true });
    const d = new Date(), z = n => String(n).padStart(2, '0'), name = 'pre-restore-' + d.getUTCFullYear() + z(d.getUTCMonth() + 1) + z(d.getUTCDate()) + '-' + z(d.getUTCHours()) + z(d.getUTCMinutes()) + z(d.getUTCSeconds()) + '.json';
    fs.writeFileSync(path.join(BK_DIR, name), JSON.stringify(collectBackup(true, true)), { mode: 0o600 });
    const f = fs.readdirSync(BK_DIR).filter(x => /^pre-restore-/.test(x) && BK_FILE_RE.test(x)).sort(); while (f.length > 5) fs.unlinkSync(path.join(BK_DIR, f.shift()));
    return name;
  } catch (e) { console.error('pre-restore snapshot failed:', e.message); return ''; }
};
const cleanRSTAT = o => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out = {}, num = (v, max) => Math.max(0, Math.min(max, +v || 0));
  Object.keys(o).slice(0, 500).forEach(k => {
    const room = String(k).slice(0, 40), r = o[k]; if (!room || room === '__proto__' || room === 'constructor' || room === 'prototype' || !r || typeof r !== 'object') return;
    const hrs = Array.isArray(r.hours) ? r.hours.slice(0, 24).map(v => num(v, 1e9)) : []; while (hrs.length < 24) hrs.push(0);
    out[room] = { joins: num(r.joins, 1e9), users: (Array.isArray(r.users) ? r.users : []).slice(0, 300).map(u => clean(u, 64)), peak: num(r.peak, 1e6), chat: num(r.chat, 1e9), sos: num(r.sos, 1e9), km: num(r.km, 1e9), top: num(r.top, 1e4), hours: hrs, first: num(r.first, 9e15) || Date.now(), last: num(r.last, 9e15) || Date.now() };
  });
  return out;
};
const applyBackup = (norm, want, isAdmin) => {
  const d = norm.data, done = [], skipped = [];
  const ok = k => { if (want.includes(k) && norm.parts.includes(k)) return true; return false; };
  if (ok('club')) { const c = d.club; if (c && Array.isArray(c.members) && Array.isArray(c.rides)) { CLUB = { members: clubClean(c.members, 'members'), rides: clubClean(c.rides, 'rides'), sos: Array.isArray(c.sos) ? c.sos.slice(-500) : [], updatedAt: new Date().toISOString() }; saveClub(); done.push('club'); } else skipped.push('club'); }
  if (ok('site')) { SITE = cleanSite(d.site); saveJSON(SITE_FILE, SITE); done.push('site'); }
  if (ok('news')) { if (Array.isArray(d.news)) { NEWS = d.news.filter(x => x && typeof x === 'object').slice(0, 500); saveNews(); done.push('news'); } else skipped.push('news'); }
  if (ok('rooms')) {
    if (Array.isArray(d.rooms)) {
      const old = new Map(ROOMCFG); ROOMCFG.clear();
      d.rooms.forEach(c => {
        const n = roomName(c && c.name); if (!n) return; const prev = old.get(n);
        const ph = HEXHASH.test(c.ph || '') ? c.ph.toLowerCase() : (prev && !norm.secrets ? prev.ph : '');
        ROOMCFG.set(n, { name: n, ph, locked: !!c.locked, max: Math.min(MAX_PER_ROOM, Math.max(0, +c.max || 0)), welcome: clean(c.welcome, 200), createdAt: clean(c.createdAt, 40), by: clean(c.by, 24), src: c.src === 'rider' ? 'rider' : 'admin', lastUsed: clean(c.lastUsed, 40), joins: Math.max(0, +c.joins || 0), expDays: cleanExpDays(c.expDays), expiresAt: cleanExpAt(c.expiresAt) });
      });
      saveRoomsCfg(); done.push('rooms');
    } else skipped.push('rooms');
  }
  if (ok('policy')) {
    const x = d.policy || {};
    if (typeof x.enforce === 'boolean') REG.enforce = x.enforce;
    if (HEXHASH.test(x.createPh || '')) REG.createPh = x.createPh.toLowerCase();
    if (typeof x.contactLabel === 'string' && x.contactLabel) REG.contactLabel = clean(x.contactLabel, 40);
    if (typeof x.contactUrl === 'string' && okContact(x.contactUrl)) REG.contactUrl = clean(x.contactUrl, 300);
    savePolicy(); done.push('policy');
  }
  if (ok('moderators')) {
    if (isAdmin && Array.isArray(d.moderators)) {
      MODS = d.moderators.filter(m => m && HEXHASH.test(m.h || '')).slice(0, 50).map(m => ({ id: clean(m.id, 12) || crypto.randomUUID().slice(0, 12), name: clean(m.name, 24), h: m.h.toLowerCase(), active: m.active !== false, perms: (Array.isArray(m.perms) ? m.perms : []).filter(x => PERMS[x]), rooms: cleanModRooms(m.rooms), createdAt: clean(m.createdAt, 40) || new Date().toISOString() }));
      saveMods(); done.push('moderators');
    } else skipped.push('moderators');
  }
  if (ok('login')) { mergeLogin(d.login); saveJSON(LOGIN_FILE, LOGINCFG, 0o600); done.push('login'); }
  if (ok('style')) { if (BC_STYLES.includes(d.style)) { BCSTYLE = d.style; saveJSON(BCST_FILE, { style: BCSTYLE }); done.push('style'); } else skipped.push('style'); }
  if (ok('stats')) { const cs = cleanRSTAT(d.stats); if (cs) { RSTAT = cs; rsDirty = true; saveRS(); done.push('stats'); } else skipped.push('stats'); }
  if (ok('log')) {
    const l = d.log || {};
    if (Array.isArray(l.events)) LOG.splice(0, LOG.length, ...cleanEvents(l.events));
    applyTotals(l.totals);
    saveAct(); done.push('log');
  }
  if (ok('maint')) { if (d.maint && typeof d.maint === 'object') { MAINT = maintClean({ ...d.maint, on: false }); saveMaint(); done.push('maint'); } else skipped.push('maint'); }   // settings come back, but the notice is switched OFF so a restore can never lock riders out
  if (ok('tune')) { if (Array.isArray(d.tune)) { TUNE = tuneClean(d.tune); flushTune(); done.push('tune'); } else skipped.push('tune'); }
  if (ok('accounts')) {
    const x = d.accounts;
    if (isAdmin && x && Array.isArray(x.accounts)) {
      const old = new Map(ACC.accounts.map(a => [a.id, a])), list = [], seen = new Set(), seenMob = new Set();
      for (const a of x.accounts.slice(0, ACC_MAX)) {
        if (!a || typeof a !== 'object' || typeof a.id !== 'string') continue;
        const id = clean(a.id, 16), mobile = normMobile(a.mobile), prev = old.get(id);
        const hasH = /^(?:[a-f0-9]{64}|[a-f0-9]{128})$/i.test(a.h || '') && /^[a-f0-9]{32}$/i.test(a.s || '');
        if (!id || !mobile || seen.has(id) || seenMob.has(mobile) || (!hasH && !prev)) continue;   // a copy without passwords can only refresh accounts that already exist
        seen.add(id); seenMob.add(mobile);
        list.push({ id, n: Math.max(0, +a.n || 0), name: clean(a.name, 40), nickname: clean(a.nickname, 24), chapter: clean(a.chapter, 40), bike: clean(a.bike, 40), plate: clean(a.plate, 16).toUpperCase(), mobile, s: hasH ? a.s.toLowerCase() : prev.s, h: hasH ? a.h.toLowerCase() : prev.h, status: ACC_STATUS.includes(a.status) ? a.status : 'pending', exp: clean(a.exp, 20), ecName: clean(a.ecName, 40), ecMobile: clean(a.ecMobile, 20), blood: clean(a.blood, 8), alerts: !!a.alerts, createdAt: clean(a.createdAt, 40), decidedAt: clean(a.decidedAt, 40), decidedBy: clean(a.decidedBy, 40) });
      }
      ACC.accounts = list;
      if (typeof x.requireApproval === 'boolean') ACC.requireApproval = x.requireApproval;
      ACC.seq = Math.max(0, ...list.map(a => +a.n || 0), +x.seq || 0, +ACC.seq || 0);
      const ids = new Set(list.map(a => a.id)), src = norm.secrets && Array.isArray(x.sessions) ? x.sessions : ACC.sessions;
      ACC.sessions = src.filter(t => t && typeof t.t === 'string' && /^[a-f0-9]{64}$/i.test(t.t) && ids.has(t.a) && +t.e > Date.now()).slice(-4000);
      saveAcc(); done.push('accounts');
    } else skipped.push('accounts');
  }
  if (ok('admin')) {
    if (isAdmin && d.admin && (HEXHASH.test(d.admin.h || '') || HEXHASH.test(d.admin.recovery || ''))) {
      if (HEXHASH.test(d.admin.h || '')) { RADIO_HASH = d.admin.h.toLowerCase(); saveJSON(ADMIN_FILE, { h: RADIO_HASH }, 0o600); }
      if (HEXHASH.test(d.admin.recovery || '')) { ADMIN_RECOVERY_HASH = d.admin.recovery.toLowerCase(); saveJSON(ADMIN_RECOVERY_FILE, { h: ADMIN_RECOVERY_HASH }, 0o600); }
      done.push('admin');
    } else skipped.push('admin');
  }
  return { done, skipped };
};

function join(room, id, name, dv, rp) {
  let r = rooms.get(room);
  if (maintBlocks() && !(r && r.get(id))) return { maint: 1 };                     // Under Maintenance: nobody new can enter (riders already inside keep their session unless the admin disconnects them)
  { const g = roomGate(room, rp); if (g && !(r && r.get(id))) return g; }          // locked / wrong or missing room password (riders already inside keep their session)
  if (r && !r.get(id)) {
    const tg = tagOf(name);
    if (tg) { const c = takenBy(r, id, tg, dv); if (c.taken) return { taken: tg, free: freeTags(r, tg, 4) }; c.ghosts.forEach(g => drop(room, g)); r = rooms.get(room); }   // same device reconnecting: its old ghost session leaves
  }
  if (!r) { if (rooms.size >= MAX_ROOMS) return null; r = new Map(); r.room = room; rooms.set(room, r); }
  let m = r.get(id);
  if (m) { m.seen = Date.now(); if (name) m.name = name; return { m, r, resumed: true }; }
  if (r.size >= ((ROOMCFG.get(room) || {}).max || MAX_PER_ROOM)) return null;
  m = { id, name, dv: dv || '', loc: null, seq: 0, q: [], sse: null, sent: 0, poll: null, seen: Date.now(), lastCs: 0 };
  r.set(id, m);
  { const cf = ROOMCFG.get(room); if (cf) { cf.lastUsed = new Date().toISOString(); cf.joins = (cf.joins || 0) + 1; touchRooms(); } }
  { const o = rs(room); if (o) { o.joins++; o.last = Date.now(); o.hours[new Date().getUTCHours()]++; const nn = String(name || 'Rider').slice(0, 40); if (o.users.length < 300 && !o.users.some(u => String(u).toLowerCase() === nn.toLowerCase())) o.users.push(nn); o.peak = Math.max(o.peak || 0, r.size); } }
  STATS.joins++; STATS.peak = Math.max(STATS.peak, totalRiders()); logEv('join', (name || 'Rider') + ' joined ' + room);
  r.forEach((p, pid) => { if (pid !== id) push(p, 'join', { id, name }); });
  { const cf = ROOMCFG.get(room); if (cf && cf.welcome) push(m, 'bcast', { text: cf.welcome, level: 'info', style: BCSTYLE, t: Date.now() }); }   // room welcome message
  return { m, r, resumed: false };
}
function drop(room, id) {
  const r = rooms.get(room), m = r && r.get(id); if (!m) return;
  r.delete(id); logEv('leave', (m.name || 'Rider') + ' left ' + room);
  if (m.sse) { try { m.sse.end(); } catch {} m.sse = null; }
  if (m.poll) endPoll(m, []);
  r.forEach(p => push(p, 'leave', { id }));
  if (!r.size) { rooms.delete(room); spects.delete(room); }
}
const snapshot = (r, m, resumed) => ({
  resumed, n: m.seq, t: Date.now(), dest: r.dest || null, cx: r.cx ? Object.values(r.cx) : [], radio: radioView(r), chat: (chats.get(r.room) || { msgs: [] }).msgs.slice(-200),
  peers: [...r].filter(([pid]) => pid !== m.id).map(([pid, p]) => ({ id: pid, name: p.name, loc: p.loc || null }))
});
function push(m, ev, d) {
  const now = Date.now();
  m.q.push({ n: ++m.seq, ev, d, t: now });
  while (m.q.length > QMAX || (m.q.length && now - m.q[0].t > QTTL)) m.q.shift();
  flush(m);
}
function flush(m) {
  if (m.sse) for (const e of m.q) if (e.n > m.sent) { sse(m.sse, e.ev, { ...e.d, _n: e.n }); m.sent = e.n; }
  if (m.poll) { const ev = m.q.filter(e => e.n > m.poll.since); if (ev.length) endPoll(m, ev); }
}
function endPoll(m, events) {
  const p = m.poll; if (!p) return; m.poll = null; clearTimeout(p.timer);
  J(p.res, 200, { events: events.map(e => ({ n: e.n, ev: e.ev, d: e.d })), n: m.seq });
}
function purgeExpiredRooms() {
  let changed = false;
  for (const [name, c] of [...ROOMCFG]) {
    if (!roomExpired(c)) continue;
    const r = rooms.get(name);
    if (r) [...r.keys()].forEach(id => drop(name, id));
    ROOMCFG.delete(name); chats.delete(name); spects.delete(name); changed = true;
    logEv('admin', '⏳ Room ' + name + ' expired and was removed');
  }
  if (changed) saveRoomsCfg();
  return changed;
}

// ---------- LAN / offline mode (v1.4.3) ----------
// Run the server on any device that is on the same hotspot / Wi-Fi as the riders (laptop, Raspberry Pi, Android phone with Termux).
// No internet is needed: riders open the printed link, voice goes peer-to-peer over the local network.
//   LAN_MODE=1  force on (also auto-creates a self-signed HTTPS certificate so phones may use the microphone)
//   LAN_MODE=0  force off
//   (unset)     auto: turns on by itself when this machine has no internet
const LAN_ENV = process.env.LAN_MODE, NET = { online: null };
const lanActive = () => LAN_ENV === '1' || (LAN_ENV !== '0' && NET.online === false);
function checkNet() {
  let done = false;
  const fin = ok => { if (done) return; done = true; NET.online = ok; };
  const t = setTimeout(() => fin(false), 3000); t.unref && t.unref();
  require('dns').lookup('cdnjs.cloudflare.com', e => { clearTimeout(t); fin(!e); });
}
function lanIPs() {
  const out = [];
  // Android 11+ / Termux can refuse to list network interfaces: never crash, fall back to LAN_IP or to the usual hotspot addresses
  try { Object.entries(os.networkInterfaces()).forEach(([name, list]) => (list || []).forEach(i => { if (i.family === 'IPv4' && !i.internal) out.push({ ip: i.address, name }); })); } catch {}
  String(process.env.LAN_IP || '').split(',').map(x => x.trim()).filter(Boolean).forEach(ip => { if (!out.some(o => o.ip === ip)) out.push({ ip, name: 'LAN_IP' }); });
  if (!out.length) { try { const t = require('child_process').execFileSync('ip', ['-4', 'addr'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); (t.match(/inet (\d+\.\d+\.\d+\.\d+)/g) || []).map(x => x.slice(5)).filter(ip => !ip.startsWith('127.')).forEach(ip => out.push({ ip, name: 'ip' })); } catch {} }
  return out;
}
// self-signed certificate (needs the openssl command; Termux: pkg install openssl-tool). Regenerated when this device's IPs change.
function ensureLanCert() {
  const cf = path.join(__dirname, 'cert.pem'), kf = path.join(__dirname, 'key.pem'), mf = path.join(__dirname, 'cert.auto');
  const ips = lanIPs().map(x => x.ip).sort(), have = fs.existsSync(cf) && fs.existsSync(kf);
  let auto = null; try { auto = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch {}
  if (have && !auto) return true;                                         // a certificate you supplied yourself: never touch it
  if (have && auto && JSON.stringify(auto.ips) === JSON.stringify(ips)) return true;
  try {
    const san = ['DNS:localhost', 'IP:127.0.0.1'].concat(ips.map(i => 'IP:' + i)).join(',');
    require('child_process').execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', kf, '-out', cf, '-days', '825', '-subj', '/CN=Y-SprintCom', '-addext', 'subjectAltName=' + san], { stdio: 'ignore', timeout: 20000 });
    fs.writeFileSync(mf, JSON.stringify({ ips, at: Date.now() }));
    console.log('  LAN: created a self-signed HTTPS certificate (cert.pem / key.pem)');
    return true;
  } catch (e) { console.warn('  LAN: could not create an HTTPS certificate (is "openssl" installed?). Phones will need HTTPS for the mic - see README "Offline / LAN mode".'); return have; }
}

const VENDOR_CDN = {
  'maplibre-gl.js': 'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.5.2/maplibre-gl.js',
  'maplibre-gl.css': 'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.5.2/maplibre-gl.css',
  'leaflet.min.js': 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'leaflet.min.css': 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'qrcode.min.js': 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
  'jsQR.min.js': 'https://cdnjs.cloudflare.com/ajax/libs/jsqr/1.4.0/jsQR.min.js'
};
// ---------- ICE servers (STUN always, TURN if configured) ----------
// TURN_URL=turn:host:3478?transport=udp,turns:host:443?transport=tcp
// and either TURN_USER + TURN_PASS, or TURN_SECRET (coturn "use-auth-secret" ephemeral credentials)
function turnInfo() {
  const urls = (process.env.TURN_URL || '').split(',').map(x => x.trim()).filter(Boolean);
  const hosts = [...new Set(urls.map(u => { const m = /^(?:turns?|stuns?):([^:?\/]+)/i.exec(u); return m ? m[1] : ''; }).filter(Boolean))];
  return { configured: urls.length > 0 && !!((process.env.TURN_USER && process.env.TURN_PASS) || process.env.TURN_SECRET), urls: urls.length, hosts, tls: urls.some(u => /^turns:/i.test(u)), tcp: urls.some(u => /transport=tcp/i.test(u) || /^turns:/i.test(u)) };
}
function iceServers() {
  // LAN / offline mode: riders are on the same hotspot or Wi-Fi, so direct "host" candidates are enough.
  // Skipping the public STUN servers avoids a long wait for answers that can never come without internet.
  const list = lanActive() ? [] : [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:global.stun.twilio.com:3478', 'stun:stun.cloudflare.com:3478', 'stun:stun2.l.google.com:19302'] }];
  const urls = (process.env.TURN_URL || '').split(',').map(s => s.trim()).filter(Boolean);
  if (urls.length) {
    let username = process.env.TURN_USER, credential = process.env.TURN_PASS;
    if (process.env.TURN_SECRET) {
      username = String(Math.floor(Date.now() / 1000) + 6 * 3600) + ':sprint';
      credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
    }
    if (username && credential) list.push({ urls, username, credential });
  }
  return list;
}

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.webmanifest']), zcache = new Map();
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' https:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.google.com; worker-src 'self' blob:; child-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'microphone=(self), geolocation=(self), camera=(self), payment=(), usb=(), serial=(), bluetooth=()',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

function handler(req, res) {
  let u; try { u = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  const P = u.searchParams, p = u.pathname;
  const room = clean(P.get('room'), 40), id = clean(P.get('id'), 40), name = clean(P.get('name') || 'Rider', 24), dv = clean(P.get('dv'), 40);

  // --- SSE stream (preferred transport) ---
  if (p === '/events') {
    if (!room || !id) { res.writeHead(400); return res.end(); }
    if (process.env.TEST_NO_SSE) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return; } // test hook: simulate a buffering proxy
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.on('error', () => {});
    try { req.socket.setNoDelay(true); req.socket.setKeepAlive(true, 10000); } catch {}
    res.write(':' + ' '.repeat(2048) + '\n\n');                       // push through proxy buffers right away
    const j = join(room, id, name, dv, clean(P.get('rp'), 64));
    if (j && j.maint) { sse(res, 'maint', { m: maintView(), blocked: 1 }); return res.end(); }
    if (j && j.unreg) { sse(res, 'unreg', {}); return res.end(); }
    if (j && j.expired) { sse(res, 'expired', {}); return res.end(); }
    if (j && j.locked) { sse(res, 'locked', {}); return res.end(); }
    if (j && j.pw) { sse(res, 'roompw', { bad: j.pw === 'bad' }); return res.end(); }
    if (j && j.taken) { sse(res, 'taken', { tag: j.taken, free: j.free }); return res.end(); }
    if (!j) { sse(res, 'full', {}); return res.end(); }
    const m = j.m;
    if (m.poll) endPoll(m, []);
    if (m.sse && m.sse !== res) { try { m.sse.end(); } catch {} }
    const since = j.resumed ? Math.min(+P.get('since') || 0, m.seq) : 0;
    m.q = m.q.filter(e => e.n > since);                               // client already has the rest
    m.sse = res; m.sent = since; m.seen = Date.now();
    sse(res, 'welcome', snapshot(j.r, m, j.resumed));
    flush(m);                                                         // replay what it missed
    req.on('close', () => { if (m.sse === res) m.sse = null; });
    return;
  }

  // --- long-poll (fallback transport) ---
  if (p === '/poll') {
    if (!room || !id) { res.writeHead(400); return res.end(); }
    const j = join(room, id, name, dv, clean(P.get('rp'), 64));
    if (j && j.maint) return J(res, 200, { events: [{ ev: 'maint', d: { m: maintView(), blocked: 1 } }] });
    if (j && j.unreg) return J(res, 200, { events: [{ ev: 'unreg', d: {} }] });
    if (j && j.expired) return J(res, 200, { events: [{ ev: 'expired', d: {} }] });
    if (j && j.locked) return J(res, 200, { events: [{ ev: 'locked', d: {} }] });
    if (j && j.pw) return J(res, 200, { events: [{ ev: 'roompw', d: { bad: j.pw === 'bad' } }] });
    if (j && j.taken) return J(res, 200, { events: [{ ev: 'taken', d: { tag: j.taken, free: j.free } }] });
    if (!j) return J(res, 200, { events: [{ ev: 'full', d: {} }] });
    const m = j.m;
    if (m.sse) { try { m.sse.end(); } catch {} m.sse = null; }
    if (m.poll) endPoll(m, []);
    const since = j.resumed ? Math.min(+P.get('since') || 0, m.seq) : 0;
    m.q = m.q.filter(e => e.n > since);
    const pre = (P.get('first') || !j.resumed) ? [{ ev: 'welcome', d: snapshot(j.r, m, j.resumed) }] : [];
    if (pre.length || m.q.length) return J(res, 200, { events: [...pre, ...m.q.map(e => ({ n: e.n, ev: e.ev, d: e.d }))], n: m.seq });
    const pl = m.poll = { res, since, timer: setTimeout(() => endPoll(m, []), POLL_WAIT) };
    res.on('error', () => {});
    req.on('close', () => { if (m.poll === pl) { clearTimeout(pl.timer); m.poll = null; } });
    return;
  }

  // --- client -> server messages (signaling + location), idempotent via per-client counter ---
  if (p === '/send' && req.method === 'POST') {
    return readJSON(req, res, 2e5, msg => {
      const r = rooms.get(clean(msg.room, 40)), m = r && r.get(clean(msg.from, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      m.seen = Date.now();
      for (const it of (Array.isArray(msg.items) ? msg.items : [])) {
        if (!it || !(it.cs > m.lastCs)) continue;
        m.lastCs = it.cs;
        if (it.t === 's') { const to = r.get(clean(it.to, 40)); if (to) push(to, 'signal', { from: m.id, data: it.data }); }
        else if (it.t === 'd') {
          const d = it.data, ok = d && Number.isFinite(d.lat) && Number.isFinite(d.lng);
          r.dest = ok ? { lat: d.lat, lng: d.lng, by: m.name, id: m.id, name: clean(d.name, 60) } : null;
          r.forEach((o, oid) => { if (oid !== m.id) push(o, 'dest', { dest: r.dest }); });
        }
        else if (it.t === 'r') {
          const d = it.data;
          if (!d || !can(d.h, 'radio')) continue;                                   // only the admin may change the radio
          const st = cleanRadio(d.s); if (!st) continue;
          r.radio = { s: st, ts: Date.now(), v: ((r.radio && r.radio.v) || 0) + 1 };
          r.forEach((o, oid) => { if (oid !== m.id) push(o, 'radio', { radio: radioView(r) }); });
        }
        else if (it.t === 'x') {                                              // ride tools: generic room broadcast (+ optional kept state for late joiners)
          const d = it.data; if (!d || typeof d.k !== 'string') continue;
          const k = clean(d.k, 12), key = d.key ? clean(d.key, 60) : null; let js; try { js = JSON.stringify(d.v === undefined ? null : d.v); } catch { continue; }
          if (js.length > 8000) continue;
          const v = JSON.parse(js);
          if (d.keep) { r.cx = r.cx || {}; const ck = key ? k + ':' + key : k; if (v === null) delete r.cx[ck]; else if (Object.keys(r.cx).length < 400) r.cx[ck] = { k, key, v, by: m.id, name: m.name }; }
          r.forEach((o, oid) => { if (oid !== m.id) push(o, 'club', { k, key, v, by: m.id, name: m.name }); });
        }
        else if (it.t === 'l') { const nl = it.data || null; try { if (nl && m.loc && [nl.lat, nl.lng, m.loc.lat, m.loc.lng].every(v => Number.isFinite(+v))) { const o = rs(r.room), dm = hvM({ lat: +m.loc.lat, lng: +m.loc.lng }, { lat: +nl.lat, lng: +nl.lng }); if (o) { if (dm > 4 && dm < 800) o.km += dm / 1000; const sp = +nl.spd; if (Number.isFinite(sp) && sp > o.top && sp < 300) o.top = Math.round(sp); } } } catch {} m.loc = nl; r.forEach((o, oid) => { if (oid !== m.id) push(o, 'loc', { id: m.id, loc: m.loc }); }); }
      }
      J(res, 200, { ack: m.lastCs, n: m.seq });
    });
  }

  // --- a rider registers a new room with the room creation password -> it is stored in the admin dashboard ---
  if (p === '/rooms/register' && req.method === 'POST') {
    return readJSON(req, res, 1500, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const name = roomName(msg.room); if (!name || name.length < 3) return J(res, 400, { err: 'name' });
      purgeExpiredRooms();
      if (ROOMCFG.has(name)) return J(res, 200, { ok: 1, existed: 1 });
      const ck = typeof msg.ck === 'string' ? msg.ck : '';
      if (!REG.createPh) return J(res, 403, { err: 'nokey', ...regInfo() });
      if (!HEXHASH.test(ck) || !crypto.timingSafeEqual(Buffer.from(ck.toLowerCase()), Buffer.from(REG.createPh))) return J(res, 403, { err: 'bad' });
      if (ROOMCFG.size >= 500) return J(res, 400, { err: 'limit' });
      const by = clean(msg.by, 24).replace(/^#\d{4}\s*/, '').trim() || 'Rider';
      ROOMCFG.set(name, { name, ph: '', locked: false, max: 0, welcome: '', createdAt: new Date().toISOString(), by, src: 'rider', lastUsed: '', joins: 0, expDays: 0, expiresAt: '' });
      if (!saveRoomsCfg()) { ROOMCFG.delete(name); return J(res, 500, { err: 'save' }); }
      logEv('admin', '🚪 Room ' + name + ' registered by rider ' + by);
      return J(res, 200, { ok: 1 });
    });
  }

  // --- login options: public read, admin-only save ---
  if (p === '/login-config') return J(res, 200, LOGINCFG);
  // read by the Android app's update checker (UpdateChecker.java). Everything comes from the admin dashboard > Login > Android app update.
  if (p === '/app-version.json') return J(res, 200, { versionCode: LOGINCFG.apkVer || 0, versionName: LOGINCFG.apkName || '', url: LOGINCFG.apkUrl || DEFAULT_APK, notes: LOGINCFG.apkNotes || '' });
  if (p === '/admin/login-config/save' && req.method === 'POST') {
    return readJSON(req, res, 8000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const a = authOf(msg.h); if (!a) return denied(res, msg.h); if (a.role !== 'admin') return J(res, 403, { err: 'perm' });
      mergeLogin(msg.cfg);
      try { fs.writeFileSync(LOGIN_FILE, JSON.stringify(LOGINCFG, null, 2), { mode: 0o600 }); } catch (e) { console.error('login config save failed:', e.message); return J(res, 500, { err: 'save' }); }
      logEv('admin', '🔑 Login options updated');
      return J(res, 200, { ok: 1 });
    });
  }
  // --- rider accounts (optional): register, sign in, session, and the admin approval queue ---
  // Joining as a guest still works; an account just remembers the rider and unlocks the verified badge.
  if (p === '/accounts/config') return J(res, 200, { ok: 1, requireApproval: ACC.requireApproval });
  if (p === '/accounts/register' && req.method === 'POST') {
    return readJSON(req, res, 8000, msg => {
      if (accLimit('reg:' + ipOf(req), 10)) return J(res, 429, { err: 'slow' });
      const name = clean(msg.name, 40).trim(), mobile = normMobile(msg.mobile), pw = typeof msg.password === 'string' ? msg.password : '';
      if (name.length < 2) return J(res, 400, { err: 'name' });
      if (!mobile) return J(res, 400, { err: 'mobile' });
      if (pw.length < 8 || pw.length > 64) return J(res, 400, { err: 'password' });
      if (ACC.accounts.length >= ACC_MAX) return J(res, 400, { err: 'limit' });
      if (ACC.accounts.some(a => a.mobile === mobile)) return J(res, 409, { err: 'mobile_taken' });
      const { s, h } = pwSet(pw);
      const a = {
        id: accId(), name, nickname: clean(msg.nickname, 24).trim(), chapter: clean(msg.chapter, 40).trim(),
        bike: clean(msg.bike, 40).trim(), plate: clean(msg.plate, 16).trim().toUpperCase(), mobile, s, h,
        status: ACC.requireApproval ? 'pending' : 'auto',
        exp: clean(msg.exp, 20).trim(), ecName: clean(msg.ecName, 40).trim(), ecMobile: normMobile(msg.ecMobile) || clean(msg.ecMobile, 20).trim(),
        blood: clean(msg.blood, 8).trim(), alerts: !!msg.alerts,
        createdAt: new Date().toISOString(), decidedAt: '', decidedBy: ''
      };
      ACC.accounts.unshift(a); saveAcc();
      logEv('admin', '🪪 New rider account: ' + a.name + ' (' + a.id + ')');
      return J(res, 200, { ok: 1, status: a.status, rider: accMine(a), token: a.status === 'auto' ? newAccSession(a) : '' });
    });
  }
  if (p === '/accounts/login' && req.method === 'POST') {
    return readJSON(req, res, 4000, msg => {
      if (accLimit('log:' + ipOf(req), 20)) return J(res, 429, { err: 'slow' });
      const mobile = normMobile(msg.mobile), pw = typeof msg.password === 'string' ? msg.password : '';
      if (!mobile || !pw) return J(res, 400, { err: 'bad' });
      const a = ACC.accounts.find(x => x.mobile === mobile);
      if (!pwOk(a || ACC_DUMMY, pw)) return J(res, 403, { err: 'credentials' });
      if (a.status === 'rejected') return J(res, 403, { err: 'rejected' });
      if (a.status === 'pending') return J(res, 403, { err: 'pending' });
      return J(res, 200, { ok: 1, token: newAccSession(a), rider: accMine(a) });
    });
  }
  if (p === '/accounts/logout' && req.method === 'POST') {
    const tok = sessTok(req);
    if (tok) { const t = crypto.createHash('sha256').update(tok).digest('hex'); ACC.sessions = ACC.sessions.filter(x => x.t !== t); saveAcc(); }
    return J(res, 200, { ok: 1 });
  }
  if (p === '/accounts/me') {
    const a = sessAcc(sessTok(req));
    return J(res, 200, a ? { ok: 1, rider: accMine(a) } : { ok: 0, err: 'auth' });
  }
  if (p === '/admin/accounts') {
    if (!can(hdrH(req), 'accounts.view')) return denied(res, hdrH(req));
    const q = clean(P.get('q'), 40).trim().toLowerCase(), st = clean(P.get('status'), 12);
    let items = ACC.accounts.map(accAdmin);
    if (q) items = items.filter(a => (a.name + ' ' + a.id + ' ' + a.mobile + ' ' + a.chapter + ' ' + a.plate + ' ' + a.bike).toLowerCase().includes(q));
    if (ACC_STATUS.includes(st)) items = items.filter(a => a.status === st);
    const stats = { total: ACC.accounts.length, pending: 0, verified: 0, auto: 0, rejected: 0 };
    for (const a of ACC.accounts) if (stats[a.status] !== undefined) stats[a.status]++;
    return J(res, 200, { ok: 1, requireApproval: ACC.requireApproval, stats, items });
  }
  if (p === '/admin/accounts/decide' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      if (!can(msg.h, 'accounts.manage')) return denied(res, msg.h);
      const act = clean(msg.action, 12), who = (authOf(msg.h) || {}).name || 'Admin';
      if (act === 'approveAll') {
        let n = 0;
        for (const a of ACC.accounts) if (a.status === 'pending') { a.status = 'verified'; a.decidedAt = new Date().toISOString(); a.decidedBy = who; n++; }
        if (n) { saveAcc(); logEv('admin', '🪪 Approved ' + n + ' pending rider account' + (n === 1 ? '' : 's')); }
        return J(res, 200, { ok: 1, approved: n });
      }
      const a = ACC.accounts.find(x => x.id === clean(msg.id, 16));
      if (!a) return J(res, 404, { err: 'notfound' });
      if (act === 'delete') {
        ACC.accounts = ACC.accounts.filter(x => x !== a);
        ACC.sessions = ACC.sessions.filter(x => x.a !== a.id);
        saveAcc(); logEv('admin', '🗑️ Rider account removed: ' + a.name + ' (' + a.id + ')');
        return J(res, 200, { ok: 1, deleted: a.id });
      }
      const status = act === 'approve' ? 'verified' : act === 'reject' ? 'rejected' : act === 'pending' ? 'pending' : '';
      if (!status) return J(res, 400, { err: 'action' });
      a.status = status; a.decidedAt = new Date().toISOString(); a.decidedBy = who;
      if (status !== 'verified') ACC.sessions = ACC.sessions.filter(x => x.a !== a.id);
      saveAcc();
      logEv('admin', '🪪 Account ' + (status === 'verified' ? 'approved' : status === 'rejected' ? 'rejected' : 'set to pending') + ': ' + a.name + ' (' + a.id + ')');
      return J(res, 200, { ok: 1, rider: accAdmin(a) });
    });
  }
  if (p === '/admin/accounts/settings' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      if (!can(msg.h, 'accounts.manage')) return denied(res, msg.h);
      ACC.requireApproval = !!msg.requireApproval;
      let auto = 0;
      if (!ACC.requireApproval) for (const a of ACC.accounts) if (a.status === 'pending') { a.status = 'auto'; a.decidedAt = new Date().toISOString(); a.decidedBy = 'auto'; auto++; }
      saveAcc();
      logEv('admin', '🪪 Rider approval ' + (ACC.requireApproval ? 'ON' : 'OFF') + (auto ? ' — ' + auto + ' pending auto-approved' : ''));
      return J(res, 200, { ok: 1, requireApproval: ACC.requireApproval, autoApproved: auto });
    });
  }

  // --- room preview for the login screen (only open, unlocked, registered rooms) ---
  if (p === '/room-info') {
    const rn = roomName(P.get('room')), c = rn && ROOMCFG.get(rn);
    if (!c || c.ph || c.locked || roomExpired(c)) return J(res, 200, roomExpired(c) ? { expired: true, expiresAt: c.expiresAt } : {});
    const r = rooms.get(rn); return J(res, 200, { welcome: c.welcome || '', live: r ? r.size : 0 });
  }

  // --- is this rider number free in the room? (checked before joining) ---
  if (p === '/check') {
    const tag = clean(P.get('tag'), 4), r = rooms.get(room);
    if (!room || !/^\d{4}$/.test(tag)) return J(res, 400, { error: 'bad request' });
    if (maintBlocks() && !(r && r.get(id))) return J(res, 200, { maint: true, m: maintView() });
    if (REG.enforce && !ROOMCFG.has(room)) return J(res, 200, { unreg: true, ...regInfo() });
    { const cf = ROOMCFG.get(room), rp = clean(P.get('rp'), 64); if (cf) { if (roomExpired(cf)) return J(res, 200, { expired: true, expiresAt: cf.expiresAt || '' }); if (cf.locked) return J(res, 200, { locked: true }); if (!rpOk(rp, cf)) return J(res, 200, { pw: true, pwok: false, bad: !!rp }); } }
    if (!r) return J(res, 200, { taken: false });
    if (r.size >= ((ROOMCFG.get(room) || {}).max || MAX_PER_ROOM) && ![...r.values()].some(p => p.dv && p.dv === dv)) return J(res, 200, { full: true });
    const c = takenBy(r, '', tag, dv);
    return J(res, 200, c.taken ? { taken: true, free: freeTags(r, tag, 4) } : { taken: false });
  }

  // --- real-time ping: RTT probe + keep-alive + "does the server still know me?" ---
  if (p === '/ping') {
    const r = rooms.get(room), m = r && r.get(id);
    if (m) m.seen = Date.now();
    return J(res, 200, { k: m ? 1 : 0, n: m ? m.seq : 0, t: Date.now() });
  }

  // --- explicit leave (sendBeacon on page close) ---
  if (p === '/leave' && req.method === 'POST') {
    return readJSON(req, res, 1e3, msg => { drop(clean(msg.room, 40), clean(msg.id, 40)); res.writeHead(204); res.end(); });
  }

  // --- group chat ---
  if (p === '/chat/send' && req.method === 'POST') {
    return readJSON(req, res, 3.4e6, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.from, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      m.seen = Date.now();
      const text = clean(msg.text, 1000).trim(); let fileIn = null;
      if (msg.file && typeof msg.file === 'object' && typeof msg.file.data === 'string') {
        const buf = Buffer.from(msg.file.data, 'base64');
        if (!buf.length || buf.length > CH_FILE) return J(res, 413, { err: 'toobig' });
        let type = clean(msg.file.type, 40).toLowerCase(), img = !!(MAGIC[type] && MAGIC[type](buf));
        if (!img) type = 'application/octet-stream';
        fileIn = { name: clean(msg.file.name, 80).replace(/[\\/\r\n"]/g, '_') || 'file', type, img, buf };
      }
      if (!text && !fileIn) return J(res, 400, { err: 'empty' });
      const c = chatOf(rn), id = ++c.n, out = { id, cid: clean(msg.cid, 40), name: m.name, t: Date.now(), text, file: null };
      if (fileIn) { const fid = String(id); c.files.set(fid, fileIn); c.bytes += fileIn.buf.length; out.file = { id: fid, name: fileIn.name, type: fileIn.type, img: fileIn.img, size: fileIn.buf.length }; }
      c.msgs.push(out); STATS.chat++; { const o = rs(rn); if (o) o.chat++; }
      while (c.msgs.length > CH_MAX || c.bytes > CH_BYTES) chatDel(c, c.msgs.shift());
      r.forEach(o => push(o, 'chat', { msg: out }));
      return J(res, 200, { msg: out });
    });
  }
  if (p === '/chat/file') {
    const r = rooms.get(room), c = chats.get(room);
    if (!r || !r.get(id) || !c) { res.writeHead(404); return res.end(); }
    const f = c.files.get(clean(P.get('f'), 20));
    if (!f) { res.writeHead(404); return res.end(); }
    const h = { 'Content-Type': f.img ? f.type : 'application/octet-stream', 'Content-Length': f.buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" };
    h['Content-Disposition'] = (f.img ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name);
    res.writeHead(200, h); return res.end(f.buf);
  }
  // --- club events: attendance (check-in) + photos kept as memories ---
  if (p === '/evt/mem') {                                       // list of this room's events that have attendance or photos
    const r = rooms.get(room), m = r && r.get(id);
    if (!m) return J(res, 404, { err: 'nomember' });
    m.seen = Date.now();
    const R = EVM[room] || {};
    return J(res, 200, { events: Object.values(R).sort((a, b) => (b.date || '').localeCompare(a.date || '')).map(evmView) });
  }
  if (p === '/evt/attend' && req.method === 'POST') {
    return readJSON(req, res, 4e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.from, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      m.seen = Date.now();
      if (!msg.ev || typeof msg.ev !== 'object') return J(res, 400, { err: 'bad' });
      const e = evmEvent(rn, msg.ev); if (!e) return J(res, 400, { err: 'bad' });
      let a = e.att.find(x => x.n === m.name), fresh = false;
      if (!a) {
        if (e.att.length >= EVM_ATT_MAX) return J(res, 413, { err: 'full' });
        const lat = Number.isFinite(+msg.lat) && Math.abs(+msg.lat) <= 90 ? +msg.lat : null, lng = Number.isFinite(+msg.lng) && Math.abs(+msg.lng) <= 180 ? +msg.lng : null;
        a = { n: m.name, t: Date.now(), lat: lat != null && lng != null ? lat : null, lng: lat != null && lng != null ? lng : null }; e.att.push(a); fresh = true;
        saveEvm(); logEv('join', '✅ ' + m.name + ' attended ' + e.title.slice(0, 40));
        r.forEach((o, oid) => { if (oid !== m.id) push(o, 'club', { k: 'evm', key: e.id, v: { kind: 'att', t: e.title }, by: m.id, name: m.name }); });
      }
      return J(res, 200, { ok: 1, fresh, event: evmView(e) });
    });
  }
  if (p === '/evt/photo' && req.method === 'POST') {
    return readJSON(req, res, 2.8e6, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.from, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      m.seen = Date.now();
      const evId = tkey(msg.evId, 40), e = evId && EVM[rn] && EVM[rn][evId];
      if (!e) return J(res, 404, { err: 'noevent' });
      if (!e.att.some(x => x.n === m.name)) return J(res, 403, { err: 'notin' });      // only riders who checked in at the event can add photos
      if (e.photos.length >= EVM_PER_EVENT) return J(res, 413, { err: 'full' });
      if (evmSlow(rn + '|' + m.name)) return J(res, 429, { err: 'slow' });
      if (typeof msg.data !== 'string') return J(res, 400, { err: 'bad' });
      const buf = Buffer.from(msg.data, 'base64');
      if (!buf.length || buf.length > EVM_PHOTO_MAX) return J(res, 413, { err: 'toobig' });
      const type = ['image/jpeg', 'image/png', 'image/webp'].find(t => MAGIC[t](buf));   // magic-byte check, never trust the declared type
      if (!type) return J(res, 415, { err: 'type' });
      const pid = crypto.randomBytes(8).toString('hex');
      try { fs.mkdirSync(EVM_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(evmPhotoPath(pid), buf, { mode: 0o600 }); } catch (er) { console.error('event photo save failed:', er.message); return J(res, 500, { err: 'save' }); }
      const ph = { id: pid, n: m.name, t: Date.now(), type, size: buf.length }; e.photos.push(ph); saveEvm();
      r.forEach((o, oid) => { if (oid !== m.id) push(o, 'club', { k: 'evm', key: e.id, v: { kind: 'photo', t: e.title }, by: m.id, name: m.name }); });
      return J(res, 200, { ok: 1, photo: { id: pid, n: ph.n, t: ph.t }, event: evmView(e) });
    });
  }
  if (p === '/evt/img') {
    const r = rooms.get(room), m = r && r.get(id), pid = clean(P.get('p'), 20), evId = tkey(P.get('e'), 40);
    if (!m || !/^[a-f0-9]{16}$/.test(pid)) { res.writeHead(404); return res.end(); }
    const e = evId && EVM[room] && EVM[room][evId], ph = e && e.photos.find(x => x.id === pid);
    if (!ph) { res.writeHead(404); return res.end(); }
    let buf; try { buf = fs.readFileSync(evmPhotoPath(pid)); } catch { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': ph.type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': 'inline' });
    return res.end(buf);
  }
  if (p === '/evt/photo/del' && req.method === 'POST') {          // the rider who added it (or an admin / moderator) can remove a photo
    return readJSON(req, res, 2e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.from, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      const e = EVM[rn] && EVM[rn][tkey(msg.evId, 40)], pid = clean(msg.pid, 20), ph = e && e.photos.find(x => x.id === pid);
      if (!ph) return J(res, 404, { err: 'nophoto' });
      if (ph.n !== m.name && !(can(msg.h, 'live.room') && inScope(msg.h, rn))) return J(res, 403, { err: 'perm' });
      e.photos = e.photos.filter(x => x.id !== pid); evmDelPhoto(pid); saveEvm();
      r.forEach(o => push(o, 'club', { k: 'evm', key: e.id, v: { kind: 'del' }, by: m.id, name: m.name }));
      return J(res, 200, { ok: 1, event: evmView(e) });
    });
  }


  if (p === '/chat/clear' && req.method === 'POST') {            // admin password required, every time
    return readJSON(req, res, 1e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.id, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'live.room')) return denied(res, msg.h);
      if (!inScope(msg.h, rn)) return scopeErr(res);
      const c = chats.get(rn); if (c) { c.msgs = []; c.files.clear(); c.bytes = 0; }
      r.forEach(o => push(o, 'chatclear', { by: m.name }));
      return J(res, 200, { ok: 1 });
    });
  }

  // --- room management: password, lock, rider limit, welcome message (permission: rooms) ---
  if (p === '/admin/rooms') {
    if (!can(hdrH(req), 'rooms')) return denied(res, hdrH(req));
    purgeExpiredRooms();
    const pub = c => ({ name: c.name, pw: !!c.ph, locked: c.locked, max: c.max || 0, welcome: c.welcome || '', live: (rooms.get(c.name) || { size: 0 }).size, by: c.by || '', src: c.src || 'admin', createdAt: c.createdAt || '', lastUsed: c.lastUsed || '', joins: c.joins || 0, expDays: c.expDays || 0, expiresAt: c.expiresAt || '', daysLeft: expDaysLeft(c), expired: roomExpired(c) });
    const open = [...rooms].filter(([n]) => !ROOMCFG.has(n) && inScope(hdrH(req), n)).map(([n, r]) => ({ name: n, live: r.size }));
    return J(res, 200, { defaultMax: MAX_PER_ROOM, rooms: [...ROOMCFG.values()].filter(c => inScope(hdrH(req), c.name)).map(pub), open, policy: { enforce: REG.enforce, hasKey: !!REG.createPh, contactLabel: REG.contactLabel, contactUrl: REG.contactUrl }, admin: authOf(hdrH(req)).role === 'admin', scoped: !!roomsOf(hdrH(req)), myRooms: roomsOf(hdrH(req)) || [] });
  }
  if (p === '/admin/rooms/save' && req.method === 'POST') {
    return readJSON(req, res, 3000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'rooms')) return denied(res, msg.h);
      const name = roomName(msg.name); if (!name) return J(res, 400, { err: 'name' });
      const ph = typeof msg.ph === 'string' && HEXHASH.test(msg.ph) ? msg.ph.toLowerCase() : '';
      const old = ROOMCFG.get(name), isNew = !old;
      if (roomsOf(msg.h) && (isNew || !inScope(msg.h, name))) return scopeErr(res);   // a room moderator edits only the rooms given to them
      if (isNew && ROOMCFG.size >= 500) return J(res, 400, { err: 'limit' });
      const c = old || { name, ph: '', locked: false, max: 0, welcome: '', createdAt: new Date().toISOString(), by: ACTOR || 'Admin', src: 'admin', lastUsed: '', joins: 0, expDays: 0, expiresAt: '' };
      const before = c.ph + '|' + c.locked;
      if (ph) c.ph = ph; else if (msg.clearPw) c.ph = '';
      if (typeof msg.locked === 'boolean') c.locked = msg.locked;
      if ('max' in msg) c.max = Math.min(MAX_PER_ROOM, Math.max(0, Math.floor(+msg.max) || 0)) < 2 ? 0 : Math.min(MAX_PER_ROOM, Math.floor(+msg.max));
      if ('welcome' in msg) c.welcome = clean(msg.welcome, 200).trim();
      if ('expDays' in msg) {
        const d = cleanExpDays(msg.expDays); c.expDays = d;
        if (!d) c.expiresAt = '';
        else if (isNew || !expTime(c) || d !== expDaysLeft(c)) c.expiresAt = new Date(Date.now() + d * DAY_MS).toISOString();
      }
      ROOMCFG.set(name, c);
      if (!saveRoomsCfg()) return J(res, 500, { err: 'save' });
      logEv('admin', '🚪 Room ' + name + (isNew ? ' created' : ' updated') + (c.ph ? ' (password)' : ' (open)') + (c.locked ? ' (locked)' : '') + (c.expiresAt ? ' (expires ' + String(c.expiresAt).slice(0, 10) + ')' : ''));
      let kicked = 0;
      if (msg.kick && (before !== c.ph + '|' + c.locked || isNew)) { const r = rooms.get(name); if (r) { [...r.keys()].forEach(id => { drop(name, id); kicked++; }); } }
      return J(res, 200, { ok: 1, kicked });
    });
  }
  if (p === '/admin/rooms/del' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'rooms')) return denied(res, msg.h);
      const name = roomName(msg.name); if (roomsOf(msg.h)) return scopeErr(res); if (!ROOMCFG.has(name)) return J(res, 404, { err: 'notfound' });
      ROOMCFG.delete(name); saveRoomsCfg(); logEv('admin', '🚪 Room ' + name + (REG.enforce ? ' unregistered (riders can no longer enter)' : ' settings removed (now open)'));
      if (REG.enforce) { const r = rooms.get(name); if (r) [...r.keys()].forEach(id => drop(name, id)); }
      return J(res, 200, { ok: 1 });
    });
  }

  // --- registration policy (admin only): registered-rooms-only switch, room creation password, Contact Developer link ---
  if (p === '/admin/policy/save' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const a = authOf(msg.h); if (!a) return denied(res, msg.h); if (a.role !== 'admin') return J(res, 403, { err: 'perm' });
      const url = clean(msg.contactUrl, 300).trim(); if (!okContact(url)) return J(res, 400, { err: 'url' });
      if (typeof msg.enforce === 'boolean') REG.enforce = msg.enforce;
      if (typeof msg.key === 'string' && HEXHASH.test(msg.key)) REG.createPh = msg.key.toLowerCase(); else if (msg.clearKey) REG.createPh = '';
      if ('contactUrl' in msg) REG.contactUrl = url;
      if ('contactLabel' in msg) REG.contactLabel = clean(msg.contactLabel, 40).trim() || 'Contact Developer';
      if (!savePolicy()) return J(res, 500, { err: 'save' });
      logEv('admin', '🛡️ Room registration ' + (REG.enforce ? 'required' : 'OFF (any room code works)') + (REG.createPh ? ', creation password set' : ', no creation password') + (REG.contactUrl ? ', contact link set' : ''));
      return J(res, 200, { ok: 1 });
    });
  }

  // --- moderator accounts (admin only) ---
  if (p === '/admin/mods') {
    if (!okHash(hdrH(req))) return J(res, 403, { err: 'auth' });
    return J(res, 200, { perms: Object.entries(PERMS).map(([id, v]) => ({ id, group: v[0], label: v[1] })), mods: MODS.map(m => ({ id: m.id, name: m.name, active: m.active, perms: m.perms || [], rooms: m.rooms || [], createdAt: m.createdAt })), roomList: [...new Set([...ROOMCFG.keys(), ...rooms.keys()])].sort() });
  }
  if (p === '/admin/mods/save' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!okHash(msg.h)) return J(res, 403, { err: 'auth' });
      const name = clean(msg.name, 40).trim(); if (!name) return J(res, 400, { err: 'name' });
      const perms = [...new Set((Array.isArray(msg.perms) ? msg.perms : []).filter(x => typeof x === 'string' && PERMS[x]))];
      const ph = typeof msg.ph === 'string' && HEXHASH.test(msg.ph) ? msg.ph.toLowerCase() : '';
      let m = msg.id ? MODS.find(x => x.id === clean(msg.id, 40)) : null;
      if (msg.id && !m) return J(res, 404, { err: 'notfound' });
      if (!m && !ph) return J(res, 400, { err: 'password' });
      if (MODS.some(x => x !== m && x.name.toLowerCase() === name.toLowerCase())) return J(res, 409, { err: 'name_taken' });
      if (ph && (ph === RADIO_HASH || MODS.some(x => x !== m && x.h === ph))) return J(res, 409, { err: 'password_taken' });
      if (!m) { if (MODS.length >= 50) return J(res, 400, { err: 'limit' }); m = { id: crypto.randomUUID().slice(0, 12), createdAt: new Date().toISOString(), active: true }; MODS.push(m); logEv('admin', '🧑‍✈️ Added moderator ' + name); }
      else logEv('admin', '🧑‍✈️ Updated moderator ' + name);
      m.name = name; m.perms = perms; if ('rooms' in msg) m.rooms = cleanModRooms(msg.rooms); if (ph) m.h = ph; if (typeof msg.active === 'boolean') m.active = msg.active;
      if (!saveMods()) return J(res, 500, { err: 'save' });
      return J(res, 200, { ok: 1 });
    });
  }
  if (p === '/admin/mods/del' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!okHash(msg.h)) return J(res, 403, { err: 'auth' });
      const m = MODS.find(x => x.id === clean(msg.id, 40)); if (!m) return J(res, 404, { err: 'notfound' });
      MODS = MODS.filter(x => x !== m); saveMods(); logEv('admin', '🧑‍✈️ Removed moderator ' + m.name);
      return J(res, 200, { ok: 1 });
    });
  }

  // --- protected admin dashboard + rider moderation ---
  if (p === '/admin/stats') {
    if (!can(hdrH(req), 'live.view')) return denied(res, hdrH(req));
    const active = [...rooms].filter(([room]) => inScope(hdrH(req), room)).map(([room, r]) => ({ room, count: r.size, riders: [...r].map(([rid, m]) => ({ id: rid, name: m.name, idleSeconds: Math.max(0, Math.floor((Date.now() - m.seen) / 1000)) })) }));
    const mu = process.memoryUsage();
    return J(res, 200, { uptimeSeconds: Math.floor(process.uptime()), roomCount: active.length, riderCount: active.reduce((n, r) => n + r.count, 0), maxPerRoom: MAX_PER_ROOM, rooms: active.map(a => ({ ...a, chat: (chats.get(a.room) || { msgs: [] }).msgs.length })), stats: STATS, mem: Math.round(mu.rss / 1048576), heap: Math.round(mu.heapUsed / 1048576), node: process.version, ver: APP_VER, roomStats: roomStatRows(), news: NEWS.length, members: CLUB.members.length, rides: CLUB.rides.length, sosOpen: CLUB.sos.length,
      sosOpenN: CLUB.sos.filter(x => x.status === 'Open').length, sosOpenList: CLUB.sos.filter(x => x.status === 'Open').slice(-3).reverse().map(x => ({ name: x.name, type: x.type, room: x.room, at: x.createdAt })),
      turn: turnInfo(), persistent: !!process.env.DATA_DIR, sched: SCHED.length,
      transport: (() => { let s = 0, l = 0; rooms.forEach(r => r.forEach(m => { if (m.sse) s++; else l++; })); return { sse: s, poll: l }; })() });
  }
  if (p === '/admin/stats.csv') {
    if (!can(hdrH(req), 'live.view')) return denied(res, hdrH(req));
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const csv = '\uFEFF' + ['Room,Rides (joins),Unique users,Peak riders,Total km,Top speed kph,Chat messages,SOS,First used,Last used'].concat(roomStatRows().filter(r => inScope(hdrH(req), r.room)).map(r => [q(r.room), r.joins, r.users, r.peak, r.km, r.top, r.chat, r.sos, q(r.first ? new Date(r.first).toISOString() : ''), q(r.last ? new Date(r.last).toISOString() : '')].join(','))).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sprint-room-stats.csv"', 'Cache-Control': 'no-store' }); return res.end(csv);
  }
  if (p === '/admin/export') {
    if (!can(hdrH(req), 'backup')) return denied(res, hdrH(req));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="sprint-intercom-full-export.json"', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(fullExport(), null, 2));
  }
  // --- full backup: download everything / list saved copies / import ---
  if (p === '/admin/backup') {
    const a = authOf(hdrH(req)); if (!a || !can(hdrH(req), 'backup')) return denied(res, hdrH(req));
    const full = P.get('full') === '1' && a.role === 'admin', secrets = (full || P.get('secrets') === '1') && a.role === 'admin', incAdmin = (full || P.get('admin') === '1') && a.role === 'admin', fname = full && P.get('restore') === '1' ? 'sprint-restore.json' : 'sprint-intercom-full-backup-' + new Date().toISOString().slice(0, 10) + (secrets ? '-WITH-PASSWORDS' : '') + '.json';
    logEv('admin', '💾 Full backup downloaded' + (secrets ? ' (with password hashes)' : ''));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + fname + '"', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(collectBackup(secrets, incAdmin)));
  }
  if (p === '/admin/backups') {
    if (!can(hdrH(req), 'backup')) return denied(res, hdrH(req));
    let files = []; try { files = fs.readdirSync(BK_DIR).filter(x => BK_FILE_RE.test(x)).map(x => { const st = fs.statSync(path.join(BK_DIR, x)); return { name: x, size: st.size, at: st.mtimeMs }; }).sort((a, b) => b.at - a.at); } catch {}
    return J(res, 200, { files, counts: backupCounts(collectBackup(true, false).data), persistent: !!process.env.DATA_DIR, coverage: backupCoverage(), isAdmin: !!okHash(hdrH(req)), keep: 30 });
  }
  if (p === '/admin/backup-file') {
    if (!okHash(hdrH(req))) return denied(res, hdrH(req));      // saved copies hold password hashes: admin only
    const n = String(P.get('name') || ''); if (!BK_FILE_RE.test(n)) return J(res, 400, { err: 'bad_name' });
    let buf; try { buf = fs.readFileSync(path.join(BK_DIR, n)); } catch { return J(res, 404, { err: 'none' }); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + n + '"', 'Cache-Control': 'no-store' }); return res.end(buf);
  }
  if (p === '/admin/backup-now' && req.method === 'POST') {          // save a copy on the server right now (manual-YYYYMMDD-HHMMSS.json, last 15 kept)
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const isAdmin = !!okHash(msg.h);
      if (!can(msg.h, 'backup')) return denied(res, msg.h);
      try { saveRS(); saveAct(); let k = 0, name; do { name = 'manual-' + stampNow(k++) + '.json'; } while (fs.existsSync(path.join(BK_DIR, name)) && k < 120);   // never overwrite an earlier copy
      writeBackup(name, isAdmin, isAdmin); keepNewest(/^manual-\d{8}-\d{6}\.json$/, 15); logEv('admin', '💾 Backup saved on server: ' + name); return J(res, 200, { ok: 1, name }); }
      catch (e) { console.error('manual backup failed:', e.message); return J(res, 500, { err: 'save' }); }
    });
  }
  if (p === '/admin/backup-delete' && req.method === 'POST') {       // admin only
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!okHash(msg.h)) return denied(res, msg.h);
      const n = String(msg.name || ''); if (!BK_FILE_RE.test(n)) return J(res, 400, { err: 'bad_name' });
      try { fs.unlinkSync(path.join(BK_DIR, n)); } catch { return J(res, 404, { err: 'none' }); }
      logEv('admin', '🗑️ Saved backup deleted: ' + n); return J(res, 200, { ok: 1 });
    });
  }
  if (p === '/admin/log.csv') {
    if (!can(hdrH(req), 'logs.view')) return denied(res, hdrH(req));
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const csv = '\uFEFF' + ['Time,Type,Text'].concat(LOG.map(e => [q(new Date(e.t).toISOString()), q(e.type), q(e.text)].join(','))).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sprint-activity-log.csv"', 'Cache-Control': 'no-store' }); return res.end(csv);
  }
  if (p === '/admin/restore' && req.method === 'POST') {
    return readJSON(req, res, 30e6, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const isAdmin = !!okHash(msg.h);
      if (!can(msg.h, 'backup')) return denied(res, msg.h);
      let b = msg.backup;
      if (msg.file) { const n = String(msg.file); if (!BK_FILE_RE.test(n)) return J(res, 400, { err: 'bad_name' }); try { b = JSON.parse(fs.readFileSync(path.join(BK_DIR, n), 'utf8')); } catch { return J(res, 404, { err: 'none' }); } }
      const norm = normalizeBackup(b); if (!norm) return J(res, 400, { err: 'bad_backup' });
      if (msg.dry) return J(res, 200, { ok: 1, dry: 1, parts: norm.parts, secrets: norm.secrets, integrity: norm.integrity, exportedAt: norm.exportedAt, version: norm.version, counts: backupCounts(norm.data) });
      const want = (Array.isArray(msg.parts) ? msg.parts : norm.parts).filter(x => BK_PARTS.includes(x));
      if (!want.length) return J(res, 400, { err: 'nothing' });
      const snap = preRestoreSnapshot();
      const r = applyBackup(norm, want, isAdmin);
      logEv('admin', '♻️ Backup imported: ' + (r.done.join(', ') || 'nothing'));
      rooms.forEach(rm => rm.forEach(o => { push(o, 'site', { cfg: SITE }); if (r.done.includes('maint')) push(o, 'maint', { m: maintView() }); }));
      return J(res, 200, { ok: 1, applied: r.done, skipped: r.skipped, snapshot: snap });
    });
  }
  if (p === '/admin/log') {
    if (!can(hdrH(req), 'logs.view')) return denied(res, hdrH(req));
    return J(res, 200, { log: LOG });
  }
  if (p === '/admin/log/clear' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => { if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' }); if (!can(msg.h, 'logs.clear')) return denied(res, msg.h); LOG.length = 0; logEv('admin', 'Activity log cleared'); return J(res, 200, { ok: 1 }); });
  }
  if (p === '/admin/bcstyle') {
    if (req.method === 'POST') return readJSON(req, res, 1000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'broadcast')) return denied(res, msg.h);
      if (!BC_STYLES.includes(msg.style)) return J(res, 400, { err: 'bad' });
      BCSTYLE = msg.style; try { fs.writeFileSync(BCST_FILE, JSON.stringify({ style: BCSTYLE })); } catch (e) { console.error('pop-up style save failed:', e.message); }
      logEv('admin', '🎨 Pop-up style set to ' + BCSTYLE); return J(res, 200, { style: BCSTYLE });
    });
    if (!can(hdrH(req), 'broadcast')) return denied(res, hdrH(req));
    return J(res, 200, { style: BCSTYLE });
  }
  if (p === '/admin/broadcast' && req.method === 'POST') {
    return readJSON(req, res, 4000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'broadcast')) return denied(res, msg.h);
      const text = clean(msg.text, 400).trim(); if (!text) return J(res, 400, { err: 'empty' });
      const level = ['info', 'warn', 'urgent'].includes(msg.level) ? msg.level : 'info', only = clean(msg.room, 40), sc = roomsOf(msg.h);
      if (sc && only && !sc.includes(roomName(only))) return scopeErr(res);   // room moderator: own rooms only
      const style = BC_STYLES.includes(msg.style) ? msg.style : BCSTYLE;
      let sent = 0; const d = { text, level, style, t: Date.now() };
      rooms.forEach((r, rn) => { if (only && rn !== only) return; if (sc && !sc.includes(rn)) return; r.forEach(o => { push(o, 'bcast', d); sent++; }); });
      STATS.bcast++; logEv('admin', '📢 Broadcast (' + level + ') to ' + (only || (sc ? 'my rooms' : 'all rooms')) + ': ' + text.slice(0, 60));
      return J(res, 200, { sent });
    });
  }
  if (p === '/admin/sched') {
    if (!can(hdrH(req), 'broadcast')) return denied(res, hdrH(req));
    const sc = roomsOf(hdrH(req));
    return J(res, 200, { items: SCHED.filter(x => !sc || (x.room && sc.includes(x.room))).sort((a, b) => a.at - b.at), now: Date.now() });
  }
  if (p === '/admin/sched/add' && req.method === 'POST') {
    return readJSON(req, res, 4000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'broadcast')) return denied(res, msg.h);
      const text = clean(msg.text, 400).trim(); if (!text) return J(res, 400, { err: 'empty' });
      const at = Math.floor(+msg.at); if (!Number.isFinite(at) || at < Date.now() - 30000 || at > Date.now() + 90 * 86400000) return J(res, 400, { err: 'time' });
      if (SCHED.length >= 50) return J(res, 400, { err: 'full' });
      const only = clean(msg.room, 40), sc = roomsOf(msg.h);
      if (sc && (!only || !sc.includes(roomName(only)))) return scopeErr(res);        // room moderators: their own rooms only
      const it = { id: crypto.randomUUID(), text, level: ['info', 'warn', 'urgent'].includes(msg.level) ? msg.level : 'info', room: only, at, by: ACTOR || 'Admin', style: BC_STYLES.includes(msg.style) ? msg.style : '' };
      SCHED.push(it); saveSched(); logEv('admin', '⏰ Broadcast scheduled for ' + new Date(at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC: ' + text.slice(0, 50));
      return J(res, 200, { ok: 1, id: it.id });
    });
  }
  if (p === '/admin/sched/del' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'broadcast')) return denied(res, msg.h);
      const sc = roomsOf(msg.h), id = clean(msg.id, 64), n = SCHED.length;
      SCHED = SCHED.filter(x => !(x.id === id && (!sc || (x.room && sc.includes(x.room)))));
      if (SCHED.length !== n) saveSched();
      return J(res, 200, { ok: 1, removed: n - SCHED.length });
    });
  }
  if (p === '/admin/room' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!(can(msg.h, 'live.room') || can(msg.h, 'rooms'))) return denied(res, msg.h);
      const rn = clean(msg.room, 40), r = rooms.get(rn); if (!inScope(msg.h, rn)) return scopeErr(res); if (!r) return J(res, 404, { err: 'notfound' });
      if (msg.action === 'close') { [...r.keys()].forEach(id => drop(rn, id)); logEv('admin', '⛔ Closed room ' + rn); return J(res, 200, { ok: 1 }); }
      if (msg.action === 'clearchat') { const c = chats.get(rn); if (c) { c.msgs = []; c.files.clear(); c.bytes = 0; } r.forEach(o => push(o, 'chatclear', { by: 'Admin' })); logEv('admin', '🧹 Cleared chat in ' + rn); return J(res, 200, { ok: 1 }); }
      return J(res, 400, { err: 'bad' });
    });
  }
  if (p === '/admin/kick' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'live.kick')) return denied(res, msg.h);
      const rn = clean(msg.room, 40), rid = clean(msg.riderId, 40), r = rooms.get(rn);
      if (!inScope(msg.h, rn)) return scopeErr(res);
      if (!r || !r.has(rid)) return J(res, 404, { err: 'notfound' });
      logEv('admin', '👢 Kicked ' + ((r.get(rid) || {}).name || rid) + ' from ' + rn);
      drop(rn, rid);
      return J(res, 200, { ok: 1 });
    });
  }

  // --- persistent club operations: member directory, rides, SOS and backup ---
  if (p === '/club/data') {
    if (!can(hdrH(req), 'club.view')) return denied(res, hdrH(req));
    return J(res, 200, { members: CLUB.members, rides: CLUB.rides, sos: CLUB.sos, updatedAt: CLUB.updatedAt || null });
  }
  if (p === '/club/save' && req.method === 'POST') {
    return readJSON(req, res, 2e6, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'club.edit')) return denied(res, msg.h);
      if (msg.members) CLUB.members = clubClean(msg.members, 'members');
      if (msg.rides) CLUB.rides = clubClean(msg.rides, 'rides');
      if (msg.sos) CLUB.sos = Array.isArray(msg.sos) ? msg.sos.slice(-500) : CLUB.sos;
      CLUB.updatedAt = new Date().toISOString(); saveClub(); return J(res, 200, { ok: 1, updatedAt: CLUB.updatedAt });
    });
  }
  if (p === '/club/sos' && req.method === 'POST') {
    return readJSON(req, res, 4000, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.id, 40));
      if (!m) return J(res, 403, { err: 'nomember' });                    // only a rider who is really in the room may raise an SOS
      if (sosLimit(ipOf(req), m.id)) return J(res, 429, { err: 'slow' }); // stops spam from flooding out real emergencies
      m.seen = Date.now();
      const item = { id: crypto.randomUUID(), name: m.name || 'Rider', room: rn, type: ['Accident','Breakdown','Medical','Road hazard','Other'].includes(msg.type) ? msg.type : 'Emergency', message: clean(msg.message,300), lat: Number.isFinite(+msg.lat) ? +msg.lat : null, lon: Number.isFinite(+msg.lon) ? +msg.lon : null, createdAt: new Date().toISOString(), status: 'Open' };
      STATS.sos++; { const o = rs(rn); if (o) o.sos++; } logEv('sos', '🆘 ' + item.name + ' - ' + item.type + ' (' + rn + ')');
      CLUB.sos.push(item); CLUB.sos = CLUB.sos.slice(-500); saveClub();
      r.forEach(o => push(o, 'sos', { sid: item.id, from: m.id, name: item.name, type: item.type, message: item.message, lat: item.lat, lon: item.lon, t: Date.now() }));   // active alert to everyone in the room
      return J(res, 200, { ok: 1, id: item.id });
    });
  }
  if (p === '/club/sos/ack' && req.method === 'POST') {
    return readJSON(req, res, 1000, msg => {
      const r = rooms.get(clean(msg.room, 40)), m = r && r.get(clean(msg.id, 40));
      if (!m) return J(res, 403, { err: 'nomember' });
      if (sosLimit(ipOf(req), m.id + ':ack', 30)) return J(res, 429, { err: 'slow' });
      r.forEach(o => push(o, 'sosack', { sid: clean(msg.sid, 64), by: m.name, byId: m.id }));
      return J(res, 200, { ok: 1 });
    });
  }
  if (p === '/club/backup') {
    if (!can(hdrH(req), 'backup')) return denied(res, hdrH(req));
    res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Content-Disposition':'attachment; filename="sprint-intercom-backup.json"', 'Cache-Control':'no-store' }); return res.end(JSON.stringify({ version:1, exportedAt:new Date().toISOString(), club:CLUB, site:SITE }, null, 2));
  }
  if (p === '/club/restore' && req.method === 'POST') {
    return readJSON(req, res, 2e6, msg => { if (!can(msg.h, 'backup')) return denied(res, msg.h); const d=msg.club||msg; if(!d || !Array.isArray(d.members)||!Array.isArray(d.rides)) return J(res,400,{err:'bad_backup'}); CLUB={members:clubClean(d.members,'members'),rides:clubClean(d.rides,'rides'),sos:Array.isArray(d.sos)?d.sos.slice(-500):[],updatedAt:new Date().toISOString()}; saveClub(); return J(res,200,{ok:1}); });
  }

  // --- notifications (everyone can read, only admin can post / delete) ---
  if (p === '/news/get') return J(res, 200, { items: NEWS });
  if (p === '/news/add' && req.method === 'POST') {
    return readJSON(req, res, 8e3, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'posts')) return denied(res, msg.h);
      const title = clean(msg.title, 90).trim(), body = clean(msg.body, 1200).trim();
      if (!title) return J(res, 400, { err: 'title' });
      const item = { id: crypto.randomUUID().slice(0, 12), type: NEWS_TYPES.includes(msg.type) ? msg.type : 'post', title, body, when: clean(msg.when, 40).trim(), where: clean(msg.where, 120).trim(), t: Date.now() };
      NEWS.unshift(item); NEWS = NEWS.slice(0, 100); saveNews(); STATS.posts++; logEv('admin', '📣 Posted: ' + title.slice(0, 60));
      rooms.forEach(r => r.forEach(o => push(o, 'news', { item })));
      return J(res, 200, { item, items: NEWS });
    });
  }
  if (p === '/news/del' && req.method === 'POST') {
    return readJSON(req, res, 1e3, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'posts')) return denied(res, msg.h);
      const id = clean(msg.id, 40); NEWS = NEWS.filter(x => x.id !== id); saveNews(); logEv('admin', '🗑️ Deleted a post');
      rooms.forEach(r => r.forEach(o => push(o, 'news', { del: id })));
      return J(res, 200, { items: NEWS });
    });
  }
  // --- Under Maintenance / Update notice ---
  if (p === '/maint/get') return J(res, 200, { m: maintView() });
  if (p === '/admin/maint') {
    if (!can(hdrH(req), 'maint')) return denied(res, hdrH(req));
    return J(res, 200, { cfg: MAINT, live: maintLive(), riders: totalRiders() });
  }
  if (p === '/admin/maint/save' && req.method === 'POST') {
    return readJSON(req, res, 6000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'maint')) return denied(res, msg.h);
      const was = maintBlocks(), by = ACTOR || 'Admin';
      const c = maintClean(msg.cfg);
      if (c.on && c.until && Date.parse(c.until) <= Date.now()) return J(res, 400, { err: 'past' });
      c.updatedAt = new Date().toISOString(); c.by = by;
      MAINT = c;
      if (!saveMaint()) return J(res, 500, { err: 'save' });
      logEv('admin', c.on ? (c.mode === 'maint' ? '🚧 Under Maintenance ON' + (c.until ? ' until ' + c.until : '') : '🆕 Update notice ON' + (c.version ? ' (' + c.version + ')' : '')) : '✅ Maintenance / update notice OFF');
      let kicked = 0;
      const view = maintView();
      if (maintLive()) {
        rooms.forEach(r => r.forEach(o => push(o, 'maint', { m: view })));          // riders inside see the notice right away
        if (c.mode === 'maint' && c.kick) {
          [...rooms.keys()].forEach(rn => { const r = rooms.get(rn); if (r) [...r.keys()].forEach(id => { drop(rn, id); kicked++; }); });
        }
      } else if (was || msg.announceOff) {
        rooms.forEach(r => r.forEach(o => push(o, 'maint', { m: view })));          // switched off: clients clear the notice
      }
      return J(res, 200, { ok: 1, cfg: MAINT, live: maintLive(), kicked });
    });
  }
  // --- website customization (admin only to change) ---
  if (p === '/site/get') return J(res, 200, { cfg: SITE });
  if (p === '/site/set' && req.method === 'POST') {
    return readJSON(req, res, 1e4, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!can(msg.h, 'site')) return denied(res, msg.h);
      SITE = msg.reset ? {} : cleanSite(msg.cfg); logEv('admin', msg.reset ? '🎨 Site look reset' : '🎨 Site look updated');
      try { fs.writeFileSync(SITE_FILE, JSON.stringify(SITE)); } catch {}
      rooms.forEach(r => r.forEach(o => push(o, 'site', { cfg: SITE })));
      return J(res, 200, { cfg: SITE });
    });
  }
  // --- password recovery: requires the separate high-entropy recovery key ---
  if (p === '/admin/recover' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      const ip = ipOf(req);
      if (badLimit(ip)) return J(res, 429, { err: 'slow' });
      const key = String(msg.recoveryKey || '').slice(0, 256);
      const supplied = crypto.createHash('sha256').update(key).digest('hex');
      const nh = String(msg.newHash || '').toLowerCase();
      if (!ADMIN_RECOVERY_HASH || !key || !HEXHASH.test(nh)) return J(res, 403, { err: 'recovery' });
      const a = Buffer.from(supplied, 'hex'), b = Buffer.from(ADMIN_RECOVERY_HASH, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return J(res, 403, { err: 'recovery' });
      RADIO_HASH = nh;
      try { fs.writeFileSync(ADMIN_FILE, JSON.stringify({ h: nh }, null, 2), { mode: 0o600 }); }
      catch (e) { console.error('admin password recovery save failed:', e.message); return J(res, 500, { err: 'save' }); }
      return J(res, 200, { ok: 1 });
    });
  }

  // --- change the admin password: needs the CURRENT password hash, new one is saved to admin.json ---
  if (p === '/admin/password' && req.method === 'POST') {
    return readJSON(req, res, 2000, msg => {
      if (badLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      if (!okHash(msg.h)) return J(res, 403, { err: 'auth' });
      const nh = String(msg.newHash || '').toLowerCase();
      if (!HEXHASH.test(nh)) return J(res, 400, { err: 'bad' });
      RADIO_HASH = nh; logEv('admin', '🔑 Admin password changed');
      try { fs.writeFileSync(ADMIN_FILE, JSON.stringify({ h: nh })); } catch {}
      return J(res, 200, { ok: 1 });
    });
  }
  // --- Tuning results: save a finished race, list everybody's results, delete your own ---
  if (p === '/tune/submit' && req.method === 'POST') {
    return readJSON(req, res, 6000, m => {
      const uid = tstr(m.uid, 64); if (uid.length < 8) return J(res, 400, { err: 'uid' });
      if (tuneLimit(ipOf(req)) || tuneLimit('u' + uid)) return J(res, 429, { err: 'slow' });
      const bike = tkey(m.bike, 12), dist = +m.dist, name = tstr(m.name, 24);
      if (!/^[a-z0-9]{2,12}$/.test(bike) || !TUNE_DISTS.includes(dist) || !name) return J(res, 400, { err: 'bad' });
      const time = tnum(m.time, dist / 60, 300), st = tnum(m.st, dist / 60, 300), v = tnum(m.v, 0, 400), s = tuneSetup(m.s);
      if (time == null || st == null || v == null || !s || time < st * 0.55) return J(res, 400, { err: 'implausible' });
      const e = { id: crypto.randomBytes(5).toString('hex'), uid, name, t: Date.now(), bike, dist, mode: m.mode === 'manual' ? 'manual' : 'auto', time: +time.toFixed(2), st: +st.toFixed(2), v: +v.toFixed(1), res: ['win', 'lose', 'tie'].includes(m.res) ? m.res : 'lose', rn: tstr(m.rn, 32), rt: tnum(m.rt, 0, 300) == null ? 0 : +(+m.rt).toFixed(2), s };
      const sj = JSON.stringify(s), dup = TUNE.find(x => x.uid === uid && x.bike === bike && x.dist === dist && x.mode === e.mode && x.time === e.time && Date.now() - x.t < 60000 && JSON.stringify(x.s) === sj);
      if (dup) { const r = tuneRank(dup); return J(res, 200, { ok: 1, dup: 1, id: dup.id, rank: r.rank, total: r.total }); }
      const prev = TUNE.filter(x => x.uid === uid && tuneCat(x) === tuneCat(e)), pb = !prev.length || e.time < Math.min(...prev.map(x => x.time));
      TUNE.unshift(e);
      const mine = TUNE.filter(x => x.uid === uid);
      if (mine.length > TUNE_PER) {   // keep each rider's newest runs, but never throw away their best run of a category
        const best = new Map(); mine.forEach(x => { const k = tuneCat(x), b = best.get(k); if (!b || x.time < b.time) best.set(k, x); });
        const keep = new Set([...best.values()].map(x => x.id)); let room = Math.max(0, TUNE_PER - keep.size); const drop = new Set();
        mine.forEach(x => { if (keep.has(x.id)) return; if (room > 0) room--; else drop.add(x.id); });
        if (drop.size) TUNE = TUNE.filter(x => !drop.has(x.id));
      }
      if (TUNE.length > TUNE_MAX) TUNE.length = TUNE_MAX;
      saveTune(); const r = tuneRank(e);
      return J(res, 200, { ok: 1, id: e.id, rank: r.rank, total: r.total, pb });
    });
  }
  if (p === '/tune/list' && req.method === 'POST') {
    return readJSON(req, res, 600, m => {
      const k = 'l' + ipOf(req), n = Date.now(), h = (tuneHits.get(k) || []).filter(t => n - t < 60000); h.push(n); tuneHits.set(k, h);
      if (h.length > 60) return J(res, 429, { err: 'slow' });
      const me = tstr(m.uid, 64);
      return J(res, 200, { list: TUNE.map(e => tunePub(e, me)), n: TUNE.length, now: n });
    });
  }
  if (p === '/tune/del' && req.method === 'POST') {
    return readJSON(req, res, 600, m => {
      if (tuneLimit(ipOf(req))) return J(res, 429, { err: 'slow' });
      const uid = tstr(m.uid, 64), id = tstr(m.id, 20), i = TUNE.findIndex(x => x.id === id && uid && x.uid === uid);
      if (i < 0) return J(res, 404, { err: 'none' });
      TUNE.splice(i, 1); saveTune(); return J(res, 200, { ok: 1 });
    });
  }
  // --- free wheel: the server picks the winner so every rider sees the same result ---
  if (p === '/wheel/spin' && req.method === 'POST') {
    return readJSON(req, res, 1e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.id, 40));
      if (!m) return J(res, 404, { err: 'nomember' });
      if (!isLeader(m)) return J(res, 200, { nolead: 1 });   // only the Ride Leader can spin
      const now = Date.now(); if (now - (wheels.get(rn) || 0) < 9400) return J(res, 200, { busy: 1 });   // shuffle + wind-up + 6 s spin + landing
      wheels.set(rn, now);
      const list = shuf([...new Map([...r].map(([id, o]) => [id, { id, name: o.name }])).values()]), out = { list, win: crypto.randomInt(list.length), by: m.name, t: now, shuf: 1 };   // auto-shuffle: the slices are re-ordered on every spin
      r.forEach(o => push(o, 'wheel', out));
      return J(res, 200, { ok: 1 });
    });
  }

  // --- Racing Na!: the server decides the finishing order so every rider sees the same race ---
  // Auto-shuffle: the grid order is re-shuffled on every race. The winner of a race becomes a spectator (out of the next races) and gets a "Claim Prize" button.
  if (p === '/race/start' && req.method === 'POST') {
    return readJSON(req, res, 1e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), m = r && r.get(clean(msg.id, 40)), mid = clean(msg.id, 40);
      if (!m) return J(res, 404, { err: 'nomember' });
      if (!isLeader(m)) return J(res, 200, { nolead: 1 });   // only the Ride Leader can start a race
      const now = Date.now(); if (now - (races.get(rn) || 0) < (9 + RACE_SECONDS + 14) * 1000) return J(res, 200, { busy: 1 });   // 9 s intro + race + podium
      let sp = spects.get(rn); if (!sp) { sp = new Map(); spects.set(rn, sp); }
      const all = [...r].map(([id, o]) => ({ id, name: o.name })); let avail = all.filter(x => !sp.has(x.id)), reset = 0;
      // (a Leader who already won is a spectator but may still press Start: they run the race for the others, otherwise nobody could start the next one)
      if (avail.length < 2) { if (all.length >= 2 && sp.size) { sp.clear(); avail = all; reset = 1; } else return J(res, 200, { few: 1 }); }   // everybody already won once -> new round
      races.set(rn, now);
      const list = shuf(avail), n = list.length, rank = shuf([...Array(n).keys()]);
      const gap = Math.min(0.32, 2.4 / Math.max(1, n - 1)), fin = new Array(n); rank.forEach((idx, pos) => { fin[idx] = +(RACE_SECONDS + pos * gap + Math.random() * gap * 0.55).toFixed(2); });
      const w = list[rank[0]].id, out = { list, fin, seed: crypto.randomInt(1, 2147483647), by: m.name, t: now, w, reset, shuf: 1, spec: [...sp.keys()], cl: [...sp].filter(e => e[1].c).map(e => e[0]) };
      sp.set(w, { c: 0, at: now + (9 + fin[rank[0]]) * 1000 });   // official once the winner crosses the line: only then can the prize be claimed
      r.forEach(o => push(o, 'race', out));
      return J(res, 200, { ok: 1 });
    });
  }
  if (p === '/race/claim' && req.method === 'POST') {
    return readJSON(req, res, 1e3, msg => {
      const rn = clean(msg.room, 40), r = rooms.get(rn), id = clean(msg.id, 40), m = r && r.get(id);
      if (!m) return J(res, 404, { err: 'nomember' });
      const sp = spects.get(rn), e = sp && sp.get(id);
      if (!e) return J(res, 200, { nospec: 1 });
      const now = Date.now(); if (now < e.at - 400) return J(res, 200, { wait: 1 });   // not before the race is over
      if (e.c) return J(res, 200, { done: 1 });
      e.c = 1; logEv('race', '🎁 ' + m.name + ' claimed the Racing Na! prize');
      const out = { claim: { id, name: m.name }, spec: [...sp.keys()], cl: [...sp].filter(x => x[1].c).map(x => x[0]), t: now };
      r.forEach(o => push(o, 'race', out));
      return J(res, 200, { ok: 1 });
    });
  }

  // --- radio admin check + YouTube lookups (audio only: only ids and titles are returned, never images) ---
  if (p === '/radio/check') { const a = authOf(hdrH(req)); return J(res, 200, { ok: !!a, radio: !!a && a.perms.includes('radio'), role: a ? a.role : '' }); }
  if (p === '/admin/me') { const a = authOf(hdrH(req)); if (!a) return J(res, 403, { err: 'auth' }); return J(res, 200, { ok: 1, role: a.role, name: a.name, perms: a.perms, rooms: a.rooms || [] }); }
  if (p === '/yt/search') {
    if (!can(hdrH(req), 'radio')) return J(res, 200, { err: 'auth' });
    const qtxt = clean(P.get('q'), 100).trim();
    if (!qtxt) return J(res, 200, { items: [] });
    if (!YT_KEY) return J(res, 200, { err: 'nokey' });
    if (ytLimit(ipOf(req))) return J(res, 200, { err: 'slow down' });
    const ck = qtxt.toLowerCase(), hit = ytCache.get(ck);
    if (hit && Date.now() - hit.t < 600000) return J(res, 200, { items: hit.items });
    const url = 'https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=15&videoEmbeddable=true&videoSyndicated=true&safeSearch=none&fields=items(id/videoId,snippet(title,channelTitle))&q=' + encodeURIComponent(qtxt) + '&key=' + encodeURIComponent(YT_KEY);
    return getJSON(url, (code, j) => {
      if (code !== 200 || !j) return J(res, 200, { err: j && j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason || ('http ' + code) });
      const items = (j.items || []).filter(i => i && i.id && VID.test(i.id.videoId || '')).map(i => ({ vid: i.id.videoId, title: clean(unent(i.snippet.title), 120), ch: clean(unent(i.snippet.channelTitle), 80) }));
      if (ytCache.size > 200) ytCache.clear();
      ytCache.set(ck, { t: Date.now(), items });
      J(res, 200, { items });
    });
  }
  if (p === '/yt/info') {                       // title of a pasted link (YouTube oEmbed, no API key needed)
    if (!can(hdrH(req), 'radio')) return J(res, 200, { err: 'auth' });
    const v = clean(P.get('v'), 20); if (!VID.test(v)) return J(res, 200, {});
    return getJSON('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + v), (code, j) =>
      J(res, 200, code === 200 && j ? { title: clean(unent(j.title), 120), ch: clean(unent(j.author_name), 80) } : {}));
  }

  if (p === '/ice') return J(res, 200, { iceServers: iceServers() });
  if (p === '/health') return J(res, 200, { ok: 1, rooms: rooms.size });
  if (p === '/lan') {                              // join links for riders on the same hotspot / Wi-Fi (shown by the app as a QR)
    const secure = !!(req.socket && req.socket.encrypted), ips = lanIPs();
    return J(res, 200, { lan: lanActive(), online: NET.online, https: LAN_HTTPS_PORT || (hasCert ? +PORT : 0), http: LAN_HTTPS_PORT || !hasCert ? +PORT : 0, secure,
      urls: ips.map(x => ({ ip: x.ip, https: (LAN_HTTPS_PORT || (hasCert ? +PORT : 0)) ? 'https://' + x.ip + ':' + (LAN_HTTPS_PORT || PORT) : '', http: (LAN_HTTPS_PORT || !hasCert) ? 'http://' + x.ip + ':' + PORT : '' })) });
  }

  // --- libraries (/vendor/*): served from public/vendor when you ran "npm run vendor" (works with no internet), else from the CDN ---
  if (p.startsWith('/vendor/') && !fs.existsSync(path.join(PUB, p.replace(/\.\.+/g, '')))) {
    const cdn = VENDOR_CDN[p.slice(8)];
    if (cdn) { res.writeHead(302, { Location: cdn, 'Cache-Control': 'no-cache' }); return res.end(); }
  }
  // --- static files (security headers, gzip/brotli, ETag + sensible caching) ---
  let rel; try { rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, ''); } catch { res.writeHead(400); return res.end(); }
  const f = path.join(PUB, rel);
  if (f !== PUB && !f.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(f, (se, st) => {
    if (se || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(f), type = TYPES[ext] || 'application/octet-stream', etag = '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
    const h = { 'Content-Type': type, 'ETag': etag, 'X-Content-Type-Options': 'nosniff' };
    if (ext === '.html') Object.assign(h, SEC_HEADERS);
    // the Tuning tab (/tuning.html) is shown inside the app itself, so it may be framed by this same site only
    if (p === '/tuning.html') { h['X-Frame-Options'] = 'SAMEORIGIN'; h['Content-Security-Policy'] = h['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'"); }
    // versioned files (?v=...) and images can be cached for a long time; the app shell must always revalidate
    if (ext === '.html' || f.endsWith('sw.js') || ext === '.webmanifest') h['Cache-Control'] = 'no-cache';
    else if (P.get('v')) h['Cache-Control'] = 'public, max-age=31536000, immutable';
    else if (/^\.(js|css)$/.test(ext)) h['Cache-Control'] = 'public, max-age=300, stale-while-revalidate=3600';
    else if (/^\.(jpg|jpeg|png|webp|svg|ico)$/.test(ext)) h['Cache-Control'] = 'public, max-age=86400, stale-while-revalidate=604800';
    else h['Cache-Control'] = 'no-cache';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
    const send = (body, enc) => { if (enc) { h['Content-Encoding'] = enc; } h['Vary'] = 'Accept-Encoding'; h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); };
    const ae = String(req.headers['accept-encoding'] || ''), enc = !COMPRESSIBLE.has(ext) ? '' : /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : '';
    const ck = f + '|' + etag + '|' + enc, hit = zcache.get(ck);
    if (hit) return send(hit, enc);
    fs.readFile(f, (e, d) => {
      if (e) { res.writeHead(404); return res.end('Not found'); }
      if (!enc) return send(d, '');
      const done = (er, z) => { if (er) return send(d, ''); if (zcache.size > 60) zcache.clear(); zcache.set(ck, z); send(z, enc); };
      if (enc === 'br') zlib.brotliCompress(d, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: d.length } }, done);
      else zlib.gzip(d, { level: 9 }, done);
    });
  });
}

// ---------- background jobs ----------
setInterval(() => rooms.forEach(r => r.forEach(m => { if (m.sse) sse(m.sse, 'ping', { t: Date.now(), n: m.seq }); })), HB).unref();
setInterval(() => {
  const now = Date.now();
  purgeExpiredRooms();
  rooms.forEach((r, room) => r.forEach((m, id) => { if (now - m.seen > GRACE) drop(room, id); }));
  chats.forEach((c, rn) => { if (!rooms.has(rn) && now - c.last > CH_TTL) chats.delete(rn); });
}, 5000).unref();

// never let one bad socket take the whole intercom down
process.on('uncaughtException', e => console.error('uncaught:', e && e.stack || e));
process.on('unhandledRejection', e => console.error('unhandled:', e));

const PORT = process.env.PORT || 3000;
if (LAN_ENV === '1') ensureLanCert();
const hasCert = fs.existsSync('cert.pem') && fs.existsSync('key.pem');
// LAN mode with a certificate: HTTPS on 3443 for the riders' phones (microphone needs it) + plain HTTP on PORT for the device running the server (localhost).
const LAN_HTTPS_PORT = hasCert && (+process.env.HTTPS_PORT || (LAN_ENV === '1' ? 3443 : 0)) !== +PORT ? (+process.env.HTTPS_PORT || (LAN_ENV === '1' ? 3443 : 0)) : 0;
const mkHttps = () => https.createServer({ cert: fs.readFileSync('cert.pem'), key: fs.readFileSync('key.pem') }, handler);
const server = hasCert && !LAN_HTTPS_PORT ? mkHttps() : http.createServer(handler);
const server2 = LAN_HTTPS_PORT ? mkHttps() : null;
for (const sv of [server, server2]) if (sv) { sv.keepAliveTimeout = 75000; sv.headersTimeout = 80000; }
if (!RADIO_HASH) console.warn('\n WARNING: no admin password set - Admin, radio control, backup and moderation are DISABLED.\n          Set RADIO_HASH=<sha256 hex>  (npm run hash -- "your password")\n');
// ---------- Auto-restore at start-up (v1.8.1): a redeploy / GitHub update must never bring the site back to zero ----------
// 1) sprint-restore.json (a COMPLETE backup placed next to server.js, or in DATA_DIR) is imported at start whenever it is new for this data folder (.restore-done keeps its checksum).
//    On a host without a persistent disk the flag disappears on every redeploy, so the file is re-imported each time: commit a fresh one before you push.
// 2) if the site starts completely blank and an older saved copy exists in backups/, the newest usable one is imported.
function isBlank() {
  return !(CLUB.members.length || CLUB.rides.length || CLUB.sos.length || NEWS.length || ROOMCFG.size || MODS.length || ACC.accounts.length || TUNE.length || Object.keys(RSTAT).length || LOG.length);
}
(function bootRestore() {
  try {
    const RFLAG = path.join(DATA, '.restore-done'), cands = [path.join(DATA, 'sprint-restore.json'), path.join(__dirname, 'sprint-restore.json')];
    const rf = cands.find(f => fs.existsSync(f));
    const run = (file, why) => {
      const raw = fs.readFileSync(file, 'utf8'), sum = crypto.createHash('sha256').update(raw).digest('hex'), norm = normalizeBackup(JSON.parse(raw));
      if (!norm) { console.warn('  Restore: ' + path.basename(file) + ' is not a valid backup'); return false; }
      if (norm.integrity === false) { console.warn('  Restore: ' + path.basename(file) + ' failed its integrity check, skipped'); return false; }
      const r = applyBackup(norm, norm.parts, true); logEv('admin', '♻️ Auto-restore (' + why + '): ' + (r.done.join(', ') || 'nothing'));
      console.log('  Restore: ' + path.basename(file) + ' imported (' + (r.done.join(', ') || 'nothing') + ')'); return sum;
    };
    if (rf) {
      const sum = crypto.createHash('sha256').update(fs.readFileSync(rf, 'utf8')).digest('hex'); let done = ''; try { done = fs.readFileSync(RFLAG, 'utf8').trim(); } catch {}
      if (done !== sum) { const ok = run(rf, 'sprint-restore.json'); if (ok) { try { fs.writeFileSync(RFLAG, ok); } catch {} saveAct(); return; } }
      else return;
    }
    if (isBlank()) {
      const f = (() => { try { return fs.readdirSync(BK_DIR).filter(x => BK_FILE_RE.test(x)).map(x => ({ x, at: fs.statSync(path.join(BK_DIR, x)).mtimeMs })).sort((a, b) => b.at - a.at).map(o => o.x); } catch { return []; } })();
      for (const name of f) { try { const n = normalizeBackup(JSON.parse(fs.readFileSync(path.join(BK_DIR, name), 'utf8'))); const c = n && backupCounts(n.data); if (c && (c.members || c.rides || c.news || c.rooms || c.moderators || c.accounts || c.tuneRuns || c.logEvents) && run(path.join(BK_DIR, name), 'blank start, ' + name)) break; } catch {} }
    }
  } catch (e) { console.error('auto-restore failed:', e.message); }
})();

// Optional self keep-alive for free hosts that sleep when idle (Render sets RENDER_EXTERNAL_URL itself; elsewhere set KEEPALIVE_URL).
const KEEPALIVE_URL = (process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
if (KEEPALIVE_URL && typeof fetch === 'function') setInterval(() => { fetch(KEEPALIVE_URL + '/health', { cache: 'no-store' }).catch(() => {}); }, 9 * 60 * 1000).unref();
server.listen(PORT, () => {
  const proto = hasCert && !LAN_HTTPS_PORT ? 'https' : 'http';
  console.log(`\n Y-SprintCom running\n  Local:   ${proto}://localhost:${PORT}`);
  const ips = lanIPs();
  if (LAN_HTTPS_PORT) ips.forEach(i => console.log(`  Riders:  https://${i.ip}:${LAN_HTTPS_PORT}   <- share this (accept the certificate warning once; the mic works after)`));
  else ips.forEach(i => console.log(`  Network: ${proto}://${i.ip}:${PORT}  ${hasCert ? '' : '(mic needs HTTPS on other devices - see README)'}`));
  console.log(process.env.TURN_URL ? `  TURN:    ${process.env.TURN_URL}` : '  TURN:    not configured (set TURN_URL for rock-solid calls on mobile data - see README)');
  if (!ips.length) console.log('  Riders:  (cannot read this phone\'s address) open Settings > Hotspot to see it, e.g. 192.168.43.1, then riders open https://THAT-ADDRESS:' + (LAN_HTTPS_PORT || PORT) + '  (or restart with LAN_IP=that-address)');
  checkNet(); setInterval(checkNet, 60000).unref();
  setTimeout(() => { if (lanActive()) console.log('  MODE:    LAN / offline (no internet needed). Riders must be on the same hotspot or Wi-Fi.'); }, 3500).unref();
});
if (server2) server2.listen(LAN_HTTPS_PORT);
