# Y-SprintCom — Website / Server

Node.js server at web app ng Y-SprintCom (walang npm dependencies, Node >= 18).
Live: https://y-sprintcom.onrender.com/

Ang **Android app ay nasa hiwalay na repo** (`android-app`). WebView lang ito na nagbubukas ng site na ito,
kaya ang pagbabago sa website ay hindi na nangangailangan ng bagong APK.

## Patakbuhin

```
npm start                       # online (Render, gumagamit ng PORT)
npm run lan                     # offline / LAN mode (hotspot) — o: sh start-lan.sh / start-lan.bat
npm run hash -- "password"      # gumawa ng RADIO_HASH para sa admin password
npm run vendor                  # i-download ang map/QR libs sa public/vendor para gumana offline
sh termux-setup.sh              # offline mode sa isang Android phone (Termux)
```

Mga environment variable: `RADIO_HASH`, `DATA_DIR`, `PORT`, `LAN_MODE`, at iba pa — tingnan ang `process.env.*` sa `server.js`.
Itakda ang `DATA_DIR` sa persistent volume para hindi mawala ang club/site/admin data kapag nag-redeploy.

## Koneksyon sa Android app (huwag basta sirain)

Ang app ay may apat na inaasahan sa website na ito. Kapag babaguhin ang alinman, i-update din ang app:

1. **URL / domain** — naka-hardcode sa app ang `https://y-sprintcom.onrender.com/`
   (`MainActivity.URL` at ang `android:host` sa AndroidManifest). Kapag lumipat ng domain, bagong APK ang kailangan.
2. **`#room` at `#talk`** sa `public/index.html` — kini-click/binabasa ng app ang mga ito para sa floating bubble at shortcut.
   `#room` na may class `on` = nasa room; `#talk` na may class `live` = nagsasalita.
3. **`navigator.share`** — ang app ang nagbibigay nito sa WebView (para sa "Invite"). Gamitin lang ang standard na `navigator.share`.
4. **`/app-version.json`** — binabasa ng app para sa "May bagong update". Gawa na ito ng server mula sa **admin dashboard > Login > Android app update** (APK link, versionCode, version name, notes); walang file na i-e-edit. Ginagamit din ang parehong link ng **Update App** button sa loob ng app.

## Offline mode — naka-sync na sa website (v1.6.0)

Iisa lang ang code ng online at offline (LAN) mode: ang `server.js` + `public/` na ito. Sa v1.6.0: `sw.js` (v1.6.0) ay may kasama nang `race-track.jpg` para gumana ang race/wheel offline,
`lan.js` ay may **Back to Online (restart app)** button sa loob ng Android app, at pareho na ang bersyon sa `package.json`.
Ang **Offline Mode password window** ay nasa Android app — tingnan ang `android/README.md`.

## Mga data file sa repo

`admin.json`, `admin-recovery.json` at `backups/` ay data na sinusulat ng server mismo (nasa `DATA_DIR`, na default ay folder na ito).
Naka-commit ang mga ito dito gaya ng dati. Mas mainam na alisin sa git at gumamit ng `DATA_DIR` sa persistent volume.

## Tuning tab (v1.7.0)

Bagong **Tuning** button sa bottom nav, sa kanan ng Map. Ito ang **Y-SprintCom Tuning** (CVT tuner: flyball, pulley, gear set, center spring, clutch spring, exhaust, bigat, kalsada, drag race).

- File: `public/tuning.html` (self-contained, walang external image; gumagana offline kapag na-cache na ng service worker).
- Sumusunod sa dark / light theme at sa kulay ng app (kasama ang Admin theme).
- Bagong features: setup summary chips, **Send to chat** (ilalagay sa chat box ang setup + results, ikaw ang mag-send), Share / copy, at naaalala ang huling napiling motor.
- Naka-frame sa loob ng app kaya `server.js` ay nag-allow ng `frame-src 'self'` at `SAMEORIGIN` para sa `/tuning.html` lang; ang ibang page ay nanatiling `DENY`.


## Backup (v1.7 tuning)

Admin → Tools → **Backup & import** now covers every file the server keeps: club, site look, news, rooms, room registration, moderators, login options, pop-up style, room statistics, activity log + totals, Maintenance/Update notice and (optionally) the admin password.

- The **activity log (up to 1000 events) and overall totals** are saved to `activity-log.json`, so they survive restarts and redeploys.
- Automatic copy every 6 hours and on shutdown/redeploy (SIGTERM), last 30 days kept in `backups/`. **Save sa server ngayon** makes a manual copy (`manual-*.json`, last 15). Restoring always makes a `pre-restore-*` safety copy first (last 5).
- Saved copies contain password hashes, so only the admin can download or delete them. Moderators with the `backup` permission can still download a fresh copy (no passwords) and import.
- A restored Maintenance notice always comes back switched **OFF**, so a restore can never lock riders out.
- Not included (memory only, never written to disk): live riders/rooms, group chat and its pictures/files (24 h), running wheel/race.
- `Log (CSV)` button downloads the whole activity log.


## v1.7.1 — Leader-only Wheel / Racing + Voice Clean (ANC)

