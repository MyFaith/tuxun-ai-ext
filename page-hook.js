/**
 * 页面主世界脚本（由 background 通过 chrome.scripting.registerContentScripts
 * 以 world: "MAIN"、document_start 注册）。
 *
 * 负责两件事：
 * 1. 记录站点创建的 WebSocket，供扩展复用（积分赛选点用）
 * 2. 监听"换图"：从 WS 消息和普通 API 响应里提取当前 panoId / round，
 *    变化时向内容脚本广播，用于自动识别
 *
 * 换图信号的来源（三种对局一致）：
 *   - 积分赛：socket 消息 { type: "tick", panoId, ... }
 *   - 挑战/1v1：socket 消息 { data: { game: { rounds: [..., { panoId, round }] } } }
 *   - 首次加载：GET challenge/getGameInfo、solo/get 的响应
 */
(function () {
  if (window.__tuxunExtSockets) return;

  const NativeWebSocket = window.WebSocket;
  if (!NativeWebSocket) return;

  const sockets = new Set();
  window.__tuxunExtSockets = sockets;

  let lastPanoId = null;
  let lastRound = null;

  function report(info) {
    if (!info || !info.panoId) return;
    if (info.panoId === lastPanoId && info.round === lastRound) return;

    lastPanoId = info.panoId;
    lastRound = info.round;
    window.__tuxunExtPano = info;
    console.log('[tuxun-ai] 检测到换图:', info.panoId, info.round === null ? '' : ('#' + info.round));

    try {
      window.postMessage({
        source: 'tuxun-ai',
        type: 'pano-changed',
        panoId: info.panoId,
        round: info.round
      }, '*');
    } catch (error) {
      // 忽略
    }
  }

  function panoFromRoundList(rounds) {
    if (!Array.isArray(rounds) || !rounds.length) return null;
    const current = rounds[rounds.length - 1];
    if (!current || typeof current.panoId !== 'string' || !current.panoId) return null;
    return {
      panoId: current.panoId,
      round: typeof current.round === 'number' ? current.round : null
    };
  }

  function extractPano(message) {
    const data = message && message.data;
    if (!data || typeof data !== 'object') return null;

    // 积分赛的 tick
    if (data.type === 'tick' && typeof data.panoId === 'string' && data.panoId) {
      return { panoId: data.panoId, round: typeof data.round === 'number' ? data.round : null };
    }

    // 对局消息：{ game: { rounds: [...] } }
    const game = data.game || (data.data && data.data.game);
    if (game) {
      const fromRounds = panoFromRoundList(game.rounds);
      if (fromRounds) return fromRounds;
    }

    // 普通 API 直接返回对局对象：{ id, type, rounds: [...] }
    const direct = panoFromRoundList(data.rounds);
    if (direct) return direct;

    if (typeof data.panoId === 'string' && data.panoId) {
      return { panoId: data.panoId, round: typeof data.round === 'number' ? data.round : null };
    }

    return null;
  }

  // 结构化提取失败时，退化为扫描文本里最后一个 panoId
  function extractPanoFromText(text) {
    const matched = String(text).match(/"panoId"\s*:\s*"([^"]+)"/g);
    if (!matched || !matched.length) return null;

    const last = matched[matched.length - 1];
    const value = /"panoId"\s*:\s*"([^"]+)"/.exec(last);
    if (!value || !value[1]) return null;

    return { panoId: value[1], round: null };
  }

  function inspectText(text) {
    if (typeof text !== 'string' || text.indexOf('panoId') === -1) return;

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      const fallback = extractPanoFromText(text);
      if (fallback) report(fallback);
      return;
    }

    const info = extractPano(parsed) || extractPanoFromText(text);
    if (info) report(info);
  }

  class PatchedWebSocket extends NativeWebSocket {
    constructor() {
      super(...arguments);
      this.__tuxunExtLastMessageAt = 0;
      sockets.add(this);

      this.addEventListener('message', function (event) {
        this.__tuxunExtLastMessageAt = Date.now();
        inspectText(event.data);
      });

      this.addEventListener('close', function () {
        sockets.delete(this);
      });

      console.log('[tuxun-ai] 已接管页面 WebSocket:', this.url);
    }
  }

  window.WebSocket = PatchedWebSocket;

  // ---- 普通 API：挑战页 getGameInfo、1v1 solo/get ----
  function inspectApiResponse(url, text) {
    if (!url || typeof text !== 'string') return;
    if (url.indexOf('/api/v0/tuxun/') === -1) return;
    if (url.indexOf('getGameInfo') === -1 && url.indexOf('/solo/get') === -1) return;

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return;
    }
    if (!parsed || parsed.success === false || !parsed.data) return;

    const info = extractPano({ data: parsed.data });
    if (info) report(info);
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function () {
      const args = arguments;
      let url = '';
      try {
        url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      } catch (error) {
        url = '';
      }

      const promise = nativeFetch.apply(this, args);

      if (url && url.indexOf('/api/v0/tuxun/') !== -1) {
        try {
          promise.then(function (response) {
            try {
              response.clone().text()
                .then(function (text) { inspectApiResponse(url, text); })
                .catch(function () {});
            } catch (error) {
              // 忽略
            }
          }).catch(function () {});
        } catch (error) {
          // 忽略
        }
      }

      return promise;
    };
  }

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      this.__tuxunExtUrl = url;
    } catch (error) {
      // 忽略
    }
    return nativeOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const xhr = this;
    xhr.addEventListener('load', function () {
      try {
        if (!xhr.responseType || xhr.responseType === 'text') {
          inspectApiResponse(xhr.__tuxunExtUrl, xhr.responseText);
        }
      } catch (error) {
        // 忽略
      }
    });
    return nativeSend.apply(this, arguments);
  };

  window.__tuxunExtHookVersion = 3;
})();
