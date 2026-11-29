import {
  FORMATS,
  FORMAT_OPTIONS,
  formatLabel,
  resolveFormat,
  resolveEndpoint
} from './providers.js';

const toastEl = () => document.getElementById('toast');

let toastTimer = null;

function showToast(message) {
  const toast = toastEl();
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

document.addEventListener('DOMContentLoaded', async () => {
  const apiUrlInput = document.getElementById('apiUrl');
  const apiKeyInput = document.getElementById('apiKey');
  const modelInput = document.getElementById('model');
  const maxTokensInput = document.getElementById('maxTokens');
  const formatSelect = document.getElementById('apiFormat');
  const endpointHint = document.getElementById('endpointHint');
  const autoPinInput = document.getElementById('autoPin');
  const autoAnalyzeInput = document.getElementById('autoAnalyze');
  const floatInput = document.getElementById('showFloatButton');

  // 渲染接口格式选项
  for (const option of FORMAT_OPTIONS) {
    const item = document.createElement('option');
    item.value = option.value;
    item.textContent = option.label;
    formatSelect.appendChild(item);
  }

  // 加载保存的设置
  const saved = await chrome.storage.local.get([
    'apiKey', 'apiUrl', 'model', 'apiFormat',
    'autoPin', 'autoAnalyze', 'showFloatButton', 'maxTokens'
  ]);

  if (saved.apiKey) apiKeyInput.value = saved.apiKey;
  if (saved.apiUrl) apiUrlInput.value = saved.apiUrl;
  if (saved.model) modelInput.value = saved.model;
  if (saved.maxTokens) maxTokensInput.value = saved.maxTokens;
  formatSelect.value = saved.apiFormat || FORMATS.AUTO;
  autoPinInput.checked = saved.autoPin !== false;
  autoAnalyzeInput.checked = saved.autoAnalyze !== false;
  floatInput.checked = saved.showFloatButton !== false;

  // 实时显示最终会请求哪个地址，方便排查配置
  function updateHint() {
    const baseUrl = apiUrlInput.value.trim();
    const model = modelInput.value.trim();

    if (!baseUrl) {
      endpointHint.textContent = '填写域名后，这里会显示实际请求的接口地址';
      endpointHint.classList.remove('error');
      return;
    }

    const format = resolveFormat(formatSelect.value, baseUrl, model);
    try {
      const endpoint = resolveEndpoint(baseUrl, format);
      endpointHint.textContent = '实际请求: ' + endpoint;
      endpointHint.title = endpoint + ' · ' + formatLabel(format);
      endpointHint.classList.remove('error');
    } catch (error) {
      endpointHint.textContent = error.message;
      endpointHint.title = '';
      endpointHint.classList.add('error');
    }
  }

  apiUrlInput.addEventListener('input', updateHint);
  modelInput.addEventListener('input', updateHint);
  formatSelect.addEventListener('change', updateHint);
  updateHint();

  function readForm() {
    return {
      apiKey: apiKeyInput.value.trim(),
      apiUrl: apiUrlInput.value.trim(),
      model: modelInput.value.trim(),
      apiFormat: formatSelect.value,
      autoPin: autoPinInput.checked,
      autoAnalyze: autoAnalyzeInput.checked,
      showFloatButton: floatInput.checked,
      maxTokens: Number(maxTokensInput.value) || 0
    };
  }

  function validate(config) {
    if (!config.apiUrl) return '请填写 API 域名';
    if (!config.apiKey) return '请填写 API Key';
    if (config.maxTokens && (config.maxTokens < 256 || config.maxTokens > 131072)) {
      return '最大输出需要在 256 ~ 131072 之间';
    }
    try {
      resolveEndpoint(config.apiUrl, resolveFormat(config.apiFormat, config.apiUrl, config.model));
    } catch (error) {
      return error.message;
    }
    return '';
  }

  async function save() {
    const config = readForm();
    const message = validate(config);
    if (message) {
      showToast(message);
      return false;
    }
    await chrome.storage.local.set(config);
    return true;
  }

  // 保存设置
  document.getElementById('saveSettings').addEventListener('click', async () => {
    if (await save()) {
      showToast('已保存');
      setTimeout(() => window.close(), 400);
    }
  });

  // 开始分析
  document.getElementById('analyzeButton').addEventListener('click', async () => {
    if (!await save()) return;

    try {
      const response = await chrome.runtime.sendMessage({ action: 'analyze' });
      if (response && response.busy) {
        showToast('正在识别中，请稍候');
        return;
      }
      window.close();
    } catch (error) {
      console.error('Analysis error:', error);
      showToast('启动分析失败: ' + error.message);
    }
  });
});
