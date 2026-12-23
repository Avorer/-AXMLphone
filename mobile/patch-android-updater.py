#!/usr/bin/env python3
"""Inject the AXML APK updater into the generated Capacitor Android project."""
from pathlib import Path
import os, re, sys

root = Path("android")
if not root.exists():
    raise SystemExit("android/ was not generated")

manifest = root / "app/src/main/AndroidManifest.xml"
if not manifest.exists():
    raise SystemExit("AndroidManifest.xml not found")
text = manifest.read_text(encoding="utf-8")

permission = '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />'
if "REQUEST_INSTALL_PACKAGES" not in text:
    text = text.replace("<application", permission + "\n    <application", 1)

provider = """        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="${applicationId}.apkprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/apk_file_paths" />
        </provider>
"""
if "apkprovider" not in text:
    text = text.replace("</application>", provider + "    </application>", 1)
for perm in ("android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"):   # голосовые сообщения
    if perm not in text:
        text = text.replace("<application", '<uses-permission android:name="' + perm + '" />\n    <application', 1)
manifest.write_text(text, encoding="utf-8")

res_xml = root / "app/src/main/res/xml"
res_xml.mkdir(parents=True, exist_ok=True)
(res_xml / "apk_file_paths.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<paths xmlns:android="http://schemas.android.com/apk/res/android">'
    '<cache-path name="apk_updates" path="updates/" />'
    '</paths>\n', encoding="utf-8")

main = next(root.glob("app/src/main/java/**/MainActivity.java"), None)
if main is None:
    raise SystemExit("MainActivity.java not found")
java = main.read_text(encoding="utf-8")
package_match = re.search(r"^package\s+([\w.]+);", java, re.M)
if not package_match:
    raise SystemExit("Cannot determine MainActivity package")
package_name = package_match.group(1)
receivers = (
    '        <receiver android:name="' + package_name + '.ApkInstallReceiver" android:exported="false" />\n'
    '        <receiver android:name="' + package_name + '.PackageReplacedReceiver" android:exported="true">\n'
    '            <intent-filter>\n'
    '                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />\n'
    '            </intent-filter>\n'
    '        </receiver>\n')
text = manifest.read_text(encoding="utf-8")
if "ApkInstallReceiver" not in text:
    text = text.replace("</application>", receivers + "    </application>", 1)
    manifest.write_text(text, encoding="utf-8")
