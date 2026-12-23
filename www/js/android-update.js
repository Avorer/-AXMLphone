/* Обновление AXML для Android: сведения берём из релиза GitHub (update.json), APK ставится через PackageInstaller. */
(function () {
  "use strict";
  var api = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApkUpdater;
  if (!api || !/Android/i.test(navigator.userAgent || "")) return;

  var REPO = "Avorer/AXMLPhone";
  var META_URL = "https://github.com/" + REPO + "/releases/latest/download/update.json";
  var API_URL = "https://api.github.com/repos/" + REPO + "/releases/latest";
  var PAGE_URL = "https://github.com/" + REPO + "/releases/latest";
  var state = {
    status: "idle", current: "", currentCode: 0, version: "", notes: "", progress: 0,
    error: "", message: "", fileName: "axml-update.apk", release: null,
    checking: false, initialized: false, newer: false
  };
  var listeners = [], openModalFn = null, prompted = false, backFn = null, progressHandle = null, statusHandle = null;

  function notify() {
    listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} });
    paint();
  }
  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c];
    });
  }
  function versionParts(v) {
    return String(v || "").replace(/^v/i, "").split(/[.+-]/).map(function (x) {
      var n = parseInt(x, 10); return isNaN(n) ? 0 : n;
    });
  }
  function newerName(a, b) {
    var x = versionParts(a), y = versionParts(b), i;
    for (i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
  }
  function hasNew() {
    return state.status === "available" || state.status === "downloading" || state.status === "ready" || state.status === "installing";
  }
  function statusText() {
    if (state.status === "checking") return "Проверяем обновления…";
    if (state.status === "none") return "У вас последняя версия.";
    if (state.status === "available") return "Доступна новая версия " + state.version + ".";
    if (state.status === "downloading") return "Загружаем обновление " + state.version + "…";
    if (state.status === "ready") return "Обновление " + state.version + " загружено. Нажмите «Установить», Android попросит подтвердить установку.";
    if (state.status === "installing") return "Передаём обновление Android…";
    if (state.status === "error") return state.error || "Не удалось проверить обновления.";
    return "Нажмите «Проверить обновления».";
  }
  function view() {
    var h = '<div class="upd-line">Установлена версия <b>' + esc(state.current || "—") + '</b></div>';
    h += '<div class="upd-status' + (state.status === "error" ? " upd-err" : "") + '">' + rich(statusText()) + '</div>';
    if (state.message) h += '<div class="upd-status' + (state.messageError ? " upd-err" : "") + '">' + rich(state.message) + '</div>';
    if ((state.status === "available" || state.status === "downloading" || state.status === "ready") && state.notes) {
      h += '<div class="upd-notes-title">Что нового</div><div class="upd-notes">' + esc(cleanNotes(state.notes)) + '</div>';
    }
    if (state.status === "downloading") {
      h += '<div class="upd-bar"><div class="upd-bar-fill" style="width:' + Math.max(0, Math.min(100, state.progress)) + '%"></div></div>';
      h += '<div class="upd-pct">' + state.progress + '%</div>';
    }
    if (state.status === "available") h += '<button id="updGo" class="primary-button full" type="button">Обновить</button>';
    if (state.status === "ready") h += '<button id="updInstall" class="primary-button full" type="button">Установить</button>';
    if (state.status === "none" || state.status === "error" || state.status === "idle") {
      h += '<button id="updCheck" class="primary-button full" type="button">Проверить обновления</button>';
    }
    if (state.status === "error" || state.messageError) {
      h += '<a class="upd-hint" href="' + PAGE_URL + '" target="_blank" rel="noopener">Скачать APK вручную со страницы релизов</a>';
    }
    if (state.status !== "installing") h += '<button id="updBack" class="outline-button full" type="button">Назад</button>';
    return h;
  }
  // слово GitHub в сообщениях об ошибке — ссылка на последний релиз приложения
  var RELEASES = "https://github.com/Avorer/AXMLPhone/releases/latest";
  function rich(text) { return esc(text).replace(/GitHub/g, '<a class="upd-link" href="' + RELEASES + '" data-ext="1">GitHub</a>'); }
  function openReleases(event) {
    var node = event.target;
    while (node && node.getAttribute && node.getAttribute("data-ext") !== "1") node = node.parentNode;
    if (!node || !node.getAttribute) return;
    event.preventDefault();
    if (api && api.openUrl) { api.openUrl({ url: RELEASES }).catch(function () { window.open(RELEASES, "_blank"); }); } else window.open(RELEASES, "_blank");
  }
  function paint() {
    var root = el("updRoot");
    if (!root) return;
    root.innerHTML = view();
    root.onclick = openReleases;
    if (el("updGo")) el("updGo").onclick = download;
    if (el("updInstall")) el("updInstall").onclick = install;
    if (el("updCheck")) el("updCheck").onclick = function () { check(); };
    if (el("updBack")) el("updBack").onclick = function () { if (backFn) backFn(); };
  }
  function open(back) {
    backFn = back || null;
    if (!openModalFn) return;
    openModalFn('<h3>Обновление</h3><div id="updRoot"></div>');
    paint();
    if (!state.initialized || state.status === "error") check();
  }
  function messengerVisible() {
    var node = el("messenger");
    return !!node && node.className.indexOf("hidden") < 0;
  }
  function showAutomaticPrompt() {
    if (!state.newer || prompted || !openModalFn || !messengerVisible() || el("updRoot")) return;
    prompted = true;
    openModalFn('<h3>Доступно обновление AXML</h3><p>Вышла новая версия <b>' + esc(state.version) + '</b>.</p>' +
      '<button id="axmlPromptOpen" class="primary-button full" type="button">Посмотреть обновление</button>' +
      '<button id="axmlPromptLater" class="outline-button full" type="button">Позже</button>');
    if (el("axmlPromptOpen")) el("axmlPromptOpen").onclick = function () { open(); };
    if (el("axmlPromptLater")) el("axmlPromptLater").onclick = function () { var close = el("modalClose"); if (close) close.click(); };
  }

  /* ---------- сведения о последнем релизе ---------- */
  function goodApkUrl(url) {
    return typeof url === "string" && /^https:\/\/github\.com\/Avorer\/[^\/]+\/releases\/download\/[^\/]+\/[^\/]+\.apk$/.test(url);
  }
  function fromMeta(data) {
    if (!data || !data.version || !goodApkUrl(data.apk)) throw new Error("Файл update.json имеет неверный формат.");
    return {
      version: String(data.version).replace(/^v/i, ""), code: Number(data.versionCode) || 0, url: data.apk,
      size: Number(data.size) || 0, sha256: /^[0-9a-f]{64}$/i.test(data.sha256 || "") ? String(data.sha256).toLowerCase() : "",
      notes: String(data.notes || "")
    };
  }
  function fromApi(data) {
    var i, asset = null;
    if (!data || !data.tag_name || !data.assets) throw new Error("Ответ GitHub не распознан.");
    for (i = 0; i < data.assets.length; i++) if (/\.apk$/i.test(data.assets[i].name)) { asset = data.assets[i]; break; }
    if (!asset || !goodApkUrl(asset.browser_download_url)) throw new Error("В релизе нет APK.");
    return { version: String(data.tag_name).replace(/^v/i, ""), code: 0, url: asset.browser_download_url, size: Number(asset.size) || 0, sha256: "", notes: String(data.body || "").slice(0, 2000) };
  }
  // «Что нового» из заметок релиза GitHub: убираем служебную разметку («## What's Changed», «by @… in …», «Full Changelog»)
  function cleanNotes(text) {
    var lines = String(text || "").replace(/\r/g, "").split("\n"), out = [], i, line;
    for (i = 0; i < lines.length; i++) {
      line = lines[i].replace(/^\s+|\s+$/g, "");
      if (/^\**Full Changelog\**\s*:/i.test(line) || /^#{1,6}\s*What'?s Changed\s*$/i.test(line) || /^#{1,6}\s*New Contributors\s*$/i.test(line)) continue;
      line = line.replace(/^#{1,6}\s*/, "").replace(/^[*\-]\s+/, "\u2022 ").replace(/\s+by\s+@[\w-]+\s+in\s+https?:\/\/\S+/i, "");
      line = line.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`/g, "").replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1");
      out.push(line);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  }
  function fetchJson(url) {
    return api.fetchText({ url: url }).then(function (r) { return JSON.parse(r.text); });
  }
  function loadRelease() {
    // сведения об APK берём из update.json, а текст «Что нового» — из заметок самого релиза (их правят уже после сборки)
    return fetchJson(META_URL).then(fromMeta).then(function (release) {
      return fetchJson(API_URL).then(function (data) {
        if (data && String(data.tag_name).replace(/^v/i, "") === release.version && data.body) release.notes = String(data.body);
        return release;
      }, function () { return release; });
    }).catch(function () {
      return fetchJson(API_URL).then(fromApi);
    });
  }
  function check() {
    if (state.checking) return Promise.resolve(null);
    state.checking = true; state.status = "checking"; state.message = ""; state.error = "";
    paint();
    return Promise.all([api.getAppInfo(), loadRelease()]).then(function (items) {
      var info = items[0], release = items[1];
      state.current = String(info.versionName || "—").replace(/^v/i, "");
      state.currentCode = Number(info.versionCode) || 0;
      state.release = release;
      state.newer = release.code > 0 && state.currentCode > 0 ? release.code > state.currentCode : newerName(release.version, state.current);
      state.version = release.version; state.notes = release.notes;
      state.status = state.newer ? "available" : "none";
      state.initialized = true; state.checking = false;
      notify();
      showAutomaticPrompt();
    }).catch(function (e) {
      state.checking = false; state.initialized = true;
      state.status = "error"; state.error = (e && e.message) || "Не удалось проверить обновления.";
      notify();
    });
  }

  /* ---------- загрузка и установка ---------- */
  function download() {
    if (!state.release || state.status === "downloading") return;
    state.status = "downloading"; state.progress = 0; state.message = ""; state.messageError = false;
    paint(); notify();
    api.download({ url: state.release.url, size: state.release.size, sha256: state.release.sha256 }).then(function (result) {
      state.fileName = result.fileName || "axml-update.apk";
      state.status = "ready"; state.progress = 100;
      notify();
    }).catch(function (e) {
      state.status = "error"; state.error = (e && e.message) || "Не удалось скачать обновление.";
      notify();
    });
  }
  function install() {
    state.message = ""; state.messageError = false;
    api.canInstall().then(function (r) {
      if (!r.allowed) {
        return api.requestInstallPermission().then(function () {
          state.message = "Разрешите AXML устанавливать приложения в настройках Android, вернитесь и нажмите «Установить» ещё раз.";
          state.messageError = false;
          paint();
        });
      }
      state.status = "installing"; state.fallback = false; paint();
      return api.install({ fileName: state.fileName }).then(function (r2) {
        if (r2 && r2.permissionRequired) {
          state.status = "ready"; state.message = "Разрешите AXML устанавливать приложения в настройках Android."; paint();
          return;
        }
        // дальше ответ приходит событием installStatus; если за 30 секунд ответа нет, открываем обычный системный установщик
        state.message = "Ожидаем подтверждение Android…"; state.waiting = true; paint();
        window.setTimeout(function () {
          if (!state.waiting || state.status !== "installing") return;
          state.waiting = false; state.fallback = true;   // дальше ответы PackageInstaller игнорируем: сессия закрывается при открытии обычного установщика
          state.message = "Android не показал окно подтверждения. Открываем обычный установщик…"; paint();
          var open = api.openInstaller ? api.openInstaller({ fileName: state.fileName }) : Promise.reject(new Error("не поддерживается"));
          open.catch(function (err) {
            state.fallback = false; state.status = "ready"; state.messageError = true;
            state.message = ((err && err.message) || "Не удалось открыть установщик.") + " Скачайте APK из релиза на GitHub и установите его вручную.";
            paint(); notify();
          });
        }, 30000);
      });
    }).catch(function (e) {
      state.status = "ready"; state.message = (e && e.message) || "Не удалось запустить установку."; state.messageError = true;
      paint(); notify();
    });
  }
  function onInstallStatus(event) {
    if (!event || state.fallback) return;
    state.waiting = false;
    if (event.status === "confirm") { state.status = "installing"; state.message = event.message || ""; state.messageError = false; }
    else if (event.status === "success") { state.status = "installing"; state.message = event.message || ""; state.messageError = false; }
    else { state.status = "ready"; state.message = event.message || "Android не смог установить обновление."; state.messageError = true; }
    paint(); notify();
  }
  function onProgress(p) {
    state.progress = Math.max(0, Math.min(100, Number(p && p.percent) || 0));
    var bar = document.getElementsByClassName("upd-bar-fill")[0], pct = document.getElementsByClassName("upd-pct")[0];
    if (bar) bar.style.width = state.progress + "%";
    if (pct) pct.textContent = state.progress + "%";
  }

  window.AvorerUpdate = {
    hasNew: hasNew,
    init: function (opts) {
      if (opts && opts.onChange) listeners.push(opts.onChange);
      if (opts && opts.openModal) openModalFn = opts.openModal;
      if (!progressHandle) {
        progressHandle = true;
        try { api.addListener("downloadProgress", onProgress); api.addListener("installStatus", onInstallStatus); } catch (e) {}
      }
      check();
    },
    open: open,
    check: check
  };
}());
