# Petron Sprint Bubble — Android App

Android app ng Y-SprintCom: WebView na nagbubukas ng website, may floating bubble (push-to-talk),
foreground service para sa mic/location, at update checker.

Ang **website/server ay nasa hiwalay na repo** (`website`). Dito ay Android project lang.

- Package: `ph.sprint.intercom`
- Website na binubuksan: `https://y-sprintcom.onrender.com/` (`MainActivity.URL`)

## Mag-build

**GitHub Actions** — mag-push sa `main` o i-run ang workflow nang mano-mano (Actions > Build APK).
Lalabas ang `Petron-Sprint-Bubble.apk` sa Artifacts at sa Releases (tag `apk-latest`).

**Sa sariling computer** — Gradle 8.7 at JDK 17:

```
gradle assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

Naka-sign ang build sa `app/debug.keystore` (sinasadyang naka-commit) para ma-install ang bagong APK **sa ibabaw** ng luma.
Huwag itong palitan. Para sa sariling release key, basahin ang `SIGNING.md`.

## Kapag naglabas ng bagong bersyon

1. Taasan ang `versionCode` (at `versionName`) sa `app/build.gradle`.
2. Hintayin ang build, kunin ang link ng APK sa Releases.
3. Sa **admin dashboard > Login > Android app update**: ilagay ang link ng APK, ang bagong `versionCode` (at version name/notes). Ito ang magpapalabas ng "May bagong update" at ng berdeng **Update App · NEW** button sa mga rider.

## Kapag nagpalit ng domain ang website

Palitan ang `MainActivity.URL` at ang `android:host` ng intent-filter sa `app/src/main/AndroidManifest.xml`.

## Inaasahan ng app sa website

Ang `#room` (class `on`) at `#talk` (class `live`) sa `index.html` ng website, at ang `/app-version.json`.
Nakalista ang buong detalye sa README ng website repo.

## Background / keep-alive (v1.5)

- Ang website (WebView) ay **static at buhay kahit mawala ang Activity**. Kapag na-minimize o na-swipe ang app, inilalagay ito
  ng `BubbleService` sa 1x1 na invisible overlay window para hindi ituring na "hidden" ng Chromium (kaya hindi humihinto ang mic, GPS at timers).
  Kailangan ang "Display over other apps" permission.
- `stopWithTask="false"`: hindi na namamatay ang service kapag na-swipe ang app sa Recents. Ang **Exit** button sa notification lang ang tuluyang nagsasara
  (nagpapadala muna ng `sendLeave()` para agad na mawala ang rider sa room).
- May native GPS (`LocationManager`) ang service habang nasa room ang rider; ipinapasa nito ang fixes sa page via `window.nativeFix(...)`
  at ginagamit lang ito kapag huminto ang GPS ng browser.

## Offline Mode (v1.6)

Kapag walang internet pagbukas ng app, may lumalabas na **floating window na "OFFLINE MODE"** (`OfflineGate.java`):

- **Password** + **Login** — pagkatapos ng tamang password, bubuksan ng app ang LAN/hotspot server (`npm run lan` / `termux-setup.sh`) — parehong website.
- **Add** — magdagdag ng offline password (kailangan ang kasalukuyang password kung may nakalagay na) at, optional, ang address ng host (hal. `192.168.43.1`). Kapag walang address, auto: `127.0.0.1:3000` kung ang phone mismo ang server, kung hindi ang hotspot gateway sa `https://<gateway>:3443`.
- **I-save ang password** — naka-encrypt (Android Keystore); napupuno na ang field sa susunod. Walang show/hide password button.
- **Back to Online (restart app)** — nire-restart ang page at online site ang bubuksan. Nasa join sheet (📡 LAN chip) at sa Mga Setting din ito habang nasa Offline Mode.
- **Contact Developer** — `OfflineGate.DEV_CONTACT_URL` (naka-set sa https://m.me/manongpanget).

Mga file: `OfflineGate.java`, `MainActivity.java`, `res/xml/network_security_config.xml` (cleartext para sa LAN server), `ACCESS_WIFI_STATE` permission. Taasan na ang versionCode (7 / v1.6) — gumawa ng bagong APK.
