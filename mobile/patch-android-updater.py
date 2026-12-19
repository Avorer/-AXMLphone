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
plugin = main.parent / "ApkUpdaterPlugin.java"
plugin.write_text(r'''package __PACKAGE__;

import android.content.Intent;
import android.content.ClipData;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("versionName", info.versionName == null ? "1.0.0" : info.versionName);
            result.put("versionCode", Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode);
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

    @PluginMethod
    public void download(PluginCall call) {
        String address = call.getString("url");
        if (address == null || !address.startsWith("https://")) {
            call.reject("Разрешена только защищённая загрузка HTTPS"); return;
        }
        saveCall(call);
        new Thread(() -> {
            HttpURLConnection connection = null;
            FileOutputStream output = null;
            InputStream input = null;
            try {
                URL url = new URL(address);
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(120000);
                connection.setRequestProperty("User-Agent", "AXML-Android-Updater");
                connection.connect();
                int status = connection.getResponseCode();
                if (status < 200 || status >= 300) throw new Exception("GitHub вернул HTTP " + status);
                long total = connection.getContentLengthLong();
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Не удалось создать папку обновления");
                File apk = new File(dir, "axml-update.apk");
                input = connection.getInputStream();
                output = new FileOutputStream(apk);
                byte[] buffer = new byte[65536];
                long received = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    received += count;
                    JSObject progress = new JSObject();
                    progress.put("received", received);
                    progress.put("total", total);
                    progress.put("percent", total > 0 ? (int)(received * 100 / total) : 0);
                    notifyListeners("downloadProgress", progress);
                }
                output.flush();
                JSObject result = new JSObject();
                result.put("fileName", apk.getName());
                result.put("bytes", received);
                call.resolve(result);
            } catch (Exception e) { call.reject("Не удалось скачать обновление: " + e.getMessage(), e); }
            finally {
                try { if (input != null) input.close(); } catch (Exception ignored) {}
                try { if (output != null) output.close(); } catch (Exception ignored) {}
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        String fileName = call.getString("fileName", "axml-update.apk");
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            JSObject result = new JSObject(); result.put("permissionRequired", true); call.resolve(result); return;
        }
        try {
            File apk = new File(new File(getContext().getCacheDir(), "updates"), fileName);
            if (!apk.isFile() || apk.length() == 0) throw new Exception("Файл APK не найден");
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".apkprovider", apk);
            // ACTION_INSTALL_PACKAGE открывает системный установщик и на Android 7.x.
            // Не закрываем MainActivity сразу после startActivity: оставляем задачу AXML
            // живой, пока пользователь подтверждает установку или возвращается назад.
            Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.setClipData(ClipData.newRawUri("APK", uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) { call.reject("Не удалось открыть установщик Android", e); }
    }
}
'''.replace("__PACKAGE__", package_name), encoding="utf-8")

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