**Free Wheel at Racing Na!: Ride Leader lang ang puwedeng mag-start.**
- Ang "Leader" ay ang rider na pumili ng 🏁 **Ride Leader** sa login (ang 🏁 ay nasa dulo ng pangalan). Sinusuri ito ng `server.js` (`isLeader`) sa `/wheel/spin` at `/race/start`, kaya hindi ito malalampasan ng pag-edit ng browser; sumasagot ng `{ nolead: 1 }` ang server.
- Ibang riders: nakikita pa rin nila ang wheel/race, pero naka-lock ang button ("🔒 Ride Leader lang…"). Ang **Claim Prize** ay para pa rin sa nanalo.
- Kapag ang Leader ang nanalo sa race, spectator siya pero **puwede pa ring mag-start** ng susunod na race para sa iba.
- Kailangan: naka-ON ang **Rider role** sa Admin → Login, at may Leader sa room. Kung walang Leader, walang makakapag-start.
- Ang role ay pinipili ng rider sa login (badge lang), kaya puwedeng pumili ng Leader ang kahit sino. Para sa tunay na kontrol, gumamit ng room password at ibigay lang sa ride leaders.

**Voice Clean (ANC)** — `public/ns-worklet.js` (bagong file, walang APK update na kailangan).
- Per-band noise suppressor (FFT 512, minimum-statistics + pause-tracked noise floor, Wiener gain). Tinatanggal ang ingay ng makina/hangin/kalsada pati yung nasa ilalim ng boses. Delay: ~8 ms.
- Chain ng mic: browser echo/noise cancel → high-pass 120 Hz → **Voice Clean** → EQ → voice gate → compressor → limiter. Low-pass binuksan mula 7.2 kHz → 9.5 kHz para mas malutong ang boses; `contentHint='speech'` para alam ng Opus na boses ito.
- Sa dock: **ANC Off / ANC On / ANC Max**. Live ang pagpapalit (walang click), naaalala sa phone (`sprint_anc`). Default: ANC On.
- Kung hindi suportado ng browser ang AudioWorklet, tumatakbo pa rin ang dating chain (walang Voice Clean).
- `sw.js` v1.7.1 (kasama na ang `ns-worklet.js` sa offline cache), `package.json` 1.7.1.


## v1.8.0 — Tuning: mas totoong model, Results + Ranking, Share sa GC

**Mas makatotohanang model** (`public/tuning.html`)
- **Clutch slip sa launch**: hindi na biglang nagla-lock ang clutch. Ang launch rpm ay galing sa clutch spring (stock ≈ 1.35× ng engage rpm). Makikita sa results: *Launch rpm* at *locks at … km/h*.
- **Panahon at taas ng lugar** (Tagaytay, Baguio…) at **hangin** ay nagbabago sa lakas ng makina at air drag. Pareho ang kondisyon ng stock comparison.
- **Calibration** (optional): ilagay ang totoong stock 0–201 m at top speed; naaalala bawat motor sa phone.

**Results + Ranking**
- Pagkatapos ng finish line, awtomatikong nase-save ang race (`tune-results.json` sa `DATA_DIR`) at may card na "I-share sa GC ang CVT set mo?" (diretso sa chat kung nasa room).
- Floating 🏆 button: **Ranking** (podium, per motor/distansya/Auto-Manual, "Pinakamabilis" o "Pinakamalaki ang improve"), **Per rider**, **Akin**. Puwedeng **Gamitin ang set** ng iba at burahin ang sarili mong result.
- Endpoints: `POST /tune/submit`, `/tune/list`, `/tune/del`. Kasama sa Admin backup (part: `tune`).
- Paalala: ang oras ay galing sa simulator sa browser ng rider (may sanity check sa server pero hindi mapapatunayang hindi peke).


## v1.8.1 — Backup na kumpleto + Auto-restore (hindi na magiging zero pagkatapos ng update)

**Bakit nagiging blanko:** kapag walang persistent disk (hal. Render free), buburahin ang lahat ng file sa server tuwing redeploy/GitHub update. Dati, hindi pa naka-tick ang "passwords" sa Download backup, kaya kulang pa ang na-import.

- **Admin → Tools → Backup**: naka-tick na ngayon ang *passwords* at *Admin password* para kumpleto (club, site, news, rooms, policy, moderators, login, style, stats, log, maintenance, **tuning results**, admin).
- **📌 Download para sa GitHub (`sprint-restore.json`)**: ilagay ang file sa tabi ng `server.js` (Website folder) at i-push. Ii-import ito ng server pagka-start. Kapag persistent ang disk, isang beses lang ito ii-import (naka-save ang checksum sa `.restore-done`); kapag walang disk, ii-import ito tuwing redeploy, kaya **mag-download ng bago bago mag-push**.
- **Pangalawang proteksyon:** kung blanko ang server pagka-start at may naka-save na kopya sa `backups/`, ang pinakabago ay awtomatikong ii-import.
- **Hindi na ma-ooverwrite** ng blanko ang magandang backup: hindi na gagawa ng auto backup kapag blanko ang server.
- Ang file na may passwords ay parang susi sa admin. Gamitin lang sa **private** na GitHub repo.
- Pinakamainam pa rin: persistent disk + `DATA_DIR`.