plugin = main.parent / "ApkUpdaterPlugin.java"
plugin.write_text(r"""package __PACKAGE__;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.app.PendingIntent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    static final String ACTION_RESULT = "__PACKAGE__.APK_INSTALL_RESULT";
    static ApkUpdaterPlugin current;
    static int openSession = -1;          // сессия PackageInstaller, которая ждёт подтверждения
    static int confirmedSession = -1;     // для неё окно подтверждения уже показано

    @Override
    public void load() {
        current = this;
        File dir = new File(getContext().getCacheDir(), "updates");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) { try { f.delete(); } catch (Exception ignored) {} }
    }

    static android.app.Activity activity() { return current == null ? null : current.getActivity(); }

    static void report(String status, String message, int code) {
        ApkUpdaterPlugin plugin = current;
        if (plugin == null) return;
        JSObject data = new JSObject();
        data.put("status", status);
        data.put("message", message);
        data.put("code", code);
        plugin.notifyListeners("installStatus", data);
    }

    private File apkFile(String fileName) {
        // Имя файла только из нашего кэша, без путей.
        String safe = fileName == null ? "axml-update.apk" : new File(fileName).getName();
        return new File(new File(getContext().getCacheDir(), "updates"), safe);
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("versionName", info.versionName == null ? "1.0.0" : info.versionName);
            result.put("versionCode", Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode);
            result.put("sdk", Build.VERSION.SDK_INT);
            call.resolve(result);
        } catch (Exception e) { call.reject("Не удалось определить версию AXML", e); }
    }

    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject result = new JSObject();
        result.put("allowed", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(result);
    }

    @PluginMethod
    public void requestInstallPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
            } catch (Exception e) { call.reject("Не удалось открыть настройки установки APK", e); return; }
        }
        call.resolve();
    }

    // Сведения об обновлении берём нативно: WebView не пускает запросы к github.com из-за CORS.
    @PluginMethod
    public void fetchText(PluginCall call) {
        final String address = call.getString("url");
        if (address == null || !(address.startsWith("https://github.com/Avorer/")
                || address.startsWith("https://api.github.com/repos/Avorer/")
                || address.startsWith("https://raw.githubusercontent.com/Avorer/"))) {
            call.reject("Адрес обновлений не разрешён"); return;
        }
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(address).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(20000);
                connection.setRequestProperty("User-Agent", "AXML-Android-Updater");
                connection.setRequestProperty("Accept", "application/json");
                int status = connection.getResponseCode();
                if (status < 200 || status >= 300) throw new Exception("HTTP " + status);
                InputStream input = connection.getInputStream();
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    body.write(buffer, 0, count);
                    if (body.size() > 262144) throw new Exception("Ответ слишком большой");
                }
                JSObject result = new JSObject();
                result.put("text", body.toString("UTF-8"));
                call.resolve(result);
            } catch (Exception e) { call.reject("Не удалось получить сведения об обновлении: " + e.getMessage(), e); }
            finally { if (connection != null) connection.disconnect(); }
        }).start();
    }

    @PluginMethod
    public void download(PluginCall call) {
        final String address = call.getString("url");
        final long expectedSize = call.getLong("size", 0L);
        final String expectedHash = call.getString("sha256", "");
        if (address == null || !address.startsWith("https://github.com/Avorer/")) {
            call.reject("Разрешена только загрузка из релизов AXML на GitHub"); return;
        }
        new Thread(() -> {
            HttpURLConnection connection = null;
            FileOutputStream output = null;
            InputStream input = null;
            File dir = new File(getContext().getCacheDir(), "updates");
            File part = new File(dir, "axml-update.apk.part");
            File apk = new File(dir, "axml-update.apk");
            try {
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Не удалось создать папку обновления");
                part.delete(); apk.delete();
                connection = (HttpURLConnection) new URL(address).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(120000);
                connection.setRequestProperty("User-Agent", "AXML-Android-Updater");
                connection.connect();
                int status = connection.getResponseCode();
                if (status < 200 || status >= 300) throw new Exception("GitHub вернул HTTP " + status);
                long total = connection.getContentLengthLong();
                if (total <= 0) total = expectedSize;
                input = connection.getInputStream();
                output = new FileOutputStream(part);
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[65536];
                long received = 0;
                int count, lastPercent = -1;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                    received += count;
                    int percent = total > 0 ? (int) Math.min(99, received * 100 / total) : 0;
                    if (percent != lastPercent) {
                        lastPercent = percent;
                        JSObject progress = new JSObject();
                        progress.put("percent", percent);
                        notifyListeners("downloadProgress", progress);
                    }
                }
                output.flush();
                output.getFD().sync();
                output.close(); output = null;
                if (received == 0) throw new Exception("Сервер вернул пустой файл");
                if (expectedSize > 0 && received != expectedSize) throw new Exception("Размер файла не совпал (получено " + received + " из " + expectedSize + " байт)");
                StringBuilder hex = new StringBuilder();
                for (byte b : digest.digest()) hex.append(String.format("%02x", b));
                if (expectedHash != null && expectedHash.length() == 64 && !expectedHash.equalsIgnoreCase(hex.toString())) throw new Exception("Контрольная сумма не совпала: файл повреждён при загрузке");
                if (!part.renameTo(apk)) throw new Exception("Не удалось сохранить файл обновления");
                JSObject result = new JSObject();
                result.put("fileName", apk.getName());
                result.put("bytes", received);
                result.put("sha256", hex.toString());
                call.resolve(result);
            } catch (Exception e) {
                part.delete(); apk.delete();
                call.reject("Не удалось скачать обновление: " + e.getMessage(), e);
            } finally {
                try { if (input != null) input.close(); } catch (Exception ignored) {}
                try { if (output != null) output.close(); } catch (Exception ignored) {}
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    private static boolean sameSigners(Signature[] a, Signature[] b) {
        if (a == null || b == null || a.length == 0 || b.length == 0) return false;
        Set<Signature> x = new HashSet<>(Arrays.asList(a)), y = new HashSet<>(Arrays.asList(b));
        return x.containsAll(y) && y.containsAll(x);
    }

    // Проверяем APK до установки: тот же пакет, версия выше, подпись совпадает с установленной.
    @SuppressWarnings("deprecation")
    private JSObject inspectApk(File apk) {
        JSObject result = new JSObject();
        String problem = "";
        try {
            PackageManager pm = getContext().getPackageManager();
            String ownPackage = getContext().getPackageName();
            PackageInfo own = pm.getPackageInfo(ownPackage, 0);
            long ownCode = Build.VERSION.SDK_INT >= 28 ? own.getLongVersionCode() : own.versionCode;
            PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
            if (archive == null) {
                problem = "Файл обновления не удалось прочитать: он повреждён или не является APK.";
            } else {
                long code = Build.VERSION.SDK_INT >= 28 ? archive.getLongVersionCode() : archive.versionCode;
                result.put("packageName", archive.packageName);
                result.put("versionName", archive.versionName);
                result.put("versionCode", code);
                result.put("installedVersionCode", ownCode);
                if (!ownPackage.equals(archive.packageName)) problem = "В файле другое приложение (" + archive.packageName + ").";
                else if (code <= ownCode) problem = "Установлена версия не ниже скачанной (код " + ownCode + " против " + code + ").";
                else {
                    Boolean same = null;
                    try {
                        if (Build.VERSION.SDK_INT >= 28) {
                            PackageInfo a = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
                            PackageInfo i = pm.getPackageInfo(ownPackage, PackageManager.GET_SIGNING_CERTIFICATES);
                            if (a != null && a.signingInfo != null && i.signingInfo != null)
                                same = sameSigners(a.signingInfo.getApkContentsSigners(), i.signingInfo.getApkContentsSigners());
                        } else {
                            PackageInfo a = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNATURES);
                            PackageInfo i = pm.getPackageInfo(ownPackage, PackageManager.GET_SIGNATURES);
                            if (a != null && a.signatures != null && i.signatures != null) same = sameSigners(a.signatures, i.signatures);
                        }
                    } catch (Exception ignored) { same = null; }
                    if (same != null) result.put("signatureMatch", same.booleanValue());
                    if (same != null && !same.booleanValue()) problem = "Подпись обновления не совпадает с установленной версией AXML (например, у вас стоит тестовая сборка). Удалите AXML и установите релиз заново.";
                }
            }
        } catch (Exception e) { problem = "Не удалось проверить файл обновления: " + e.getMessage(); }
        result.put("ok", problem.length() == 0);
        result.put("problem", problem);
        return result;
    }

    @PluginMethod
    public void inspect(PluginCall call) {
        File apk = apkFile(call.getString("fileName", "axml-update.apk"));
        if (!apk.isFile() || apk.length() == 0) { call.reject("Файл APK не найден"); return; }
        call.resolve(inspectApk(apk));
    }

    // Открыть страницу релизов в браузере (ссылка «GitHub» в сообщениях об ошибке); только адреса Avorer на GitHub
    @PluginMethod
    public void openUrl(PluginCall call) {
        String address = call.getString("url");
        if (address == null || !address.startsWith("https://github.com/Avorer/")) { call.reject("Адрес не разрешён"); return; }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(address));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) { call.reject("Не удалось открыть ссылку: " + e.getMessage(), e); }
    }

    // Закрывает все незавершённые сессии установки AXML: две одновременные установки (сессия и обычный установщик) роняют «Установщик пакетов»
    static void abandonSessions(android.content.Context context) {
        try {
            PackageInstaller installer = context.getPackageManager().getPackageInstaller();
            for (PackageInstaller.SessionInfo info : installer.getMySessions()) {
                try { installer.abandonSession(info.getSessionId()); } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        openSession = -1; confirmedSession = -1;
    }

    @PluginMethod
    public void cancelInstall(PluginCall call) {
        abandonSessions(getContext());
        call.resolve();
    }

    // Запасной путь: обычный системный установщик, если окно подтверждения PackageInstaller не появилось.
    @PluginMethod
    public void openInstaller(PluginCall call) {
        File apk = apkFile(call.getString("fileName", "axml-update.apk"));
        if (!apk.isFile() || apk.length() == 0) { call.reject("Файл APK не найден"); return; }
        abandonSessions(getContext());   // сначала закрываем сессию PackageInstaller, иначе установщики мешают друг другу
        try {
            Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".apkprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) { call.reject("Не удалось открыть установщик Android: " + e.getMessage(), e); }
    }

    // Установка через PackageInstaller: работает на Android 5–15, возвращает причину отказа и не зависит от задачи AXML.
    @PluginMethod
    public void install(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            JSObject result = new JSObject(); result.put("permissionRequired", true); call.resolve(result); return;
        }
        File apk = apkFile(call.getString("fileName", "axml-update.apk"));
        if (!apk.isFile() || apk.length() == 0) { call.reject("Файл APK не найден"); return; }
        JSObject check = inspectApk(apk);
        if (!check.getBoolean("ok", false)) { call.reject(check.getString("problem")); return; }
        PackageInstaller.Session session = null;
        try {
            PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
            abandonSessions(getContext());   // хвосты прошлых попыток
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(getContext().getPackageName());
            params.setSize(apk.length());
            int id = installer.createSession(params);
            openSession = id;
            session = installer.openSession(id);
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("axml-update.apk", 0, apk.length())) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                session.fsync(out);
            }
            Intent intent = new Intent(getContext(), ApkInstallReceiver.class);
            intent.setAction(ACTION_RESULT);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getBroadcast(getContext(), id, intent, flags);
            session.commit(pending.getIntentSender());
            session.close();
            session = null;
            call.resolve();
        } catch (Exception e) {
            if (session != null) { try { session.abandon(); } catch (Exception ignored) {} }
            call.reject("Не удалось передать обновление установщику Android: " + e.getMessage(), e);
        }
    }
}
""".replace("__PACKAGE__", package_name), encoding="utf-8")

