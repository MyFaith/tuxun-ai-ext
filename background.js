import {
  FORMATS,
  resolveFormat,
  buildRequest,
  parseResponse,
  extractErrorMessage,
  alternateChatTokenParam
} from './providers.js';

import {
  parseCoordinates,
  stripCoordinateLine,
  detectPage,
  placePin,
  pinOnPointPage,
  handlePinMessage
} from './tuxun.js';

console.log('Background service worker started');

// 视觉模型（尤其是推理模型）耗时较长，这里给足超时时间
const REQUEST_TIMEOUT_MS = 60000;

// 未填写模型时按接口格式给一个默认值
const DEFAULT_MODELS = {
  [FORMATS.OPENAI_CHAT]: 'gemini-2.0-flash',
  [FORMATS.OPENAI_RESPONSES]: 'gpt-4.1-mini',
  [FORMATS.ANTHROPIC]: 'claude-sonnet-4-5'
};

// 回答本身很短，但推理/思考模型会把额度花在思考上，给宽一点更稳
const DEFAULT_MAX_TOKENS = 32768;
const MAX_MAX_TOKENS = 131072;

// 主世界脚本（记录页面 WebSocket）用 API 动态注册：
// manifest 的静态 content_scripts 对 world: "MAIN" 支持不可靠，
// 会被当成隔离世界执行，导致页面里看不到 __tuxunExtSockets。
const PAGE_HOOK_ID = 'tuxun-page-hook';

async function ensurePageHook() {
  try {
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [PAGE_HOOK_ID] });
    const current = registered && registered[0];

    if (current && current.world === 'MAIN' && current.runAt === 'document_start') {
      return;
    }
    if (current) {
      await chrome.scripting.unregisterContentScripts({ ids: [PAGE_HOOK_ID] }).catch(() => {});
    }

    await chrome.scripting.registerContentScripts([{
      id: PAGE_HOOK_ID,
      matches: ['*://*.tuxun.fun/*'],
      js: ['page-hook.js'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: false,
      persistAcrossSessions: true
    }]);
    console.log('[tuxun-ai] 主世界脚本已注册');
  } catch (error) {
    console.warn('[tuxun-ai] 主世界脚本注册失败', error);
  }
}

chrome.runtime.onInstalled.addListener(ensurePageHook);
chrome.runtime.onStartup.addListener(ensurePageHook);
ensurePageHook();

const ANALYSIS_PROMPT = `我在玩图寻，一个和geoguessr类似的游戏，根据我提供的图片分析信息，包括：地貌、人的肤色、路标、文字、交通标识、建筑风格、电线杆、车牌等信息，告诉我该图片所在的位置，越精确越好。
1. 我不需要你回答分析过程，只告诉我答案即可。请用中文回答！
2. 我是地理小白，必须要包含方位，我只知道东南西北！
3. 必须按格式输出，不能缺少任何信息，下侧为输出格式与示例！

输出格式（严格两行）：
大洲 > 国家(位于大洲的方位) > 市(位于国家的方位)
坐标：纬度,经度

输出示例：
非洲 > 马达加斯加(非洲的东南部) > 贝富塔卡(马达加斯加的南部)
坐标：-23.3500, 43.6667

坐标必须写成"纬度,经度"的十进制数字：纬度在前（南纬为负），经度在后（西经为负），保留 4 位小数，不能省略。`;

// 有些网关会强制返回流式响应（SSE），把增量文本拼回完整内容
function joinSseText(text) {
  const pieces = [];

  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;

    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;

    let event;
    try {
      event = JSON.parse(payload);
    } catch (error) {
      continue;
    }

    const choice = event && Array.isArray(event.choices) ? (event.choices[0] || {}) : null;
    const delta = choice && (choice.delta || choice.message);
    if (delta) {
      if (typeof delta.content === 'string') {
        pieces.push(delta.content);
      } else if (Array.isArray(delta.content)) {
        for (const part of delta.content) {
          if (part && typeof part.text === 'string') pieces.push(part.text);
        }
      }
    }

    // Anthropic 流式事件
    if (event && event.type === 'content_block_delta' && event.delta && typeof event.delta.text === 'string') {
      pieces.push(event.delta.text);
    }

    // Responses 流式事件
    if (event && typeof event.delta === 'string' && /output_text|text_delta/.test(String(event.type || ''))) {
      pieces.push(event.delta);
    }
  }

  return pieces.join('');
}

