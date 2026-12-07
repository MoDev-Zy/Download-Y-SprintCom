# Y-SprintCom — iOS App (WebView)

iOS na katapat ng Android app: isang **WKWebView** na nagbubukas ng website, may mic/location/camera
permissions, native share sheet, JS dialogs, downloads, background audio, at LAN server option para sa
offline/hotspot mode.

- Bundle ID: `ph.sprint.intercom`
- Website na binubuksan: `https://y-sprintcom.onrender.com/` (`ContentView.defaultServer`)
- Deployment target: **iOS 15.0** · iPhone only · Xcode 15+

## Ano ang kailangan para mag-build

Kailangan ng **Mac** (o cloud Mac / GitHub Actions) dahil sa Xcode. Hindi mabubuo ang iOS app sa Windows.

1. Buksan ang `Y-SprintCom.xcodeproj` sa Xcode.
2. Sa target na **Y-SprintCom → Signing & Capabilities**, piliin ang Apple ID team mo
   (may free personal team kung wala pang Apple Developer Program).
3. Ikonek ang iPhone (o piliin ang simulator), tapos pindutin ang ▶ Run.

**Pag-install sa iPhone:** libreng Apple ID = 7 araw lang bago mawala (ulitin ang Run/Sideload),
o $99/taon na Apple Developer para sa TestFlight/App Store.

## GitHub Actions (walang Mac)

May workflow na `.github/workflows/build-ios.yml` (manual run lang). Gumagawa ito ng **unsigned .ipa**.
I-sign mo ito sa iPhone gamit ang Sideloadly/AltStore at ang sariling Apple ID mo.
Note: libre ang macOS minutes sa public repos lang.

## Parehas sa Android

- Mic (`getUserMedia`), GPS, camera/QR, file picker.
- `window.open`, `target=_blank`, at external links → Safari.
- `navigator.share` → native share sheet (kung wala ang native share sa WebView).
- `alert` / `confirm` / `prompt` ng website.
- Download ng CSV/attachment → share sheet.
- Background audio mode para tumuloy ang voice intercom kapag naka-background (best effort).
- Offline screen na may **server address** field: pwede mong ilagay ang LAN/hotspot HTTPS address
  (`https://192.168.x.x:3443`) para makonek sa offline server. Tinatanggap lang ng app ang
  self-signed certificate sa private/LAN IP addresses.

## Ano ang HINDI kaya ng iOS (vs Android)

- **Walang floating bubble** sa ibabaw ng ibang apps. Hindi ito pinapayagan ng iOS.
- **Walang foreground service** na parang Android; kapag na-minimize/naka-lock, maaaring i-suspend ng iOS
  ang page kahit may background audio. Hindi garantisado ang tuloy-tuloy na mic sa background.
- Walang APK-style update checker. Sa Xcode/TestFlight/App Store ang update.

## Paliwanag ng code

| File | Kontento |
|---|---|
| `Y-SprintCom/YSprintComApp.swift` | App entry + audio session (playAndRecord, voiceChat) |
| `Y-SprintCom/ContentView.swift` | Main screen, offline overlay, server address, WebView container |
| `Y-SprintCom/WebView.swift` | `WebViewModel`: permissions, dialogs, share bridge, links, downloads, LAN certificate rule |
| `Y-SprintCom/Info.plist` | Usage descriptions, background audio, orientation, launch screen |
| `Y-SprintCom/Assets.xcassets` | App icon, accent color, launch background |

## Pagpapalit ng domain

Palitan ang `defaultServer` sa `ContentView.swift` (at ang laman ng `serverURL` sa device kung naipalit na).
Para mabukas ang invite links sa app (imbes na Safari), kailangan ng **Associated Domains**
capability at isang `apple-app-site-association` file sa website.

## Bersyon

`MARKETING_VERSION` (1.0) at `CURRENT_PROJECT_VERSION` (1) sa target build settings.