(main.parent / "ApkInstallReceiver.java").write_text(r"""package __PACKAGE__;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

// Получает ответ системного установщика: просит подтвердить установку или сообщает причину отказа.
public class ApkInstallReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            int sid = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
            if (sid != -1 && ApkUpdaterPlugin.openSession != -1 && sid != ApkUpdaterPlugin.openSession) return;   // сессия уже закрыта
            if (sid != -1 && sid == ApkUpdaterPlugin.confirmedSession) return;   // окно подтверждения уже показано
            if (confirm != null) {
                ApkUpdaterPlugin.confirmedSession = sid;
                try {
                    // из окна приложения: так Android 10+ не блокирует показ окна подтверждения
                    android.app.Activity visible = ApkUpdaterPlugin.activity();
                    if (visible != null) visible.startActivity(confirm);
                    else { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); context.startActivity(confirm); }
                    ApkUpdaterPlugin.report("confirm", "Подтвердите установку в окне Android.", status); }
                catch (Exception e) { ApkUpdaterPlugin.report("error", "Не удалось открыть окно подтверждения Android: " + e.getMessage(), status); }
            }
            return;
        }
        {
            int sid2 = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
            if (sid2 != -1 && ApkUpdaterPlugin.openSession != -1 && sid2 != ApkUpdaterPlugin.openSession) return;   // ответ закрытой сессии не нужен
        }
        if (status == PackageInstaller.STATUS_SUCCESS) { ApkUpdaterPlugin.report("success", "Обновление установлено.", status); return; }
        String text;
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) text = "Установка отменена.";
        else if (status == PackageInstaller.STATUS_FAILURE_CONFLICT) text = "Конфликт с установленной версией: подпись или версия не подходят. Удалите AXML и установите релиз заново.";
        else if (status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE) text = "Обновление не подходит этому устройству.";
        else if (status == PackageInstaller.STATUS_FAILURE_INVALID) text = "Файл обновления повреждён. Скачайте его ещё раз.";
        else if (status == PackageInstaller.STATUS_FAILURE_STORAGE) text = "Не хватает места для установки.";
        else if (status == PackageInstaller.STATUS_FAILURE_BLOCKED) text = "Установку заблокировала система или защита телефона.";
        else text = "Android не смог установить обновление.";
        if (detail != null && detail.length() > 0) text += " (" + detail + ")";
        ApkUpdaterPlugin.report("error", text, status);
    }
}
""".replace("__PACKAGE__", package_name), encoding="utf-8")

