# Y-SprintCom — Website / Server

Node.js server at web app ng Y-SprintCom (walang npm dependencies, Node >= 18).
Live: https://y-sprintcom.onrender.com/

Ang **Android app** (`android/`) at ang **iOS app** (`ios/`, Xcode project) ay WebView lang na nagbubukas ng site na ito,
kaya ang pagbabago sa website ay hindi na nangangailangan ng bagong app build. Tingnan ang `ios/README.md` para sa
pag-build sa Xcode (kailangan ng Mac).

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

## Mga data file sa repo

`admin.json`, `admin-recovery.json` at `backups/` ay data na sinusulat ng server mismo (nasa `DATA_DIR`, na default ay folder na ito).
Naka-commit ang mga ito dito gaya ng dati. Mas mainam na alisin sa git at gumamit ng `DATA_DIR` sa persistent volume.