// 读取响应文本并尽量解析成 JSON
async function readResponseBody(response) {
  const text = (await response.text()).replace(/^\uFEFF/, '');
  if (!text) {
    return { text: '', data: null };
  }

  try {
    return { text, data: JSON.parse(text) };
  } catch (error) {
    // 强制流式返回时（SSE），把增量拼成完整文本再交给解析器
    if (/\bdata:\s*\{/.test(text)) {
      const streamed = joinSseText(text);
      if (streamed.trim()) {
        return { text, data: { output_text: streamed } };
      }
    }

    // 少数网关会在 JSON 前后带杂字符，试着截出 JSON 主体
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return { text, data: JSON.parse(text.slice(start, end + 1)) };
      } catch (nestedError) {
        // 忽略，交给报错分支输出响应片段
      }
    }

    // 少数接口直接返回纯文本答案
    const trimmed = text.trim();
    if (trimmed && trimmed.length <= 500 && !/^[<\[{]/.test(trimmed) && !trimmed.startsWith('data:')) {
      return { text, data: trimmed };
    }

    return { text, data: null };
  }
}

// 把响应体压缩成一小段，方便在报错里直接看出返回了什么
function describeBody(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '（响应为空）';
  const snippet = value.length > 180 ? value.slice(0, 180) + '...' : value;
  return '：' + snippet;
}

// 发送一次请求，返回 { response, text, data }
async function sendRequest(request, signal) {
  const response = await fetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal
  });
  const { text, data } = await readResponseBody(response);
  return { response, text, data };
}

// 长请求期间定时调用扩展 API，避免 service worker 被浏览器判定空闲而回收
let keepAliveTimer = null;

function startKeepAlive() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20000);
}

function stopKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

// 添加全局变量来存储当前的 AbortController
let currentController = null;

// 同一时间只允许一次识别，避免连点造成并发请求互相覆盖
let analysisRunning = false;

// 分析函数
async function analyzeLocation(screenshot) {
  try {
    console.log('Starting analysis with screenshot');

    // 获取存储的设置
    const settings = await chrome.storage.local.get(['apiKey', 'apiUrl', 'model', 'apiFormat', 'maxTokens']);
    const apiKey = settings.apiKey;
    const apiUrl = settings.apiUrl;

    // 输出额度：用户可在弹窗里调整，推理模型建议调大
    const configuredMax = Number(settings.maxTokens);
    const maxTokens = (Number.isFinite(configuredMax) && configuredMax >= 256)
      ? Math.min(Math.round(configuredMax), MAX_MAX_TOKENS)
      : DEFAULT_MAX_TOKENS;

    if (!apiKey || !apiUrl) {
      throw new Error('请先设置API域名和API Key');
    }

    // 决定使用哪种接口格式（自动识别或用户手动指定）
    const format = resolveFormat(settings.apiFormat, apiUrl, settings.model);
    const model = (settings.model || '').trim()
      || DEFAULT_MODELS[format]
      || DEFAULT_MODELS[FORMATS.OPENAI_CHAT];

    // 按格式组装完整请求：地址 / 请求头 / 请求体
    let request = buildRequest({
      format,
      apiKey,
      baseUrl: apiUrl,
      model,
      prompt: ANALYSIS_PROMPT,
      screenshot,
      maxTokens
    });
    console.log('Sending request to: ' + request.url + ' [' + request.format + ']');

    // 创建新的 AbortController 并保存到全局
    currentController = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      if (currentController) currentController.abort();
    }, REQUEST_TIMEOUT_MS);

    startKeepAlive();

    try {
      let { response, text, data } = await sendRequest(request, currentController.signal);

      // 新版 OpenAI 模型在 chat/completions 下不接受 max_tokens，
      // 服务端提示应该用哪个参数时自动换参数重试一次
      if (!response.ok) {
        const currentTokenParam = Object.prototype.hasOwnProperty.call(request.body, 'max_completion_tokens')
          ? 'max_completion_tokens'
          : 'max_tokens';
        const nextTokenParam = request.format === FORMATS.OPENAI_CHAT
          ? alternateChatTokenParam(response.status, text)
          : null;

        if (nextTokenParam && nextTokenParam !== currentTokenParam) {
          console.warn('Retrying with ' + nextTokenParam + ' instead of ' + currentTokenParam);
          request = buildRequest({
            format,
            apiKey,
            baseUrl: apiUrl,
            model,
            prompt: ANALYSIS_PROMPT,
            screenshot,
            maxTokens,
            tokenParam: nextTokenParam
          });
          ({ response, text, data } = await sendRequest(request, currentController.signal));
        }
      }

      if (!response.ok) {
        // 尽量从各家不同的错误响应结构里提取可读信息
        const detail = extractErrorMessage(data) || (text ? text.slice(0, 200) : '');
        throw new Error('API请求失败: ' + response.status + (detail ? ' - ' + detail : ''));
      }

      const content = parseResponse(request.format, data);
      if (!content) {
        // Responses 接口把推理 token 也算进 max_output_tokens，额度太小时会拿不到文本
        if (data && data.status === 'incomplete') {
          const reason = (data.incomplete_details && data.incomplete_details.reason) || 'unknown';
          throw new Error('模型输出被截断（' + reason + '，当前上限 ' + maxTokens
            + '），请在弹窗里把"最大输出"调大（如 65536）或换用非推理模型');
        }
        // chat/completions 输出额度用尽时 content 会是空串
        const finishReason = (data && data.choices && data.choices[0] && data.choices[0].finish_reason)
          || (data && data.stop_reason)
          || '';
        if (finishReason === 'length' || finishReason === 'max_tokens') {
          throw new Error('模型把 ' + maxTokens + ' 个输出额度全用在了思考上，没有产生答案。'
            + '请在弹窗里把"最大输出"改成 65536 或更大，或换用非推理模型');
        }

        console.error('Unexpected API response:', request.url, data || text);
        throw new Error('API返回无法解析' + describeBody(text));
      }

      // 发送结果
      await chrome.storage.local.set({ lastResult: content });

      return content;

    } catch (error) {
      if (error.name === 'AbortError') {
        if (timedOut) {
          throw new Error('请求超时（' + Math.round(REQUEST_TIMEOUT_MS / 1000) + '秒），请检查网络或更换模型');
        }
        if (error.message && error.message !== 'The user aborted a request.') {
          throw error;
        }
        throw new Error('已取消识别');
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      stopKeepAlive();
      currentController = null;
    }

  } catch (error) {
    console.error('Analysis error:', error);
    await chrome.storage.local.set({
      lastResult: '错误: ' + error.message
    });
    throw error;
  }
}

