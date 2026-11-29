/**
 * 多格式 AI 接口适配层
 *
 * 支持的格式：
 *  - openai-chat      OpenAI Chat Completions  (/v1/chat/completions)
 *  - openai-responses OpenAI Responses API     (/v1/responses)
 *  - anthropic        Anthropic Claude Messages (/v1/messages)
 *  - auto             根据域名 / 路径 / 模型自动选择
 *
 * 这里只负责「拼地址、拼请求体、解析响应」，
 * 不依赖 chrome.* API，方便单独测试。
 */

export const FORMATS = {
  AUTO: 'auto',
  OPENAI_CHAT: 'openai-chat',
  OPENAI_RESPONSES: 'openai-responses',
  ANTHROPIC: 'anthropic',
};

export const FORMAT_OPTIONS = [
  { value: FORMATS.AUTO, label: '自动识别（推荐）' },
  { value: FORMATS.OPENAI_CHAT, label: 'OpenAI Chat Completions' },
  { value: FORMATS.OPENAI_RESPONSES, label: 'OpenAI Responses' },
  { value: FORMATS.ANTHROPIC, label: 'Anthropic Claude' },
];

const ENDPOINT_PATHS = {
  [FORMATS.OPENAI_CHAT]: 'chat/completions',
  [FORMATS.OPENAI_RESPONSES]: 'responses',
  [FORMATS.ANTHROPIC]: 'messages',
};

const FORMAT_LABELS = {
  [FORMATS.OPENAI_CHAT]: 'OpenAI Chat Completions',
  [FORMATS.OPENAI_RESPONSES]: 'OpenAI Responses',
  [FORMATS.ANTHROPIC]: 'Anthropic Claude Messages',
};

const ANTHROPIC_VERSION = '2023-06-01';

// 这些域名基本都是 OpenAI 兼容协议，自动识别时优先按 chat/completions 处理
// （避免把 openrouter 上的 claude-* 模型误判成原生 Anthropic 接口）
const CHAT_HOST_HINTS = [
  'openrouter', 'openai', 'azure', 'deepseek', 'siliconflow', 'bigmodel',
  'moonshot', 'groq', 'dashscope', 'volces', 'minimax', 'googleapis',
  'zhipu', 'baichuan', 'together', 'fireworks', 'perplexity', 'x.ai',
];

export function formatLabel(format) {
  return FORMAT_LABELS[format] || FORMAT_LABELS[FORMATS.OPENAI_CHAT];
}

/**
 * 把设置里的格式值解析成实际使用的格式。
 * setting 为具体格式时直接使用，为 auto / 空值时根据地址和模型推断。
 */
export function resolveFormat(setting, baseUrl = '', model = '') {
  const raw = String(setting || '').trim().toLowerCase();
  if (ENDPOINT_PATHS[raw]) {
    return raw;
  }

  const urlText = String(baseUrl || '').trim();
  const modelText = String(model || '').trim();

  let host = '';
  let path = '';
  if (urlText) {
    try {
      const parsed = new URL(urlText);
      host = parsed.hostname.toLowerCase();
      path = parsed.pathname.toLowerCase();
    } catch (error) {
      // 地址暂时不合法时退化成字符串匹配，交给 resolveEndpoint 报错
      path = urlText.toLowerCase();
    }
  }

  // 1. 地址里已经写明了端点，最可靠
  if (/\/chat\/completions\/?$/.test(path)) return FORMATS.OPENAI_CHAT;
  if (/\/responses\/?$/.test(path)) return FORMATS.OPENAI_RESPONSES;
  if (/\/messages\/?$/.test(path)) return FORMATS.ANTHROPIC;

  // 2. 按域名判断
  if (host.includes('anthropic')) return FORMATS.ANTHROPIC;
  if (host && CHAT_HOST_HINTS.some((hint) => host.includes(hint))) {
    return FORMATS.OPENAI_CHAT;
  }

  // 3. 再按模型名兜底
  if (/^claude/i.test(modelText)) return FORMATS.ANTHROPIC;

  return FORMATS.OPENAI_CHAT;
}

/**
 * 根据域名 + 格式拼出最终的请求地址。
 * 兼容用户填写「纯域名」「带 /v1」「直接粘贴完整端点」等写法：
 *   https://api.openai.com                      -> https://api.openai.com/v1/chat/completions
 *   https://api.openai.com/v1                   -> https://api.openai.com/v1/chat/completions
 *   https://api.openai.com/v1/responses         -> https://api.openai.com/v1/chat/completions
 *   https://host/api/openai                     -> https://host/api/openai/v1/chat/completions
 *   https://host/v1beta/openai                  -> https://host/v1beta/openai/chat/completions
 *   https://host/api/paas/v4                    -> https://host/api/paas/v4/chat/completions
 *   https://api.anthropic.com                   -> https://api.anthropic.com/v1/messages
 */
