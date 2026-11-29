/**
 * 页面内悬浮识别按钮 + 页面级快捷键
 *
 * 只在 tuxun.fun / google.com 上生效（见 manifest 的 content_scripts）。
 * 点击按钮或按下快捷键后，通知后台执行「截图 -> AI 分析 -> 自动选点」。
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
  let settings = { showFloatButton: true, shortcut: '' };

  function eventKeyName(event) {
    if (event.code && /^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
    if (event.code && /^Digit\d$/.test(event.code)) return event.code.slice(5);
    if (event.code && /^F\d{1,2}$/.test(event.code)) return event.code;

    const named = {
      Space: 'Space',
      Enter: 'Enter',
      Escape: 'Esc',
      Tab: 'Tab',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/'
    };

    return named[event.code] || (event.key ? event.key.toUpperCase() : '');
  }

  function parseShortcut(value) {
    const text = String(value || '').trim();
    if (!text) return null;

    const parts = text.split('+').map(function (part) { return part.trim(); }).filter(Boolean);
    if (parts.length < 2) return null;

    const key = parts.pop();
    return {
      key: key,
      ctrl: parts.indexOf('Ctrl') !== -1,
      alt: parts.indexOf('Alt') !== -1,
      shift: parts.indexOf('Shift') !== -1,
      meta: parts.indexOf('Cmd') !== -1 || parts.indexOf('Meta') !== -1
    };
  }

  function matchesShortcut(event, combo) {
    if (!combo) return false;
    if (event.ctrlKey !== combo.ctrl) return false;
    if (event.altKey !== combo.alt) return false;
    if (event.shiftKey !== combo.shift) return false;
    if (event.metaKey !== combo.meta) return false;
    return eventKeyName(event) === combo.key;
  }

  function ensureButton() {
    if (button && document.body && document.body.contains(button)) {
      updateButtonTitle();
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

    updateButtonTitle();
    document.body.appendChild(button);
  }

  function updateButtonTitle() {
    if (!button) return;
    const suffix = settings.shortcut ? '（' + settings.shortcut + '）' : '';
    button.title = 'AI 识别位置' + suffix;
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
    updateButtonTitle();
  }

  chrome.storage.local.get(['showFloatButton', 'shortcut']).then(function (saved) {
    settings.showFloatButton = saved.showFloatButton !== false;
    settings.shortcut = saved.shortcut || '';
    applySettings();
  }).catch(function () {});

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    let changed = false;
    if (changes.showFloatButton) {
      settings.showFloatButton = changes.showFloatButton.newValue !== false;
      changed = true;
    }
    if (changes.shortcut) {
      settings.shortcut = changes.shortcut.newValue || '';
      changed = true;
    }
    if (changed) applySettings();
  });

  chrome.runtime.onMessage.addListener(function (message) {
    if (message && message.action === 'analysisState') {
      setRunning(message.state === 'running');
    }
  });

  window.addEventListener('keydown', function (event) {
    if (event.isComposing) return;
    const combo = parseShortcut(settings.shortcut);
    if (!combo) return;
    if (!matchesShortcut(event, combo)) return;

    event.preventDefault();
    event.stopPropagation();
    startAnalysis();
  }, true);

  // ---- 换图自动识别 ----
  // page-hook.js 在主世界检测到 panoId / round 变化时用 postMessage 广播
  const AUTO_ANALYZE_DELAY = 2000;
  let autoTimer = null;
  let lastAutoKey = '';

  function scheduleAutoAnalyze(panoId, round) {
    if (!panoId) return;

    const key = String(panoId) + '|' + String(round === null || round === undefined ? '' : round);
    if (key === lastAutoKey) return;
    lastAutoKey = key;

    clearTimeout(autoTimer);
    autoTimer = setTimeout(function () {
      runAutoAnalyze(key, 0);
    }, AUTO_ANALYZE_DELAY);
  }

  function runAutoAnalyze(key, attempt) {
    chrome.storage.local.get(['autoAnalyze']).then(function (saved) {
      if (saved.autoAnalyze === false) return;
      if (document.hidden) return;

      const sending = chrome.runtime.sendMessage({ action: 'analyze' });
      if (!sending || typeof sending.then !== 'function') return;

      sending.then(function (response) {
        // 上一次识别还没结束，等一会儿再试
        if (response && response.busy && attempt < 2) {
          setTimeout(function () {
            runAutoAnalyze(key, attempt + 1);
          }, 3000);
        }
      }).catch(function () {});
    }).catch(function () {});
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window) return;

    const data = event.data;
    if (!data || data.source !== 'tuxun-ai' || data.type !== 'pano-changed') return;

    scheduleAutoAnalyze(data.panoId, data.round);
  });
})();