// 页面内的结果气泡（注入到页面里执行，必须自包含）
function renderToast(payload) {
  const POS_KEY = 'tuxun-ai-toast-position-v2';

  const existing = document.querySelector('.toast-container');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.className = 'toast-container';

  // 恢复上次拖拽保存的位置
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
  } catch (error) {
    saved = null;
  }
  if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
    const maxLeft = Math.max(8, window.innerWidth - 320);
    const maxTop = Math.max(8, window.innerHeight - 120);
    container.style.left = Math.min(Math.max(8, saved.left), maxLeft) + 'px';
    container.style.top = Math.min(Math.max(8, saved.top), maxTop) + 'px';
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  }

  const toast = document.createElement('div');
  toast.className = 'toast toast-' + payload.state;

  const icon = document.createElement('div');
  icon.className = 'toast-icon';
  if (payload.state === 'loading') {
    const spinner = document.createElement('span');
    spinner.className = 'toast-spinner';
    icon.appendChild(spinner);
  } else {
    icon.textContent = payload.state === 'error' ? '!' : '✓';
  }

  const body = document.createElement('div');
  body.className = 'toast-body';

  if (payload.title) {
    const title = document.createElement('div');
    title.className = 'toast-title';
    title.textContent = payload.title;
    body.appendChild(title);
  }

  const message = document.createElement('div');
  message.className = 'toast-message';
  message.textContent = payload.message;
  body.appendChild(message);

  if (payload.meta && payload.meta.length) {
    const meta = document.createElement('div');
    meta.className = 'toast-meta';
    for (const item of payload.meta) {
      const chip = document.createElement('span');
      chip.className = 'toast-chip' + (item.tone ? ' toast-chip-' + item.tone : '');
      chip.textContent = item.text;
      meta.appendChild(chip);
    }
    body.appendChild(meta);
  }

  const side = document.createElement('div');
  side.className = 'toast-side';

  let timerSpan = null;
  let timer = null;
  let autoCloseTimer = null;
  if (payload.showTimer) {
    timerSpan = document.createElement('span');
    timerSpan.className = 'toast-timer';
    timerSpan.textContent = '0s';
    side.appendChild(timerSpan);
  }

  const close = document.createElement('span');
  close.className = 'toast-close';
  close.textContent = '×';
  close.title = '关闭';
  close.setAttribute('role', 'button');
  side.appendChild(close);

  toast.appendChild(icon);
  toast.appendChild(body);
  toast.appendChild(side);
  container.appendChild(toast);
  document.body.appendChild(container);

  // 拖动气泡到任意位置，位置记在 localStorage 里
  let dragState = null;

  function onMouseMove(event) {
    if (!dragState) return;
    const width = container.offsetWidth;
    const height = container.offsetHeight;
    const left = Math.min(Math.max(8, event.clientX - dragState.offsetX), Math.max(8, window.innerWidth - width - 8));
    const top = Math.min(Math.max(8, event.clientY - dragState.offsetY), Math.max(8, window.innerHeight - height - 8));

    container.style.left = left + 'px';
    container.style.top = top + 'px';
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  }

  function onMouseUp() {
    if (!dragState) return;
    dragState = null;
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);

    try {
      const rect = container.getBoundingClientRect();
      localStorage.setItem(POS_KEY, JSON.stringify({
        left: Math.round(rect.left),
        top: Math.round(rect.top)
      }));
    } catch (error) {
      // 忽略
    }
  }

  toast.addEventListener('mousedown', function (event) {
    if (event.target && event.target.closest && event.target.closest('.toast-close')) return;

    const rect = container.getBoundingClientRect();
    dragState = { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };

    container.style.left = rect.left + 'px';
    container.style.top = rect.top + 'px';
    container.style.right = 'auto';
    container.style.bottom = 'auto';

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    event.preventDefault();
  });

  close.onclick = function () {
    if (timer) clearInterval(timer);
    if (autoCloseTimer) clearTimeout(autoCloseTimer);
    container.remove();
    if (payload.cancelable) {
      chrome.runtime.sendMessage({ action: 'cancelAnalysis' });
    }
  };

  // 自动选点完成后自动关闭气泡
  if (payload.autoClose > 0) {
    autoCloseTimer = setTimeout(function () {
      if (timer) clearInterval(timer);
      container.remove();
    }, payload.autoClose);
  }

  if (payload.showTimer && timerSpan) {
    let seconds = 0;
    timer = setInterval(function () {
      seconds += 1;
      timerSpan.textContent = seconds + 's';
    }, 1000);
  }
}

