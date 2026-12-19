# AVORERXML для Android

Нативное приложение AVORERXML для Android. Интерфейс и клиентская логика перенесены из [основного репозитория AVORERXML](https://github.com/Avorer/AVORERXML) без переписывания. Нативная оболочка создаётся на Capacitor.

## Сборка

GitHub Actions собирает Android APK:
- для веток и pull request — отладочный APK как артефакт сборки;
- для тегов вида `v*` — подписанный APK и `update.json`, которые прикрепляются к GitHub Release.

Для подписанной сборки используются секреты GitHub Actions: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` и `ANDROID_KEY_PASSWORD`.

Исходные файлы клиента находятся в `www/`. Серверная часть в этот репозиторий не копируется.

## Firebase push notifications

- Android uses the Firebase Messaging plugin and `google-services.json`.
- Firebase configuration is read from `google-services.json` in the repository.
- Do not commit service-account private keys.
