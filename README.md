# AVORERXML Mobile

Мобильные приложения AVORERXML для Android и iOS. Интерфейс и клиентская логика перенесены из [основного репозитория AVORERXML](https://github.com/Avorer/AVORERXML) без переписывания. Нативная оболочка создаётся на Capacitor.

## Сборка

GitHub Actions собирает Android APK и iOS Simulator build. Для установки на физический iPhone необходима подпись Apple (сертификат и provisioning profile от Apple Developer).

Исходные файлы клиента находятся в `www/`. Серверная часть в этот репозиторий не копируется.


## Firebase push notifications

- Android uses the Firebase Messaging plugin and `google-services.json`.
- iOS also requires the Firebase iOS app to be registered with bundle ID `ru.avorerxml.mobile`.
- Download `GoogleService-Info.plist` from Firebase Console and add its Base64 contents to the GitHub Actions repository secret `GOOGLE_SERVICE_INFO_PLIST_BASE64`. Do not commit the plist or any service-account private key.
- In the Apple Developer account, enable Push Notifications for the App ID, create an APNs authentication key, and upload that key to the Firebase project (Project settings → Cloud Messaging).
- The CI workflow injects the plist into the generated iOS project before Capacitor sync. Without this file and the APNs key, the iOS app can build but remote notifications will not work.
