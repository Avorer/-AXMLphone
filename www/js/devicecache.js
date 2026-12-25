/* Кеш файлов на телефоне (APK) и страница «Продвинутые настройки → Память устройства».
   Файлы чатов хранятся в IndexedDB; при превышении лимита удаляются самые давние. */
(function () {
  "use strict";
  var idb = window.indexedDB, DB = "avorerxml-cache", MAX_ONE = 120 * 1024 * 1024, db = null, queue = [], opening = false, failed = false;
  var LIMITS = [[104857600, "100 МБ"], [524288000, "500 МБ"], [1073741824, "1 ГБ"], [2147483648, "2 ГБ"], [0, "Без ограничения"]];
  var CATS = [["images", "Изображения", "#3b9eff"], ["stickers", "Стикеры", "#e5c04b"], ["gif", "GIF", "#a066e8"], ["video", "Видео", "#e5654a"], ["files", "Файлы", "#3ecf6e"], ["other", "Другое", "#8a949e"]];
  if (!idb) return;

  function limit() { var v = 524288000; try { var s = window.localStorage.getItem("avorerxml-cache-limit"); if (s !== null && s !== "") v = parseInt(s, 10) || 0; } catch (e) {} return v; }
  function setLimit(v) { try { window.localStorage.setItem("avorerxml-cache-limit", String(v)); } catch (e) {} }
  function fmt(n) { return n >= 1073741824 ? (n / 1073741824).toFixed(1) + " ГБ" : n >= 1048576 ? (n / 1048576).toFixed(n >= 104857600 ? 0 : 1) + " МБ" : n >= 1024 ? Math.round(n / 1024) + " КБ" : n + " Б"; }
  function kindOf(kind, mime) {
    if (kind) return kind;
    mime = String(mime || "");
    return mime.indexOf("image/gif") === 0 ? "gif" : mime.indexOf("image/") === 0 ? "images" : mime.indexOf("video/") === 0 ? "video" : "files";
  }
  function open(cb) {
    if (db) { cb(db); return; }
    if (failed) { cb(null); return; }
    queue.push(cb);
    if (opening) return;
    opening = true;
    var req;
    try { req = idb.open(DB, 1); } catch (e) { failed = true; opening = false; flush(null); return; }
    req.onupgradeneeded = function () {
      var d = req.result;
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta", { keyPath: "key" });
      if (!d.objectStoreNames.contains("blobs")) d.createObjectStore("blobs");
    };
    req.onsuccess = function () { db = req.result; opening = false; flush(db); };
    req.onerror = req.onblocked = function () { failed = true; opening = false; flush(null); };
  }
  function flush(d) { var q = queue; queue = []; for (var i = 0; i < q.length; i++) q[i](d); }

  function get(key, cb) {
    open(function (d) {
      if (!d) { cb(null); return; }
      var done = false;
      function fin(b) { if (!done) { done = true; cb(b || null); } }
      try {
        var tx = d.transaction(["blobs", "meta"], "readwrite"), r = tx.objectStore("blobs").get(key);
        r.onsuccess = function () {
          var blob = r.result;
          if (!blob) { fin(null); return; }
          var m = tx.objectStore("meta").get(key);
          m.onsuccess = function () { var v = m.result; if (v) { v.used = Date.now(); tx.objectStore("meta").put(v); } };
          fin(blob);
        };
        r.onerror = function () { fin(null); };
      } catch (e) { fin(null); }
    });
  }
  function put(key, blob, kind, name) {
    if (!blob || !blob.size || blob.size > MAX_ONE) return;
    open(function (d) {
      if (!d) return;
      try {
        var tx = d.transaction(["blobs", "meta"], "readwrite");
        tx.objectStore("blobs").put(blob, key);
        tx.objectStore("meta").put({ key: key, size: blob.size, kind: kindOf(kind, blob.type), name: name || "", used: Date.now() });
        tx.oncomplete = function () { trim(); };
      } catch (e) {}
    });
  }
  function allMeta(d, cb) {
    var out = [];
    try {
      var c = d.transaction("meta", "readonly").objectStore("meta").openCursor();
      c.onsuccess = function () { var cur = c.result; if (cur) { out.push(cur.value); cur["continue"](); } else cb(out); };
      c.onerror = function () { cb(out); };
    } catch (e) { cb(out); }
  }
  function removeKeys(d, keys, cb) {
    if (!keys.length) { if (cb) cb(); return; }
    try {
      var tx = d.transaction(["blobs", "meta"], "readwrite"), i;
      for (i = 0; i < keys.length; i++) { tx.objectStore("blobs")["delete"](keys[i]); tx.objectStore("meta")["delete"](keys[i]); }
      tx.oncomplete = tx.onerror = tx.onabort = function () { if (cb) cb(); };
    } catch (e) { if (cb) cb(); }
  }
  function trim() {
    var max = limit();
    if (!max) return;
    open(function (d) {
      if (!d) return;
      allMeta(d, function (list) {
        var total = 0, i, drop = [];
        for (i = 0; i < list.length; i++) total += list[i].size || 0;
        if (total <= max) return;
        list.sort(function (a, b) { return (a.used || 0) - (b.used || 0); });
        for (i = 0; i < list.length && total > max * 0.9; i++) { drop.push(list[i].key); total -= list[i].size || 0; }
        removeKeys(d, drop);
      });
    });
  }
  function stats(cb) {
    open(function (d) {
      var res = { total: 0, count: 0, kinds: {} }, i;
      for (i = 0; i < CATS.length; i++) res.kinds[CATS[i][0]] = { size: 0, count: 0 };
      if (!d) { cb(res); return; }
      allMeta(d, function (list) {
        var j, k;
        for (j = 0; j < list.length; j++) {
          k = res.kinds[list[j].kind] ? list[j].kind : "other";
          res.kinds[k].size += list[j].size || 0; res.kinds[k].count += 1; res.total += list[j].size || 0; res.count += 1;
        }
        cb(res);
      });
    });
  }
  function remove(kinds, cb) {
    open(function (d) {
      if (!d) { cb(); return; }
      allMeta(d, function (list) {
        var keys = [], i, k;
        for (i = 0; i < list.length; i++) { k = list[i].kind; if (!kinds[k] && !(kinds.other && !hasCat(k))) continue; keys.push(list[i].key); }
        removeKeys(d, keys, cb);
      });
    });
  }
  function hasCat(k) { for (var i = 0; i < CATS.length; i++) if (CATS[i][0] === k) return true; return false; }

  window.AvorerDeviceCache = { get: get, put: put, stats: stats, remove: remove };

  /* ---------- страницы настроек (стиль «Уведомления и звуки») ---------- */
  function injectCss() {
    if (document.getElementById("devCacheCss")) return;
    var s = document.createElement("style");
    s.id = "devCacheCss";
    s.appendChild(document.createTextNode(
      ".dm-sum{margin:6px 16px 4px;padding:16px;border-radius:14px;background:#fff;text-align:center}" +
      "body.dark .dm-sum,body.theme-green .dm-sum,body.theme-amber .dm-sum,body.theme-white .dm-sum,body.theme-synth .dm-sum,body.theme-newyear .dm-sum{background:rgba(255,255,255,.07)}" +
      ".dm-total{font-size:26px;font-weight:700}.dm-cap{opacity:.65;font-size:13px;margin-top:2px}" +
      ".dm-bar{display:-webkit-box;display:-ms-flexbox;display:flex;height:10px;margin-top:14px;border-radius:5px;overflow:hidden;background:rgba(128,128,128,.22)}" +
      ".dm-bar i{display:block;height:100%}" +
      ".dm-dot{display:inline-block;width:12px;height:12px;border-radius:50%}" +
      ".dm-btn{display:block;width:calc(100% - 32px);margin:14px 16px 6px;padding:13px;border:0;border-radius:12px;background:#e5484d;color:#fff;font-size:16px;font-weight:600}" +
      ".dm-btn[disabled]{opacity:.4}"));
    document.head.appendChild(s);
  }
  function ui() { return window.AvorerNotify && window.AvorerNotify.ui; }
  function show(html) { var a = ui().api(); a.openModal(ui().wrap(html)); a.fitModal(true, "ns-host"); }

  function advancedPage(back) {
    var u = ui();
    show(u.head("Продвинутые настройки", true) + '<div class="ns-scroll sm-scroll"><div class="ns-card">' +
      u.row({ id: "dmOpen", link: true, chevron: true, iconName: "memory", iconClass: "c-blue", name: "Память устройства", sub: "Кеш файлов, очистка и лимит" }) + '</div></div>');
    document.getElementById("nsBack").onclick = function () { if (back) back(); };
    document.getElementById("dmOpen").onclick = function () { memoryPage(function () { advancedPage(back); }); };
  }

  function memoryPage(back) {
    var u = ui(), a = u.api(), serial = a.serial(), chosen = {}, cur = limit(), esc = a.escapeHtml;
    injectCss();
    stats(function (st) {
      if (serial !== a.serial()) return;
      var bar = "", rows = "", i, c, info, sel = 0, lim = "";
      for (i = 0; i < CATS.length; i++) {
        c = CATS[i]; info = st.kinds[c[0]];
        if (info.size > 0 && st.total > 0) bar += '<i style="width:' + Math.max(1, info.size * 100 / st.total).toFixed(2) + '%;background:' + c[2] + '"></i>';
        rows += u.row({ id: "dmCat" + i, cls: "ns-static", name: c[1], sub: fmt(info.size) + (info.count ? " · " + info.count + " шт." : ""),
          iconName: null, toggleHtml: u.toggle("dmTg" + i, "off", c[1]) }).replace('<span class="ns-text">', '<span class="dm-dot" style="background:' + c[2] + ';margin:0 12px 0 4px"></span><span class="ns-text">');
      }
      for (i = 0; i < LIMITS.length; i++) lim += u.row({ id: "dmLim" + i, link: true, name: LIMITS[i][1], toggleHtml: u.toggle("dmLt" + i, LIMITS[i][0] === cur ? "on" : "off", LIMITS[i][1]) });
      show(u.head("Память устройства", true) + '<div class="ns-scroll sm-scroll">' +
        '<div class="dm-sum"><div class="dm-total">' + fmt(st.total) + '</div><div class="dm-cap">Занято кешем AXML</div><div class="dm-bar">' + bar + '</div></div>' +
        u.section("Что хранится") + '<div class="ns-card">' + rows + '</div>' +
        '<button id="dmClear" class="dm-btn" type="button" disabled>Очистить выбранное</button>' +
        u.section("Лимит кеша") + '<div class="ns-card">' + lim + '</div>' +
        '<div class="ns-hint">Просмотренные фото, видео и файлы сохраняются на телефоне, чтобы открываться без интернета. Когда место заканчивается, удаляются самые давно открытые.</div></div>');
      document.getElementById("nsBack").onclick = function () { if (back) back(); };
      function paint() {
        var n = 0, bytes = 0, j, btn = document.getElementById("dmClear");
        for (j = 0; j < CATS.length; j++) {
          var t = document.getElementById("dmTg" + j), on = !!chosen[CATS[j][0]];
          t.className = "ns-toggle ns-t-" + (on ? "on" : "off"); t.setAttribute("aria-checked", on ? "true" : "false");
          if (on) { n++; bytes += st.kinds[CATS[j][0]].size; }
        }
        btn.disabled = !n || !bytes;
        btn.textContent = n && bytes ? "Очистить выбранное (" + fmt(bytes) + ")" : "Очистить выбранное";
      }
      CATS.forEach(function (c, idx) {
        var h = function () { chosen[c[0]] = !chosen[c[0]]; paint(); };
        document.getElementById("dmCat" + idx).onclick = h;
        document.getElementById("dmTg" + idx).onclick = function (e) { if (e && e.stopPropagation) e.stopPropagation(); h(); };
      });
      LIMITS.forEach(function (l, idx) {
        var h = function () { setLimit(l[0]); trim(); memoryPage(back); };
        document.getElementById("dmLim" + idx).onclick = h;
        document.getElementById("dmLt" + idx).onclick = function (e) { if (e && e.stopPropagation) e.stopPropagation(); h(); };
      });
      document.getElementById("dmClear").onclick = function () { remove(chosen, function () { memoryPage(back); }); };
    });
  }

  window.AvorerDeviceMemory = { open: advancedPage };
})();
