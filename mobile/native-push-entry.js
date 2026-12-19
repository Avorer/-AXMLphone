import { PushNotifications } from "@capacitor/push-notifications";

(function () {
  "use strict";

  var request = null;
  var openChat = null;
  var registeredToken = "";
  var listenersReady = false;
  var registering = false;

  function nativePlatform() {
    try {
      return !!(window.Capacitor && window.Capacitor.isNativePlatform &&
        window.Capacitor.isNativePlatform() && window.Capacitor.getPlatform &&
        window.Capacitor.getPlatform() === "android");
    } catch (e) {
      return false;
    }
  }

  function sendToken(value) {
    if (!value || typeof value !== "string" || value.length > 4096) return;
    registeredToken = value;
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
      // В активном приложении уведомления и звук обрабатывает текущий интерфейс.
    });
    await PushNotifications.addListener("pushNotificationActionPerformed", function (action) {
      var data = action && action.notification && action.notification.data;
      if (data && data.chatId !== undefined && typeof openChat === "function") {
        openChat(data.chatId);
      }
    });
    listenersReady = true;
  }

  async function onLogin() {
    if (!nativePlatform() || registering) return;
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
      if (permission.receive !== "granted") {
        permission = await PushNotifications.requestPermissions();
      }
      if (permission.receive === "granted") {
        await PushNotifications.register();
      }
    } catch (e) {
      // Push — дополнительная функция; ошибки не должны мешать входу в мессенджер.
    } finally {
      registering = false;
    }
  }

  function onLogout() {
    var previous = registeredToken;
    registeredToken = "";
    if (previous && typeof request === "function") {
      request("fcmUnsubscribe", { token: previous }).catch(function () {});
    }
  }

  window.AvorerNativePush = {
    init: function (options) {
      options = options || {};
      request = options.request || null;
      openChat = options.openChat || null;
    },
    onLogin: onLogin,
    onLogout: onLogout
  };
}());