(main.parent / "PackageReplacedReceiver.java").write_text(r"""package __PACKAGE__;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

// После обновления Android закрывает приложение: открываем его снова или показываем уведомление «AXML обновлён».
public class PackageReplacedReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) return;
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT < 29) {
            try { context.startActivity(launch); return; } catch (Exception ignored) {}
        }
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(new NotificationChannel("axml_updates", "Обновления AXML", NotificationManager.IMPORTANCE_DEFAULT));
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent open = PendingIntent.getActivity(context, 0, launch, flags);
            int icon = context.getResources().getIdentifier("ic_stat_axml", "drawable", context.getPackageName());
            if (icon == 0) icon = context.getApplicationInfo().icon;
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, "axml_updates") : new Notification.Builder(context);
            builder.setSmallIcon(icon).setContentTitle("AXML обновлён").setContentText("Нажмите, чтобы открыть приложение").setContentIntent(open).setAutoCancel(true);
            manager.notify(7001, builder.build());
        } catch (Exception ignored) {}
    }
}
""".replace("__PACKAGE__", package_name), encoding="utf-8")

if "ApkUpdaterPlugin.class" not in java:
    java = java.replace("import com.getcapacitor.BridgeActivity;", "import com.getcapacitor.BridgeActivity;\nimport " + package_name + ".ApkUpdaterPlugin;")
    if "import com.getcapacitor.BridgeActivity;" not in java:
        java = "import " + package_name + ".ApkUpdaterPlugin;\n" + java
    java = re.sub(r"(public class MainActivity extends BridgeActivity\s*\{)", r"\1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(ApkUpdaterPlugin.class);\n        super.onCreate(savedInstanceState);\n    }", java, count=1)
    main.write_text(java, encoding="utf-8")

gradle = root / "app/build.gradle"
if gradle.exists():
    g = gradle.read_text(encoding="utf-8")
    code = os.environ.get("ANDROID_VERSION_CODE", "1")
    name = os.environ.get("ANDROID_VERSION_NAME", "1.0.1")
    g, n1 = re.subn(r"versionCode\s+\d+", "versionCode " + code, g, count=1)
    g, n2 = re.subn(r'versionName\s+"[^"]+"', 'versionName "' + name + '"', g, count=1)
    if n1 and n2: gradle.write_text(g, encoding="utf-8")
print("Android APK updater injected")
