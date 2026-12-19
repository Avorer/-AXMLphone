/* Обновление AVORERXML для Android. Интерфейс повторяет AXML Desktop; установка выполняется системным установщиком Android. */
(function () {
  "use strict";
  var api = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApkUpdater;
  var state = {
    status: "idle", current: "", version: "", notes: "", progress: 0,
    error: "", message: "", fileName: "axml-update.apk", downloaded: false,
    release: null, checking: false, initialized: false, progressListener: null
  };
  var listeners = [], openModalFn = null, prompted = false, backFn = null;
  function android() { return !!(api && /Android/i.test(navigator.userAgent || "")); }
  if (!android()) return;
  function notify() {
    listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} });
    paint();
  }
  function el(id) { return document.getElementById(id); }
  function escapeText(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c];
    });
  }
  function versionParts(v) {
    return String(v || "").replace(/^v/i, "").split(/[.+-]/).map(function (x) {
      var n = parseInt(x, 10); return isNaN(n) ? 0 : n;
    });
  }
  function newer(a, b) {
    var x = versionParts(a), y = versionParts(b), i;
    for (i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
  }
  function hasNew() {
    return state.status === "available" || state.status === "downloading" ||
      state.status === "ready" || state.status === "installing";
  }
  function statusText() {
    if (state.status === "checking") return "Проверяем обновления…";
    if (state.status === "none") return "У вас последняя версия.";
    if (state.status === "available") return "Доступна новая версия " + state.version + ".";
    if (state.status === "downloading") return "Скачиваем версию " + state.version + "…";
    if (state.status === "ready") return "Версия " + state.version + " скачана и готова к установке.";
    if (state.status === "installing") return "Запускаем системную установку…";
    if (state.status === "error") return state.error || "Не удалось проверить обновления.";
    return "Нажмите «Проверить обновления».";
  }
  function installHint() {
    return "После нажатия AXML закроется и откроется системное окно Android для подтверждения установки.";
  }
  function view() {
    var h = '<div class="upd-line">Установлена версия <b>' + escapeText(state.current || "—") + '</b></div>';
    h += '<div class="upd-status' + (state.status === "error" ? " upd-err" : "") + '">' + escapeText(state.message || statusText()) + '</div>';
    if ((state.status === "available" || state.status === "downloading" || state.status === "ready") && state.notes) {
      h += '<div class="upd-notes-title">Что нового</div><div class="upd-notes">' + escapeText(state.notes) + '</div>';
    }
    if (state.status === "downloading") {
      h += '<div class="upd-bar"><div class="upd-bar-fill" style="width:' + Math.max(0, Math.min(100, state.progress)) + '%"></div></div>';
      h += '<div class="upd-pct">' + state.progress + '%</div>';
    }
    if (state.status === "available") h += '<button id="updGo" class="primary-button full" type="button">Скачать и установить</button>';
    if (state.status === "ready") {
      h += '<div class="upd-hint">' + escapeText(installHint()) + '</div>';
      h += '<button id="updInstall" class="primary-button full" type="button">Перезагрузить и установить</button>';
    }
    if (state.status === "none" || state.status === "error" || state.status === "idle") {
      h += '<button id="updCheck" class="primary-button full" type="button">Проверить обновления</button>';
    }
    h += '<button id="updBack" class="outline-button full" type="button">Назад</button>';
    return h;
  }
  function paint() {
    var root = el("updRoot");
    if (!root) return;
    root.innerHTML = view();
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
    else paint();
  }
  function showAutomaticPrompt() {
    if (!state.newer || prompted || !openModalFn) return;
    prompted = true;
    openModalFn('<h3>Доступно обновление AXML</h3><p>Вышла новая версия <b>' +
      escapeText(state.version) + '</b>.</p><p class="account-hint">Можно скачать её прямо в приложении и установить через Android.</p>' +
      '<button id="axmlPromptOpen" class="primary-button full" type="button">Посмотреть обновление</button>' +
      '<button id="axmlPromptLater" class="plain-button full" type="button">Позже</button>');
    if (el("axmlPromptOpen")) el("axmlPromptOpen").onclick = function () { open(); };
    if (el("axmlPromptLater")) el("axmlPromptLater").onclick = function () {
      var close = el("modalClose"); if (close) close.click();
    };
  }
  function check() {
    if (state.checking) return Promise.resolve(null);
    state.checking = true;
    state.status = "checking"; state.message = ""; state.error = "";
    paint();
    return Promise.all([
      api.getAppInfo(),
      fetch("https://api.github.com/repos/Avorer/-AXMLphone/releases/latest", {
        headers: { Accept: "application/vnd.github+json" }, cache: "no-store"
      }).then(function (r) {
        if (r.status === 404) return null;
        if (r.status === 403) {
          throw new Error("GitHub временно ограничил запросы (HTTP 403). Подождите немного и попробуйте снова.");
        }
        if (!r.ok) throw new Error("Не удалось проверить GitHub (HTTP " + r.status + ").");
        return r.json();
      })
    ]).then(function (items) {
      var info = items[0], release = items[1], asset = null, i;
      state.current = String(info.versionName || "—");
      if (!release) {
        state.release = null;
        state.newer = false;
        state.version = "";
        state.notes = "";
        state.status = "none";
        state.message = "Пока нет опубликованных обновлений. Когда выйдет новая версия AXML, она появится здесь.";
        state.initialized = true;
        state.error = "";
        state.checking = false;
        notify();
        return null;
      }
      for (i = 0; i < (release.assets || []).length; i++) {
        if (/\.apk$/i.test(release.assets[i].name || "")) { asset = release.assets[i]; break; }
      }
      state.release = asset ? {
        name: release.name || release.tag_name,
        version: String(release.tag_name || "").replace(/^v/i, ""),
        url: asset.browser_download_url,
        size: asset.size,
        notes: release.body || ""
      } : null;
      state.newer = !!(state.release && newer(state.release.version, state.current));
      state.version = state.release ? state.release.version : "";
      state.notes = state.release ? state.release.notes : "";
      state.status = state.newer ? "available" : "none";
      state.initialized = true;
      state.error = "";
      state.checking = false;
      notify();
      showAutomaticPrompt();
      return state.release;
    }).catch(function (e) {
      state.checking = false; state.initialized = true;
      state.status = "error"; state.error = e.message || "Не удалось проверить обновления.";
      notify(); return null;
    });
  }
  function download() {
    if (!state.release || state.status === "downloading") return;
    state.status = "downloading"; state.progress = 0; state.message = "";
    paint();
    var listen = api.addListener("downloadProgress", function (p) {
      state.progress = Math.max(0, Math.min(100, Number(p.percent) || 0));
      paint();
    });
    Promise.resolve(listen).then(function (listener) {
      state.progressListener = listener;
      return api.download({ url: state.release.url });
    }).then(function (result) {
      if (state.progressListener && state.progressListener.remove) state.progressListener.remove();
      state.progressListener = null;
      state.fileName = result.fileName || "axml-update.apk";
      state.downloaded = true; state.status = "ready"; state.progress = 100;
      state.message = ""; paint(); notify();
    }).catch(function (e) {
      if (state.progressListener && state.progressListener.remove) state.progressListener.remove();
      state.progressListener = null;
      state.status = "error"; state.error = e.message || "Не удалось скачать обновление.";
      paint(); notify();
    });
  }
  function install() {
    state.status = "installing"; state.message = ""; paint();
    api.canInstall().then(function (r) {
      if (!r.allowed) {
        return api.requestInstallPermission().then(function () {
          state.status = "ready";
          state.message = "Разрешите установку AXML из этого источника в настройках Android, затем вернитесь сюда и нажмите кнопку ещё раз.";
          paint();
        });
      }
      return api.install({ fileName: state.fileName }).then(function (r2) {
        if (r2 && r2.permissionRequired) {
          state.status = "ready";
          state.message = "Разрешите установку AXML из этого источника в настройках Android.";
          paint();
        }
      });
    }).catch(function (e) {
      state.status = "ready"; state.message = e.message || "Не удалось запустить установщик.";
      paint();
    });
  }
  window.AvorerUpdate = {
    hasNew: hasNew,
    init: function (opts) {
      if (opts && opts.onChange) listeners.push(opts.onChange);
      if (opts && opts.openModal) openModalFn = opts.openModal;
      check();
    },
    open: open,
    check: check
  };
}());
