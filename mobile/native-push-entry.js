import { FirebaseMessaging } from "@capacitor-firebase/messaging";
import { LocalNotifications } from "@capacitor/local-notifications";

(function () {
  "use strict";
  var request = null, openChat = null, activeToken = "", listenersReady = false, registering = false;
  var enabledKey = "avorerxml-native-push-enabled";

  function platform() {
    try {
      if (!window.Capacitor || !window.Capacitor.isNativePlatform || !window.Capacitor.isNativePlatform()) return "";
      var value = window.Capacitor.getPlatform && window.Capacitor.getPlatform();
      return value === "android" ? value : "";
    } catch (e) { return ""; }
  }
  function enabledPreference() {
    try { return window.localStorage.getItem(enabledKey) === "1"; } catch (e) { return false; }
  }
  function setEnabled(value) {
    try {
      if (value) window.localStorage.setItem(enabledKey, "1");
      else window.localStorage.removeItem(enabledKey);
    } catch (e) {}
  }
  // тумблер «Звук» в настройках уведомлений AXML (js/notify.js хранит его в avorerxml-notify-local)
  function soundOn() {
    try {
      var raw = window.localStorage.getItem("avorerxml-notify-local"), data = raw ? JSON.parse(raw) : null;
      return !(data && data.sound === false);
    } catch (e) { return true; }
  }
  function sendToken(value) {
    if (!value || typeof value !== "string" || value.length > 4096) return Promise.resolve();
    activeToken = value;
    if (typeof request !== "function") return Promise.resolve();
    return request("fcmSubscribe", { token: value, platform: platform(), silent: !soundOn() });
  }
  function routeNotification(event) {
    var data = event && event.notification && event.notification.data;
    if (data && data.chatId !== undefined && typeof openChat === "function") openChat(data.chatId);
  }
  // В открытом приложении Android сам пуш не показывает: выводим системное уведомление сами
  // (сервер не шлёт пуш тому, кто смотрит этот чат, так что для открытого чата его не будет).
  var shownCounter = 0;
  async function showForeground(event) {
    try {
      var n = event && event.notification;
      if (!n || !(n.title || n.body)) return;
      var data = n.data || {};
      shownCounter = (shownCounter + 1) % 100000;
      await LocalNotifications.schedule({ notifications: [{
        id: 1000 + shownCounter,
        title: String(n.title || "AXML"), body: String(n.body || ""),
        channelId: soundOn() ? "avorerxml_messages" : "avorerxml_messages_silent",
        smallIcon: "ic_stat_axml",
        extra: { chatId: data.chatId }
      }] });
    } catch (e) {}
  }
  async function prepareListeners() {
    if (listenersReady) return;
    await FirebaseMessaging.addListener("tokenReceived", function (event) {
      if (enabledPreference() && event && event.token) sendToken(event.token).catch(function () {});
    });
    await FirebaseMessaging.addListener("notificationReceived", showForeground);
    await LocalNotifications.addListener("localNotificationActionPerformed", function (event) {
      var extra = event && event.notification && event.notification.extra;
      if (extra && extra.chatId !== undefined && typeof openChat === "function") openChat(extra.chatId);
    });
    await FirebaseMessaging.addListener("notificationActionPerformed", routeNotification);
    listenersReady = true;
  }
  async function ensureChannel() {
    if (platform() !== "android") return;
    try {
      await FirebaseMessaging.createChannel({
        id: "avorerxml_messages", name: "Сообщения",
        description: "Новые сообщения AXML", importance: 5,
        sound: "default", vibration: true
      });
      // без звука: сервер шлёт сюда пуши устройства, у которого выключен тумблер «Звук»
      await FirebaseMessaging.createChannel({
        id: "avorerxml_messages_silent", name: "Сообщения без звука",
        description: "Новые сообщения AXML без звука", importance: 2,
        vibration: false
      });
    } catch (e) {}
  }
  async function obtainAndSubscribe() {
    await ensureChannel();
    var permission = await FirebaseMessaging.checkPermissions();
    if (permission.receive !== "granted") permission = await FirebaseMessaging.requestPermissions();
    if (permission.receive !== "granted") {
      var denied = new Error("Разрешение на системные уведомления не предоставлено.");
      denied.kind = "denied";
      throw denied;
    }
    var result = await FirebaseMessaging.getToken();
    if (!result || !result.token) throw new Error("Firebase не выдал токен устройства.");
    await sendToken(result.token);
    return result.token;
  }
  async function onLogin() {
    if (!platform() || registering || !enabledPreference()) return;
    registering = true;
    try {
      await prepareListeners();
      await ensureChannel();
      var permission = await FirebaseMessaging.checkPermissions();
      if (permission.receive === "granted") {
        var result = await FirebaseMessaging.getToken();
        if (result && result.token) await sendToken(result.token);
      }
    } catch (e) {
      // Ошибки push не должны мешать входу в мессенджер.
    } finally { registering = false; }
  }
  function onLogout() {
    if (!platform()) return Promise.resolve();
    var previous = activeToken;
    activeToken = "";
    var unsubscribe = previous && typeof request === "function"
      ? request("fcmUnsubscribe", { token: previous }).catch(function () {})
      : Promise.resolve();
    return unsubscribe.then(function () { return FirebaseMessaging.deleteToken().catch(function () {}); });
  }

  window.AvorerNativePush = {
    init: function (options) {
      options = options || {};
      request = options.request || null;
      openChat = options.openChat || null;
    },
    isNative: function () { return !!platform(); },
    state: async function () {
      var current = platform();
      if (!current) return { status: "unsupported", reason: "no-push" };
      try {
        var permission = await FirebaseMessaging.checkPermissions();
        if (permission.receive === "denied") return { status: "denied", native: true, platform: current };
        return { status: enabledPreference() && permission.receive === "granted" ? "on" : "off", native: true, platform: current };
      } catch (e) { return { status: "unsupported", reason: "no-push" }; }
    },
    enable: async function () {
      if (!platform()) throw new Error("Нативные уведомления доступны только в приложении AXML.");
      if (registering) throw new Error("Подождите, выполняется регистрация уведомлений.");
      registering = true;
      try {
        await prepareListeners();
        var token = await obtainAndSubscribe();
        setEnabled(true);
        return token;
      } finally { registering = false; }
    },
    disable: async function () {
      var previous = activeToken;
      activeToken = "";
      setEnabled(false);
      if (previous && typeof request === "function") await request("fcmUnsubscribe", { token: previous });
      await FirebaseMessaging.deleteToken();
    },
    // тумблер «Звук» изменён: сообщаем серверу, какой канал выбирать для пушей этого устройства
    syncSound: async function () {
      if (!platform() || !enabledPreference()) return;
      try {
        var token = activeToken;
        if (!token) { var result = await FirebaseMessaging.getToken(); token = result && result.token; }
        if (token) await sendToken(token);
      } catch (e) {}
    },
    onLogin: onLogin,
    onLogout: onLogout
  };
}());
