/**
 * 图寻（tuxun.fun）自动选点
 *
 * 挑战页自己是通过 GET /api/v0/tuxun/challenge/getGameInfo?challengeId=...
 * 恢复对局的，返回的 data.id 就是 gameId；
 * 选点/提交答案分别走 GET /api/v0/tuxun/{type}/pin 和 /guess（带 gameId、lat、lng）。
 * 这里复用同一套接口，并且放到页面上下文里请求，这样会自动带上登录 Cookie。
 */

const pendingPins = new Map();

/**
 * 判断当前地址是不是图寻的挑战页
 */
export function isChallengeUrl(url) {
  return /^https?:\/\/(?:[^/]*\.)?tuxun\.fun\/challenge\//i.test(String(url || ''));
}

/**
 * 判断页面属于哪种对局：
 *   challenge  挑战页 /challenge/:challengeId（HTTP 接口提交）
 *   solo       1v1 / 组队匹配页 /solo/:gameId（HTTP 接口提交）
 *   point      积分赛 /point（WebSocket 提交）
 *   其它返回 null
 */
export function detectPage(url) {
  const value = String(url || '');
  if (!/^https?:\/\/(?:[^/]*\.)?tuxun\.fun\//i.test(value)) return null;

  let pathname = '';
  try {
    pathname = new URL(value).pathname;
  } catch (error) {
    return null;
  }

  if (pathname.indexOf('/challenge/') === 0) return 'challenge';
  if (pathname.indexOf('/solo/') === 0) return 'solo';
  if (pathname === '/point' || pathname.indexOf('/point/') === 0) return 'point';
  return null;
}

/**
 * 去掉回答里的"坐标：..."那一行（结果气泡里会用标签单独展示坐标）
 */
export function stripCoordinateLine(text) {
  const lines = String(text || '').split(/\n/).filter(function (line) {
    return !/(?:^|\s)(?:坐标|经纬度|coordinates?)\s*[:：]/i.test(line);
  });
  return lines.join('\n').trim();
}

function parseCoordinateLine(line) {
  const value = String(line || '');
  const match = /(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,，、/]?\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?/i.exec(value);
  if (!match) return null;

  let lat = Number(match[1]);
  let lng = Number(match[3]);

  if (match[2] && match[2].toUpperCase() === 'S') lat = -Math.abs(lat);
  if (match[4] && match[4].toUpperCase() === 'W') lng = -Math.abs(lng);

  // 偶尔会把经纬度写反
  if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) {
    const swap = lat;
    lat = lng;
    lng = swap;
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  return { lat, lng };
}

/**
 * 从 AI 回答里提取经纬度，支持：
 *   坐标：-23.3500, 43.6667
 *   坐标：23.35S, 43.66E
 */
export function parseCoordinates(text) {
  const source = String(text || '');

  const labelled = /(?:坐标|经纬度|coordinates?)\s*[:：]?\s*([^\n]+)/i.exec(source);
  if (labelled) {
    const parsed = parseCoordinateLine(labelled[1]);
    if (parsed) return parsed;
  }

  for (const line of source.split(/\n/)) {
    const parsed = parseCoordinateLine(line);
    if (parsed) return parsed;
  }

  return null;
}

/**
 * 注入到页面上下文里执行：拿到对局信息，然后选点并提交。
 * 必须完全自包含（不能引用外部变量），结果通过 runtime 消息回传给后台。
 */
export function pinScript(payload) {
  function report(outcome) {
    try {
      const sending = chrome.runtime.sendMessage({
        action: 'tuxunPinResult',
        requestId: payload.requestId,
        result: outcome
      });
      if (sending && typeof sending.catch === 'function') {
        sending.catch(function () {});
      }
    } catch (error) {
      // 扩展上下文失效时忽略
    }
  }

  async function run() {
    const result = { ok: false, message: '' };

    // 挑战页用 challengeId，1v1 匹配页的路径段就是 gameId
    const matched = /^\/(challenge|solo)\/([^/?#]+)/.exec(location.pathname);
    if (!matched) {
      result.message = '当前页面不是可自动选点的对局页';
      return result;
    }

    const pageKind = matched[1];
    const pageId = decodeURIComponent(matched[2]);

    const headers = {
      accept: 'application/json',
      'x-req-trace': (self.crypto && self.crypto.randomUUID)
        ? self.crypto.randomUUID()
        : String(Date.now()) + Math.random().toString(16).slice(2)
    };

    const infoUrl = pageKind === 'challenge'
      ? '/api/v0/tuxun/challenge/getGameInfo?challengeId=' + encodeURIComponent(pageId)
      : '/api/v0/tuxun/solo/get?gameId=' + encodeURIComponent(pageId);

    const infoRes = await fetch(infoUrl, { credentials: 'include', headers });
    const info = await infoRes.json().catch(function () { return null; });
    const game = info && info.data;

    if (!infoRes.ok || !game || !game.id || info.success === false) {
      result.message = (info && (info.info || info.message || info.msg))
        || ('获取对局失败(' + infoRes.status + ')，请确认已经进入对局并处于登录状态');
      return result;
    }

    if (game.status === 'finish') {
      result.message = '当前对局已结束，无法提交';
      return result;
    }

    const gameType = game.type || (pageKind === 'solo' ? 'solo' : 'challenge');
    // 兜底：/solo 页面默认走 game 接口，挑战页默认走 challenge
    let endpoint = pageKind === 'solo' ? 'game' : 'challenge';
    if (['team', 'team_match', 'solo', 'solo_match', 'battle_royale', 'rank'].indexOf(gameType) !== -1) {
      endpoint = 'game';
    } else if (gameType === 'infinity') {
      endpoint = 'infinity';
    } else if (gameType.indexOf('streak') !== -1) {
      endpoint = 'streak';
    }

    const query = '?gameId=' + encodeURIComponent(game.id)
      + '&lat=' + encodeURIComponent(payload.lat)
      + '&lng=' + encodeURIComponent(payload.lng);

    // 先把选点位置同步到对局里（失败不影响提交）
    try {
      await fetch('/api/v0/tuxun/' + endpoint + '/pin' + query, { credentials: 'include', headers });
    } catch (error) {
      // 忽略，继续提交
    }

    const guessRes = await fetch('/api/v0/tuxun/' + endpoint + '/guess' + query, {
      credentials: 'include',
      headers
    });
    const guess = await guessRes.json().catch(function () { return null; });

    if (!guessRes.ok || !guess || guess.success === false) {
      result.message = (guess && (guess.info || guess.message || guess.msg))
        || ('提交失败(' + guessRes.status + ')');
      return result;
    }

    result.ok = true;
    result.gameId = game.id;
    result.type = gameType;
    return result;
  }

  // 不把 Promise 返回给 executeScript，结果统一走 runtime 消息回传
  run().then(report).catch(function (error) {
    report({ ok: false, message: (error && error.message) || '选点请求异常' });
  });
}

/**
 * 处理页面回传的选点结果，返回 true 表示这条消息已被消费。
 */
export function handlePinMessage(message) {
  if (!message || message.action !== 'tuxunPinResult') return false;

  const entry = pendingPins.get(message.requestId);
  if (entry) {
    clearTimeout(entry.timer);
    pendingPins.delete(message.requestId);
    entry.resolve(message.result || { ok: false, message: '页面没有返回选点结果' });
  }
  return true;
}

/**
 * 在主世界里执行：通过页面自己的 WebSocket 提交积分赛选点。
 * 必须完全自包含（不能引用外部变量）。
 */
export function sendPointPin(payload) {
  const sockets = window.__tuxunExtSockets;
  if (!sockets || typeof sockets.forEach !== 'function') {
    return {
      ok: false,
      code: 'NO_HOOK',
      message: '页面钩子未运行，请刷新页面（扩展更新后必须刷新）'
    };
  }

  const open = [];
  const states = [];
  sockets.forEach(function (candidate) {
    if (!candidate) return;
    states.push(candidate.readyState);
    if (candidate.readyState === 1) open.push(candidate);
  });

  if (!open.length) {
    return {
      ok: false,
      code: 'NOT_OPEN',
      message: '页面连接未就绪（共 ' + sockets.size + ' 条，状态 ' + (states.join('/') || '无') + '）'
    };
  }

  // 优先用最近收到过消息的连接（正在收对局数据），否则用最后创建的
  let socket = open[open.length - 1];
  let newest = 0;
  for (const candidate of open) {
    const receivedAt = candidate.__tuxunExtLastMessageAt || 0;
    if (receivedAt > newest) {
      newest = receivedAt;
      socket = candidate;
    }
  }

  try {
    console.log('[tuxun-ai] 通过页面连接发送选点:', socket.url, '连接数:', sockets.size, '可用:', open.length);
    socket.send(JSON.stringify({
      scope: 'tuxun',
      data: { type: 'pin', lat: payload.lat, lng: payload.lng }
    }));
    socket.send(JSON.stringify({
      scope: 'tuxun',
      data: { type: 'confirm', lat: payload.lat, lng: payload.lng }
    }));
  } catch (error) {
    return {
      ok: false,
      code: 'SEND_FAILED',
      message: '发送选点失败：' + ((error && error.message) || '未知错误')
    };
  }

  return { ok: true, channel: 'ws' };
}

/**
 * 触发页面自己重连（页面在 visibilitychange 时会唤醒 socket）
 */
export function nudgeReconnect() {
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * 积分赛（/point）选点：在页面主世界通过 WebSocket 发送 pin + confirm
 */
export async function pinOnPointPage(tabId, lat, lng) {
  const attempt = async () => {
    const injections = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: sendPointPin,
      args: [{ lat: lat, lng: lng }]
    });
    const result = injections && injections[0] && injections[0].result;
    return result || { ok: false, code: 'EMPTY', message: '页面没有返回结果' };
  };

  const first = await attempt();
  if (first.ok) return first;

  // 连接可能在重连中：轻推一下页面，再重试一次
  if (first.code === 'NOT_OPEN') {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: nudgeReconnect,
      args: []
    }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return await attempt();
  }

  return first;
}

/**
 * 在指定标签页里选点并提交，返回 { ok, message, gameId, type }
 */
export function placePin(tabId, lat, lng, timeoutMs = 20000) {
  return new Promise(function (resolve, reject) {
    if (!tabId) {
      resolve({ ok: false, message: '找不到当前标签页' });
      return;
    }

    const requestId = (globalThis.crypto && globalThis.crypto.randomUUID)
      ? globalThis.crypto.randomUUID()
      : String(Date.now()) + Math.random().toString(16).slice(2);

    const timer = setTimeout(function () {
      if (!pendingPins.has(requestId)) return;
      pendingPins.delete(requestId);
      resolve({ ok: false, message: '选点超时（' + Math.round(timeoutMs / 1000) + ' 秒）' });
    }, timeoutMs);

    pendingPins.set(requestId, { resolve, timer });

    chrome.scripting.executeScript({
      target: { tabId },
      func: pinScript,
      args: [{ lat, lng, requestId }]
    }).catch(function (error) {
      if (!pendingPins.has(requestId)) return;
      clearTimeout(timer);
      pendingPins.delete(requestId);
      reject(error);
    });
  });
}