export function resolveEndpoint(baseUrl, format) {
  const raw = String(baseUrl || '').trim();
  if (!raw) {
    throw new Error('请先填写 API 域名');
  }

  let url;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new Error(`API 域名格式不正确: ${raw}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API 域名只支持 http / https 协议');
  }

  let path = url.pathname.replace(/\/+$/, '');
  // 用户可能直接粘贴了完整端点，按当前格式重新拼接
  path = path.replace(/\/(chat\/completions|responses|messages)$/i, '');

  // 路径里没有版本段时按习惯补 /v1（与旧版本行为一致）；
  // 已经带了版本段（/v1、/v1beta、/v4 …）就不重复添加。
  if (!/\/v\d+/i.test(path)) {
    path = path ? path + '/v1' : '/v1';
  }

  const endpointPath = ENDPOINT_PATHS[format] || ENDPOINT_PATHS[FORMATS.OPENAI_CHAT];
  return `${url.origin}${path}/${endpointPath}${url.search}`;
}

function buildHeaders(format, apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (format === FORMATS.ANTHROPIC) {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = ANTHROPIC_VERSION;
    // 允许浏览器（扩展）直接请求，否则 Anthropic 会拒绝跨域调用
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    return headers;
  }
  headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

// 新版 OpenAI 模型在 chat/completions 里不再接受 max_tokens
function chatTokenParam(model) {
  const name = String(model || '').toLowerCase();
  if (/^(o\d|gpt-5|gpt-6|gpt-4\.5)/.test(name)) {
    return 'max_completion_tokens';
  }
  return 'max_tokens';
}

function anthropicImageSource(screenshot) {
  const value = String(screenshot || '');
  if (!value) {
    throw new Error('截图数据为空');
  }

  const matched = /^data:([^;]+);base64,([\s\S]+)$/i.exec(value);
  if (matched) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: matched[1].toLowerCase(),
        data: matched[2],
      },
    };
  }

  if (/^https?:\/\//i.test(value)) {
    return { type: 'image', source: { type: 'url', url: value } };
  }

  throw new Error('Claude 接口需要 base64 图片数据，请检查截图来源');
}

function buildChatBody({ model, prompt, screenshot, maxTokens, tokenParam }) {
  const body = {
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: screenshot } },
        ],
      },
    ],
  };
  body[tokenParam || chatTokenParam(model)] = maxTokens;
  return body;
}

function buildResponsesBody({ model, prompt, screenshot, maxTokens }) {
  return {
    model,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          { type: 'input_image', image_url: screenshot },
        ],
      },
    ],
    max_output_tokens: maxTokens,
  };
}

function buildAnthropicBody({ model, prompt, screenshot, maxTokens }) {
  return {
    model,
    max_tokens: maxTokens,
    messages: [
      {
        role: 'user',
        content: [
          anthropicImageSource(screenshot),
          { type: 'text', text: prompt },
        ],
      },
    ],
  };
}

/**
 * 组装一次请求。返回 { format, url, headers, body }
 */
export function buildRequest({
  format,
  apiKey,
  baseUrl,
  model,
  prompt,
  screenshot,
  maxTokens = 300,
  tokenParam,
}) {
  const resolved = resolveFormat(format, baseUrl, model);
  const url = resolveEndpoint(baseUrl, resolved);
  const headers = buildHeaders(resolved, apiKey);

  let body;
  if (resolved === FORMATS.ANTHROPIC) {
    body = buildAnthropicBody({ model, prompt, screenshot, maxTokens });
  } else if (resolved === FORMATS.OPENAI_RESPONSES) {
    body = buildResponsesBody({ model, prompt, screenshot, maxTokens });
  } else {
    body = buildChatBody({ model, prompt, screenshot, maxTokens, tokenParam });
  }

  return { format: resolved, url, headers, body };
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(textOf).filter(Boolean).join('\n');
  }
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (Array.isArray(value.content)) return textOf(value.content);
    if (typeof value.refusal === 'string') return value.refusal;
  }
  return '';
}

function chatText(data) {
  const choices = data && data.choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';

  const choice = choices[0] || {};
  const message = choice.message || choice.delta || {};
  const content = textOf(message.content) || textOf(choice.text);
  if (content.trim()) return content;
  return typeof message.refusal === 'string' ? message.refusal : '';
}

function responsesText(data) {
  if (!data || typeof data !== 'object') return '';

  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }

  const nested = data.response && typeof data.response === 'object' ? data.response : null;
  if (nested && typeof nested.output_text === 'string' && nested.output_text.trim()) {
    return nested.output_text;
  }

  const output = Array.isArray(data.output)
    ? data.output
    : (nested && Array.isArray(nested.output) ? nested.output : []);

  const pieces = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    // 少数兼容实现会把文本直接放在 output 项上
    if (typeof item.text === 'string' && ['output_text', 'text'].includes(item.type)) {
      pieces.push(item.text);
      continue;
    }
    if (!Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string' && ['output_text', 'text', undefined].includes(part.type)) {
        pieces.push(part.text);
      } else if (typeof part.refusal === 'string' && part.refusal) {
        pieces.push(part.refusal);
      }
    }
  }
  return pieces.join('\n');
}

function anthropicText(data) {
  const content = data && data.content;
  // 少数中转直接返回 {"content": "..."}
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  const pieces = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (typeof part.text === 'string' && (part.type === 'text' || part.type === undefined)) {
      pieces.push(part.text);
    }
  }
  return pieces.join('\n');
}

// Google Gemini 原生 generateContent 结构
function geminiText(data) {
  const candidates = data && data.candidates;
  if (!Array.isArray(candidates)) return '';

  const pieces = [];
  for (const candidate of candidates) {
    const parts = candidate && candidate.content && candidate.content.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (part && typeof part.text === 'string' && part.text.trim()) {
        pieces.push(part.text);
      }
    }
  }
  return pieces.join('\n');
}

// 最后兜底：常见的单字段文本返回
function plainText(data) {
  if (typeof data === 'string') return data;
  if (!data || typeof data !== 'object') return '';

  for (const key of ['output_text', 'text', 'content', 'answer', 'message']) {
    const value = data[key];
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
  }
  return '';
}

/**
 * 拆掉常见的响应包装，例如 { code: 0, data: {...} }、{ result: {...} }，
 * 以及被二次 JSON 编码的字符串。
 */
function unwrapPayload(data) {
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return unwrapPayload(JSON.parse(trimmed));
      } catch (error) {
        return data;
      }
    }
    return data;
  }

  if (!data || typeof data !== 'object') return data;

  const outerHasPayload = data.choices || data.output || data.content || data.candidates;
  if (outerHasPayload) return data;

  for (const key of ['data', 'result', 'response']) {
    const inner = data[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return unwrapPayload(inner);
    }
  }
  return data;
}

/**
 * 解析响应文本。优先按所选格式解析，再尝试其它格式兜底，
 * 以兼容各种「部分兼容」的第三方中转。
 */
export function parseResponse(format, data) {
  const payload = unwrapPayload(data);

  const parsers = format === FORMATS.ANTHROPIC
    ? [anthropicText, responsesText, chatText, geminiText, plainText]
    : (format === FORMATS.OPENAI_RESPONSES
      ? [responsesText, chatText, anthropicText, geminiText, plainText]
      : [chatText, responsesText, anthropicText, geminiText, plainText]);

  for (const parser of parsers) {
    const text = parser(payload);
    if (text && text.trim()) {
      return text.trim();
    }
  }
  return '';
}

/**
 * 从各种错误响应里提取可读信息。
 */
export function extractErrorMessage(data) {
  if (!data || typeof data !== 'object') return '';

  const candidates = [
    data.error && data.error.message,
    typeof data.error === 'string' ? data.error : '',
    data.message,
    data.msg,
    data.detail,
    data.base_resp && data.base_resp.status_msg,
    data.error && data.error.error && data.error.error.message,
  ];

  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) {
      return item.trim();
    }
  }

  if (Array.isArray(data.error && data.error.details)) {
    const detail = data.error.details
      .map((part) => (part && typeof part.message === 'string' ? part.message : ''))
      .filter(Boolean)
      .join('; ');
    if (detail) return detail;
  }

  return '';
}

/**
 * chat/completions 下 max_tokens 与 max_completion_tokens 的兼容：
 * 新版模型报错时返回应该改用的参数名，否则返回 null。
 */
export function alternateChatTokenParam(status, responseText) {
  if (status !== 400 && status !== 422) return null;

  const message = String(responseText || '');
  if (!/max_(completion_)?tokens/i.test(message)) return null;

  if (/use\s+['`"]?max_completion_tokens/i.test(message)) return 'max_completion_tokens';
  if (/use\s+['`"]?max_tokens(?!_)/i.test(message)) return 'max_tokens';
  if (/['"]max_completion_tokens['"]\s+(is\s+)?(not\s+supported|unsupported|unrecognized|unknown)/i.test(message)) {
    return 'max_tokens';
  }
  if (/['"]max_tokens['"]\s+(is\s+)?(not\s+supported|unsupported|unrecognized|unknown)/i.test(message)) {
    return 'max_completion_tokens';
  }
  return null;
}
