/**
 * 页面内悬浮识别按钮
 *
 * 只在 tuxun.fun / google.com 上生效（见 manifest 的 content_scripts）。
 * 点击按钮后通知后台执行「截图 -> AI 分析 -> 自动选点」。
 */
(function () {
  if (window.__tuxunAiFloatLoaded) return;
  window.__tuxunAiFloatLoaded = true;

  const BTN_CLASS = 'tuxun-ai-float';
  const ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="7"></circle>'
    + '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"></circle>'
    + '<path d="M12 1.8v3.4M12 18.8v3.4M1.8 12h3.4M18.8 12h3.4"></path>'
    + '</svg>';

  let button = null;
  let running = false;
  let fallbackTimer = null;
  let settings = { showFloatButton: true };

  function ensureButton() {
    if (button && document.body && document.body.contains(button)) {
      return;
    }
    if (!document.body) return;

    button = document.createElement('div');
    button.className = BTN_CLASS;
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.innerHTML = ICON_SVG + '<span class="tuxun-ai-spinner"></span>';

    button.addEventListener('click', startAnalysis);
    button.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        startAnalysis();
      }
    });

    button.title = 'AI 识别位置';
    document.body.appendChild(button);
  }

  function removeButton() {
    if (button) {
      button.remove();
      button = null;
    }
  }

  function setRunning(value) {
    running = !!value;
    if (!button) return;
    button.classList.toggle('is-loading', running);
    button.setAttribute('aria-busy', running ? 'true' : 'false');
  }

  function startAnalysis() {
    if (running) return;

    setRunning(true);

    try {
      const sending = chrome.runtime.sendMessage({ action: 'analyze' });
      if (sending && typeof sending.then === 'function') {
        sending.then(function (response) {
          if (response && response.busy) setRunning(false);
        }).catch(function () {
          setRunning(false);
        });
      }
    } catch (error) {
      setRunning(false);
    }

    // 兜底：万一没收到结束消息，3 分钟后自动恢复
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(function () {
      setRunning(false);
    }, 180000);
  }

  function applySettings() {
    if (settings.showFloatButton) {
      ensureButton();
    } else {
      removeButton();
    }
  }

  chrome.storage.local.get(['showFloatButton']).then(function (saved) {
    settings.showFloatButton = saved.showFloatButton !== false;
    applySettings();
  }).catch(function () {});

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes.showFloatButton) {
      settings.showFloatButton = changes.showFloatButton.newValue !== false;
      applySettings();
    }
  });

  chrome.runtime.onMessage.addListener(function (message) {
    if (message && message.action === 'analysisState') {
      setRunning(message.state === 'running');
    }
  });

  // ---- 换图自动识别 ----
  // page-hook.js 在主世界检测到 panoId / round 变化时用 postMessage 广播
  const AUTO_ANALYZE_DELAY = 2500;
  const triggeredPano = new Set();
  let autoTimer = null;

  function scheduleAutoAnalyze(panoId, source) {
    if (!panoId) return;
    if (triggeredPano.has(panoId)) return;

    triggeredPano.add(panoId);
    console.log('[tuxun-ai] 收到换图信号:', panoId, '来源:', source);

    clearTimeout(autoTimer);
    autoTimer = setTimeout(function () {
      runAutoAnalyze(panoId, 0);
    }, AUTO_ANALYZE_DELAY);
  }

  function runAutoAnalyze(panoId, attempt) {
    chrome.storage.local.get(['autoAnalyze']).then(function (saved) {
      if (saved.autoAnalyze === false) return;
      if (document.hidden) return;

      console.log('[tuxun-ai] 开始自动识别:', panoId);
      const sending = chrome.runtime.sendMessage({ action: 'analyze' });
      if (!sending || typeof sending.then !== 'function') return;

      sending.then(function (response) {
        // 上一次识别还没结束，等一会儿再试
        if (response && response.busy && attempt < 2) {
          setTimeout(function () {
            runAutoAnalyze(panoId, attempt + 1);
          }, 3000);
        }
      }).catch(function () {});
    }).catch(function () {});
  }

  window.addEventListener('message', function (event) {
    const data = event.data;
    if (!data || data.source !== 'tuxun-ai' || data.type !== 'pano-changed') return;

    scheduleAutoAnalyze(data.panoId, 'websocket/api');
  });

  // 兜底：主世界钩子没生效时，用资源加载记录里街景信息请求的 pano 参数判断换图
  // 站点只在"加载本回合街景"时请求 getPanoInfo，移动视角不会触发
  const PANO_API = /\/mapProxy\/(?:getPanoInfo|getTuxunPanoInfo|getQQPanoInfo)/;
  const seenResourcePano = new Set();

  function handleResource(url) {
    if (!url || !PANO_API.test(url)) return;

    const matched = /[?&]pano=([^&]+)/.exec(url);
    if (!matched) return;

    let panoId = matched[1];
    try {
      panoId = decodeURIComponent(panoId);
    } catch (error) {
      // 保留原始值
    }

    if (!panoId || seenResourcePano.has(panoId)) return;
    seenResourcePano.add(panoId);
    scheduleAutoAnalyze(panoId, 'resource');
  }

  if (typeof PerformanceObserver === 'function') {
    try {
      const observer = new PerformanceObserver(function (list) {
        for (const entry of list.getEntries()) handleResource(entry.name);
      });
      observer.observe({ type: 'resource', buffered: true });
    } catch (error) {
      // 忽略
    }
  }
})();