const TOAST_TITLES = {
  loading: '正在识别',
  result: '分析结果',
  error: '识别失败'
};

async function showToast(message, options = {}) {
  const state = options.state || 'result';
  const payload = {
    state,
    title: options.title !== undefined ? options.title : (TOAST_TITLES[state] || ''),
    message: String(message || ''),
    meta: Array.isArray(options.meta) ? options.meta : [],
    showTimer: !!options.showTimer,
    cancelable: !!options.cancelable,
    autoClose: Number(options.autoClose) > 0 ? Number(options.autoClose) : 0
  };

  const tabId = await getCurrentTabId().catch(() => null);
  if (!tabId) return;

  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ['styles/toast.css']
  });

  await chrome.scripting.executeScript({
    target: { tabId },
    func: renderToast,
    args: [payload]
  });
}

// 获取当前标签页 ID 的辅助函数
async function getCurrentTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab.id;
}

// 通知页面里的悬浮按钮切换状态
function notifyTab(tabId, state) {
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, { action: 'analysisState', state }).catch(() => {});
}

// 一次完整流程：截图 -> AI 分析 ->（可选）自动选点
async function performAnalysis() {
  const tabId = await getCurrentTabId();
  const screenshot = await getLatestScreenshot();
  if (!screenshot) {
    throw new Error('截图失败');
  }

  const raw = await analyzeLocation(screenshot);
  const outcome = {
    text: stripCoordinateLine(raw) || raw,
    raw: raw,
    coords: null,
    pin: null,
    note: ''
  };

  const { autoPin } = await chrome.storage.local.get(['autoPin']);
  if (autoPin === false) {
    return outcome;
  }

  // 只有图寻的对局页面才继续，其它页面直接返回分析结果
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const page = tab ? detectPage(tab.url) : null;
  if (!page) {
    return outcome;
  }

  const coords = parseCoordinates(raw);
  if (!coords) {
    outcome.note = '未解析到坐标';
    return outcome;
  }
  outcome.coords = coords;

  try {
    const pin = page === 'point'
      ? await pinOnPointPage(tabId, coords.lat, coords.lng)
      : await placePin(tabId, coords.lat, coords.lng);
    outcome.pin = pin;
  } catch (error) {
    outcome.pin = { ok: false, message: error.message };
  }

  return outcome;
}

