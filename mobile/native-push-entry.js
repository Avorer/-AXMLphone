import { PushNotifications } from "@capacitor/push-notifications";

(function () {
  "use strict";

  var request = null;
  var openChat = null;
  var registeredToken = "";
  var listenersReady = false;
  var registering = false;
  var TOKEN_KEY = "avorerxml-fcm-token";

  function platform() {
    try {
      if (!window.Capacitor || !window.Capacitor.isNativePlatform ||
          !window.Capacitor.isNativePlatform() || !window.Capacitor.getPlatform) return "";
      return window.Capacitor.getPlatform();
    } catch (e) { return ""; }
  }

  function nativePlatform() { return platform() === "android"; }

  function savedToken() {
    try { return window.localStorage.getItem(TOKEN_KEY) || registeredToken || ""; }
    catch (e) { return registeredToken || ""; }
  }

  function sendToken(value) {
    if (!value || typeof value !== "string" || value.length > 4096) return;
    registeredToken = value;
    try { window.localStorage.setItem(TOKEN_KEY, value); } catch (e) {}
    if (typeof request !== "function") return;
    request("fcmSubscribe", { token: value, platform: "android" }).catch(function () {});
  }

  async function prepareListeners() {
    if (listenersReady) return;
    await PushNotifications.addListener("registration", function (token) {
      sendToken(token && token.value);
    });
    await PushNotifications.addListener("registrationError", function () {
      registering = false;
    });
    await PushNotifications.addListener("pushNotificationReceived", function () {
      // Foreground messages are rendered by the in-app messenger UI.
    });
    await PushNotifications.addListener("pushNotificationActionPerformed", function (action) {
      var data = action && action.notification && action.notification.data;
      if (data && data.chatId !== undefined && typeof openChat === "function") openChat(data.chatId);
    });
    listenersReady = true;
  }

  async function permissionState() {
    if (!nativePlatform()) return { status: "unsupported", reason: "no-push" };
    try {
      var permission = await PushNotifications.checkPermissions();
      if (permission.receive === "granted") return { status: "on", platform: "android" };
      if (permission.receive === "denied") return { status: "denied", platform: "android" };
      return { status: "off", platform: "android" };
    } catch (e) {
      return { status: "unsupported", reason: "no-push" };
    }
  }

  async function registerWithPermission() {
    if (!nativePlatform()) throw new Error("Нативные уведомления доступны только в приложении.");
    if (registering) return permissionState();
    registering = true;
    try {
      await prepareListeners();
      await PushNotifications.createChannel({
        id: "avorerxml_messages",
        name: "Сообщения",
        description: "Новые сообщения AVORERXML",
        importance: 5,
        sound: "default",
        vibration: true
      });
      var permission = await PushNotifications.checkPermissions();
      if (permission.receive !== "granted") permission = await PushNotifications.requestPermissions();
      if (permission.receive !== "granted") {
        return { status: permission.receive === "denied" ? "denied" : "off", platform: "android" };
      }
      await PushNotifications.register();
      return { status: "on", platform: "android" };
    } finally { registering = false; }
  }

  async function onLogin() {
    if (!nativePlatform()) return;
    try { await registerWithPermission(); } catch (e) {
      // Push is optional and must never block sign-in.
    }
  }

  function unsubscribeToken(value) {
    if (value && typeof request === "function") {
      request("fcmUnsubscribe", { token: value }).catch(function () {});
    }
  }

  function disable() {
    var previous = savedToken();
    registeredToken = "";
    try { window.localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    unsubscribeToken(previous);
    return Promise.resolve({ status: "off", platform: "android" });
  }

  function onLogout() {
    var previous = savedToken();
    registeredToken = "";
    try { window.localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    unsubscribeToken(previous);
  }

  window.AvorerNativePush = {
    init: function (options) {
      options = options || {};
      request = options.request || null;
      openChat = options.openChat || null;
    },
    state: permissionState,
    enable: registerWithPermission,
    disable: disable,
    onLogin: onLogin,
    onLogout: onLogout
  };
}());
