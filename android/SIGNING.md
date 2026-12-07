# Sariling release key (opt-in)

WARNING: ang APK na naka-sign sa ibang key ay HINDI pwedeng i-install sa ibabaw ng
kasalukuyang app (na naka-sign sa debug.keystore). Kailangan i-uninstall ng bawat rider nang isang beses.
Itago ang keystore at password sa safe na lugar - kapag nawala, hindi mo na mapapa-update ang app.

1. Gumawa ng key (isang beses lang, sa sarili mong computer):

   keytool -genkeypair -v -keystore sprint-release.jks -alias sprint \
     -keyalg RSA -keysize 2048 -validity 10000

2. Ilagay ang `sprint-release.jks` sa root ng repo na ito (katabi ng `settings.gradle`).

3. Gumawa ng `keystore.properties` sa root din:

   storeFile=sprint-release.jks
   storePassword=PASSWORD_MO
   keyAlias=sprint
   keyPassword=PASSWORD_MO

4. I-build: `gradle assembleRelease`  (o Build > Generate Signed APK sa Android Studio).

Huwag i-upload sa GitHub ang .jks at keystore.properties (nasa .gitignore na).

# Update checker

Walang file na i-e-edit: ang `https://y-sprintcom.onrender.com/app-version.json` ay gawa ng server mula sa **admin dashboard > Login > Android app update** (APK link, versionCode, version name, notes). Ganito ang lalabas:

   {"versionCode": 6, "versionName": "1.5", "url": "https://LINK-NG-APK", "notes": "Ano ang bago"}

Kapag mas mataas ang versionCode kaysa sa naka-install, lalabas ang "May bagong update".