// 把选点情况转成气泡上的标签
function buildToastMeta(outcome) {
  const meta = [];

  if (outcome.coords) {
    meta.push({
      text: '坐标 ' + outcome.coords.lat.toFixed(4) + ', ' + outcome.coords.lng.toFixed(4)
    });
  }

  if (outcome.pin) {
    if (outcome.pin.ok) {
      meta.push({ text: '已自动选点', tone: 'ok' });
    } else {
      meta.push({ text: '选点失败：' + outcome.pin.message, tone: 'error' });
    }
  } else if (outcome.note) {
    meta.push({ text: outcome.note, tone: 'warn' });
  }

  return meta;
}

// 获取最新截图的函数
async function getLatestScreenshot() {
  // 先执行一次重绘
  await chrome.scripting.executeScript({
    target: { tabId: await getCurrentTabId() },
    func: () => {
      // 强制浏览器重新渲染
      document.body.style.webkitTransform = 'scale(1)';
      void document.body.offsetHeight; // 触发重排
      document.body.style.webkitTransform = '';
    }
  });

  // 等待一小段时间确保重绘完成
  await new Promise(resolve => setTimeout(resolve, 100));

  // 然后进行截图
  return await chrome.tabs.captureVisibleTab();
}

// 添加域名检查函数
async function isAllowedDomain() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL(tab.url);
  return url.hostname.endsWith('tuxun.fun') || url.hostname.endsWith('google.com');
}

// 添加消息监听器来处理取消请求
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 页面回传的自动选点结果
  if (handlePinMessage(request)) {
    sendResponse({ received: true });
    return;
  }
  if (request.action === 'cancelAnalysis' && currentController) {
    // 先设置错误信息，再中止请求
    const error = new Error('已取消识别');
    currentController.abort(error);
    currentController = null;
  }
  if (request.action === 'analyze') {
    // 已经有一次识别在跑，直接告诉调用方
    if (analysisRunning) {
      sendResponse({ success: false, busy: true });
      return;
    }

    analysisRunning = true;
    sendResponse({ success: true });

    // 异步执行分析
    (async () => {
      const tabId = await getCurrentTabId().catch(() => null);
      try {
        // 检查域名
        if (!await isAllowedDomain()) {
          throw new Error('此插件仅支持在 tuxun.fun 和 google.com 使用');
        }

        notifyTab(tabId, 'running');

        // 识别中的气泡：带计时器和关闭按钮
        await showToast('正在分析画面中的地理特征…', {
          state: 'loading',
          showTimer: true,
          cancelable: true
        });

        const outcome = await performAnalysis();
        await showToast(outcome.text, {
          state: 'result',
          meta: buildToastMeta(outcome),
          // 自动选点成功后 3 秒自动关闭
          autoClose: outcome.pin && outcome.pin.ok ? 3000 : 0
        });
        chrome.runtime.sendMessage({
          action: 'analysisComplete',
          result: outcome.text
        }).catch(console.error);
      } catch (error) {
        await showToast(error.message, { state: 'error' });
        chrome.runtime.sendMessage({
          action: 'analysisError',
          error: error.message
        }).catch(console.error);
      } finally {
        analysisRunning = false;
        notifyTab(tabId, 'done');
      }
    })();

    return true;
  }
});

// 修改快捷键监听部分也做相同的改动
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'analyze-location') {
    if (analysisRunning) return;

    analysisRunning = true;
    const tabId = await getCurrentTabId().catch(() => null);

    try {
      // 检查域名
      if (!await isAllowedDomain()) {
        throw new Error('此插件仅支持在 tuxun.fun 和 google.com 使用');
      }

      const { apiKey, apiUrl } = await chrome.storage.local.get(['apiKey', 'apiUrl']);
      if (!apiKey || !apiUrl) {
        return;
      }

      notifyTab(tabId, 'running');

      await showToast('正在分析画面中的地理特征…', {
        state: 'loading',
        showTimer: true,
        cancelable: true
      });

      const outcome = await performAnalysis();
      await showToast(outcome.text, {
        state: 'result',
        meta: buildToastMeta(outcome),
        autoClose: outcome.pin && outcome.pin.ok ? 3000 : 0
      });

    } catch (error) {
      console.error('Shortcut analysis error:', error);
      await showToast(error.message, { state: 'error' });
    } finally {
      analysisRunning = false;
      notifyTab(tabId, 'done');
    }
  }
});