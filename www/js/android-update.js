/* Нативное обновление AXML для Android. Остальные платформы не затрагивает. */
(function () {
  "use strict";
  var api = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApkUpdater;
  var state = { release: null, newer: false, initialized: false, checking: false, downloaded: false, fileName: "axml-update.apk", progress: 0 };
  var listeners = [], openModalFn = null, prompted = false;
  function notify() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function android() { return !!(api && /Android/i.test(navigator.userAgent || "")); }
  if (!android()) return;
  function versionParts(v) { return String(v || "").replace(/^v/i, "").split(/[.+-]/).map(function (x) { var n = parseInt(x, 10); return isNaN(n) ? 0 : n; }); }
  function newer(a, b) {
    var x = versionParts(a), y = versionParts(b), i;
    for (i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
    return false;
  }
  function check() {
    if (!android() || state.checking) return Promise.resolve(null);
    state.checking = true;
    return Promise.all([
      api.getAppInfo(),
      fetch("https://api.github.com/repos/Avorer/-AXMLphone/releases/latest", { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" }).then(function (r) {
        if (!r.ok) throw new Error("GitHub: HTTP " + r.status);
        return r.json();
      })
    ]).then(function (items) {
      var info = items[0], release = items[1], asset = null, i;
      for (i = 0; i < (release.assets || []).length; i++) {
        if (/\.apk$/i.test(release.assets[i].name || "")) { asset = release.assets[i]; break; }
      }
      state.release = asset ? { name: release.name || release.tag_name, version: String(release.tag_name || "").replace(/^v/i, ""), url: asset.browser_download_url, size: asset.size } : null;
      state.newer = !!(state.release && newer(state.release.version, info.versionName));
      state.error = "";
      state.initialized = true;
      notify();
      if (state.newer && !prompted && openModalFn) {
        prompted = true;
        openModalFn('<h3>Доступно обновление AXML</h3><p>Вышла новая версия <b>' + escapeText(state.release.version) + '</b>.</p><p class="account-hint">Можно скачать её прямо в приложении и установить через Android.</p><button id="axmlPromptOpen" class="primary-button full" type="button">Посмотреть обновление</button><button id="axmlPromptLater" class="plain-button" type="button">Позже</button>');
        var openButton = document.getElementById("axmlPromptOpen"), laterButton = document.getElementById("axmlPromptLater");
        if (openButton) openButton.onclick = function () { open(); };
        if (laterButton) laterButton.onclick = function () { var close = document.getElementById("modalClose"); if (close) close.click(); };
      }
      return state.release;
    }).catch(function (e) { state.error = e.message || "Не удалось проверить обновления"; notify(); return null; })
      .then(function (r) { state.checking = false; return r; });
  }
  function hasNew() { return android() && state.newer; }
  function open(refresh) {
    if (!android()) { if (refresh) refresh(); return; }
    var modal = document.getElementById("modalContent"), layer = document.getElementById("modalLayer");
    if (!modal || !layer) return;
    function render(message) {
      var r = state.release, html = '<h3>Обновление AXML</h3>';
      if (state.checking) html += '<p>Проверяем наличие новой версии…</p>';
      else if (state.newer && r) {
        html += '<p>Доступна версия <b>' + escapeText(r.version) + '</b>.</p>';
        html += '<p id="axmlUpdateStatus" class="account-hint">' + escapeText(message || (state.downloaded ? "Обновление загружено." : "Можно скачать обновление.")) + '</p>';
        if (!state.downloaded) html += '<div class="account-hint" id="axmlProgress"></div><button id="axmlDownload" class="primary-button full" type="button">Скачать обновление</button>';
        else html += '<button id="axmlInstall" class="primary-button full" type="button">Перезагрузить и установить</button>';
      } else html += '<p>' + escapeText(state.error || "Установлена последняя версия AXML.") + '</p>';
      html += '<button id="axmlCheck" class="outline-button full" type="button">Проверить ещё раз</button><button id="axmlBack" class="plain-button" type="button">Назад</button>';
      modal.innerHTML = html;
      document.getElementById("axmlBack").onclick = function () { if (refresh) refresh(); };
      document.getElementById("axmlCheck").onclick = function () { state.checking = true; render(); check().then(function () { render(); }); };
      if (document.getElementById("axmlDownload")) document.getElementById("axmlDownload").onclick = download;
      if (document.getElementById("axmlInstall")) document.getElementById("axmlInstall").onclick = install;
    }
    function download() {
      var button = document.getElementById("axmlDownload"), status = document.getElementById("axmlUpdateStatus");
      button.disabled = true; status.textContent = "Подготовка загрузки…";
      api.addListener("downloadProgress", function (p) {
        state.progress = p.percent || 0;
        var node = document.getElementById("axmlProgress");
        if (node) node.textContent = p.total > 0 ? "Загружено: " + Math.round(p.received / 1024) + " КБ из " + Math.round(p.total / 1024) + " КБ (" + state.progress + "%)" : "Загружено: " + Math.round(p.received / 1024) + " КБ";
      }).then(function (listener) { state.progressListener = listener; });
      api.download({ url: state.release.url }).then(function (result) {
        state.fileName = result.fileName || "axml-update.apk"; state.downloaded = true; render("Загрузка завершена."); 
      }).catch(function (e) { button.disabled = false; status(e.message || "Ошибка загрузки."); });
    }
    function install() {
      api.canInstall().then(function (r) {
        if (!r.allowed) { return api.requestInstallPermission().then(function () { render("Разрешите установку AXML из этого источника в настройках Android, затем вернитесь сюда."); }); }
        return api.install({ fileName: state.fileName }).then(function (r2) {
          if (r2 && r2.permissionRequired) render("Разрешите установку AXML из этого источника в настройках Android.");
        });
      }).catch(function (e) { render(e.message || "Не удалось запустить установщик."); });
    }
    render();
    if (!state.initialized) check().then(function () { render(); });
  }
  function escapeText(s) { return String(s || "").replace(/[&<>"]/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]; }); }
  window.AvorerUpdate = {
    hasNew: hasNew,
    init: function (opts) { if (opts && opts.onChange) listeners.push(opts.onChange); if (opts && opts.openModal) openModalFn = opts.openModal; if (android()) check(); },
    open: open,
    check: check
  };
}());
