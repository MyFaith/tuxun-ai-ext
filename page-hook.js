/**
 * 页面主世界脚本：记录站点创建的 WebSocket 实例。
 *
 * tuxun 的积分赛（/point）等实时对局是通过 WebSocket 提交选点的：
 *   { scope: "tuxun", data: { type: "pin", lat, lng } }
 *   { scope: "tuxun", data: { type: "confirm", lat, lng } }
 * 扩展要复用页面自己的连接，就必须在「主世界」里拿到实例。
 *
 * 注意：这个文件由 background 通过 chrome.scripting.registerContentScripts
 * 以 world: "MAIN" 动态注册，而不是写在 manifest 的 content_scripts 里
 * （静态清单对 world 的支持不可靠，会导致脚本跑在隔离世界而拿不到连接）。
 */
(function () {
  if (window.__tuxunExtSockets) return;

  const NativeWebSocket = window.WebSocket;
  if (!NativeWebSocket) return;

  const sockets = new Set();
  window.__tuxunExtSockets = sockets;

  class PatchedWebSocket extends NativeWebSocket {
    constructor() {
      super(...arguments);
      this.__tuxunExtLastMessageAt = 0;
      sockets.add(this);

      // 记录最后收到消息的时间，方便挑出"正在收对局数据"的那条连接
      this.addEventListener('message', function () {
        this.__tuxunExtLastMessageAt = Date.now();
      });

      this.addEventListener('close', function () {
        sockets.delete(this);
      });

      console.log('[tuxun-ai] 已接管页面 WebSocket:', this.url);
    }
  }

  window.WebSocket = PatchedWebSocket;
  window.__tuxunExtHookVersion = 2;
})();
