# 地理探索助手 🌍

一个专为图寻（类似GeoGuessr）游戏设计的智能浏览器扩展，通过AI视觉分析帮助识别地理位置。

## ✨ 功能特色

- 🔍 **智能位置分析**: 使用AI视觉模型分析截图中的地理特征
- 🎯 **精确定位**: 分析地貌、建筑、路标、文字等多维度信息
- 🔌 **多接口格式**: 同时兼容 OpenAI Chat Completions、OpenAI Responses、Anthropic Claude 三种接口
- 🎯 **自动选点**: 在 tuxun.fun 挑战页 / 1v1 匹配 / 积分赛按 AI 坐标自动选点并提交答案
- 💬 **结果气泡**: 识别中与结果用卡片式气泡展示，带旋转加载、计时、坐标与选点状态标签
- ⚡ **一键操作**: 弹窗点击、页面悬浮按钮两种触发方式
- 🔁 **换图自动识别**: 检测到进入新地图/新回合时自动开始分析（WS 与普通 API 两种信号都支持）
- 🎛️ **悬浮按钮**: 在支持的页面右下角悬浮一个识别按钮，点击即分析
- 🛠️ **自定义配置**: 支持自定义API域名、密钥、模型、接口格式和输出额度
- 🌐 **多域名支持**: 兼容tuxun.fun和Google Maps等网站
- 📱 **现代界面**: 简洁美观的用户界面

## 🎮 支持的游戏网站

- [图寻 (tuxun.fun)](https://tuxun.fun) - 主要支持
- Google Maps 相关页面
- 其他地理猜测类游戏

## 📦 安装方法

### 开发者模式安装

1. 下载或克隆此项目到本地
2. 打开Chrome浏览器，进入扩展管理页面 (`chrome://extensions/`)
3. 开启右上角的"开发者模式"
4. 点击"加载已解压的扩展程序"
5. 选择项目文件夹
6. 扩展安装完成！

> 从 1.1 版本开始扩展会申请 `<all_urls>` 主机权限，用于请求你自己配置的任意 API 域名。

## ⚙️ 配置设置

首次使用需要配置API设置：

1. 点击浏览器工具栏中的扩展图标
2. 填写以下信息：
   - **API 域名**: 你的AI服务地址（如：`https://api.openai.com`）
   - **API Key**: 你的API密钥
   - **接口格式**: 选择服务商使用的协议，默认"自动识别"
   - **模型**: AI模型名称（如：`gpt-4o-mini`）
   - **最大输出 Token**: 留空用默认 32768；上限 131072，长上下文/推理模型可以放心填大
3. 按需打开「页面悬浮按钮」「自动选点」「换图自动识别」开关
4. 点击"保存"

下拉框下方会实时显示最终请求的地址，例如
`实际请求: https://api.openai.com/v1/chat/completions（OpenAI Chat Completions）`，
方便确认配置是否正确。

## 🔌 支持的接口格式

| 接口格式 | 请求地址 | 鉴权方式 |
| --- | --- | --- |
| OpenAI Chat Completions | `{域名}/v1/chat/completions` | `Authorization: Bearer {API Key}` |
| OpenAI Responses | `{域名}/v1/responses` | `Authorization: Bearer {API Key}` |
| Anthropic Claude | `{域名}/v1/messages` | `x-api-key: {API Key}` + `anthropic-version` |

### 自动识别规则

选择"自动识别"时按以下顺序判断，任何一步命中即停止：

1. 地址里写明了端点，如 `.../v1/responses`、`.../v1/messages`
2. 域名包含 `anthropic` → Claude 格式
3. 域名属于常见 OpenAI 兼容服务（openai、openrouter、deepseek、硅基流动、智谱、Moonshot 等）→ Chat Completions
4. 模型名以 `claude` 开头 → Claude 格式
5. 其它情况 → Chat Completions

### 域名填写方式

下面几种写法都可以，扩展会自动拼出正确的端点：

| 填写内容 | 实际请求（Chat Completions） |
| --- | --- |
| `https://api.openai.com` | `https://api.openai.com/v1/chat/completions` |
| `https://api.openai.com/v1` | `https://api.openai.com/v1/chat/completions` |
| `https://api.openai.com/v1/responses` | `https://api.openai.com/v1/chat/completions` |
| `https://xxx.com/api/openai` | `https://xxx.com/api/openai/v1/chat/completions` |
| `https://xxx.com/v1beta/openai` | `https://xxx.com/v1beta/openai/chat/completions` |
| `https://xxx.com/api/paas/v4` | `https://xxx.com/api/paas/v4/chat/completions` |

规则是：路径里没有版本段（`/v1`、`/v1beta`、`/v4` 等）时自动补 `/v1`，
已经有版本段就不再重复添加。

### 常见服务配置示例

| 服务 | 域名 | 接口格式 | 模型 |
| --- | --- | --- | --- |
| OpenAI（Chat） | `https://api.openai.com` | OpenAI Chat Completions | `gpt-4o-mini` |
| OpenAI（Responses） | `https://api.openai.com` | OpenAI Responses | `gpt-4.1-mini` |
| Anthropic | `https://api.anthropic.com` | Anthropic Claude | `claude-sonnet-4-5` |
| DeepSeek | `https://api.deepseek.com` | OpenAI Chat Completions | `deepseek-chat` |
| OpenRouter | `https://openrouter.ai/api/v1` | OpenAI Chat Completions | `anthropic/claude-sonnet-4.5` |
| 第三方中转 | 中转给出的地址 | 按中转文档选择 | 按中转文档填写 |

> Claude 官方接口需要 `anthropic-dangerous-direct-browser-access` 头才允许浏览器直接调用，
> 扩展已自动添加，无需手动处理。

## 🚀 使用方法

有三种触发方式：

- **弹窗按钮**：点扩展图标 → 「开始分析位置」
- **页面悬浮按钮**：开启后出现在页面右下角，点击即分析；识别中会变成转圈

1. 打开支持的游戏网站（如 tuxun.fun）
2. 进入游戏界面
3. 点击扩展图标，然后点击"开始分析位置"
4. 等待AI分析完成
5. 查看分析结果，格式为：`大洲 > 国家(位于大洲的方位) > 市(位于国家的方位)`
6. 在 tuxun.fun 的挑战页（`/challenge/...`）会额外按坐标自动选点并提交，提示里会显示`已自动选点：纬度, 经度`

### 示例输出

```
非洲 > 马达加斯加(非洲的东南部) > 贝富塔卡(马达加斯加的南部)
坐标：-23.3500, 43.6667
```

## 🎯 自动选点（tuxun.fun）

勾选弹窗里的"分析后自动在图寻挑战页选点"后，扩展会在 AI 返回结果时做三件事：

1. 从回答里解析`坐标：纬度,经度`这一行
2. 按页面类型走不同的提交通道

**挑战页（`/challenge/...`）**：在页面上下文请求
`GET /api/v0/tuxun/challenge/getGameInfo?challengeId=...` 拿到当前对局的 `gameId`
（与网页自己恢复对局用的是同一个接口），再依次调用
`/api/v0/tuxun/{type}/pin` 和 `/api/v0/tuxun/{type}/guess`。请求在页面里发起，自动携带登录 Cookie。

**1v1 / 组队匹配（`/solo/:gameId`）**：路径段本身就是 `gameId`，先请求
`GET /api/v0/tuxun/solo/get?gameId=...` 确认对局状态，再调用
`GET /api/v0/tuxun/game/pin` 和 `GET /api/v0/tuxun/game/guess` 提交（与网页里点地图、点确认用的是同一套接口）。

**积分赛（`/point`）**：这个页面不用 HTTP，而是通过页面自己的 WebSocket 提交。
`page-hook.js` 由后台用 `chrome.scripting.registerContentScripts` 以 `world: "MAIN"`、`document_start` 注册
（不写在 manifest 的 content_scripts 里，静态清单对 `world` 支持不可靠，会让脚本跑进隔离世界）。
扩展在页面主世界（MAIN world）记录了站点创建的 WebSocket 实例，拿到后发送与网页完全一致的两帧：

```json
{ "scope": "tuxun", "data": { "type": "pin", "lat": 35.68, "lng": 139.76 } }
{ "scope": "tuxun", "data": { "type": "confirm", "lat": 35.68, "lng": 139.76 } }
```

**注意事项**

- 只对 `https://tuxun.fun/challenge/...` 生效；其它页面只显示分析结果，不会提交
- 需要已经进入对局（点了"开始"），否则拿不到 `gameId`
- 提交后服务器才会记分，页面上的地图标记可能要等对局状态同步才刷新
- 自动选点成功后，结果气泡会在 3 秒后自动关闭（失败时保持显示，方便看原因）
- 自动提交会锁定本轮答案，不想自动提交就把勾选去掉

## 🔁 换图自动识别

开启「换图自动识别」后，扩展会监听页面里的换图信号，检测到进入新地图时自动跑一次完整流程（截图 → AI 分析 → 自动选点）。

判断依据与网页自身一致，都是 **panoId / round 变化**：

| 模式 | 信号来源 |
| --- | --- |
| 积分赛 `/point` | WebSocket 消息 `{ type: "tick", panoId, ... }` 中 panoId 变化 |
| 挑战 `/challenge` / 1v1 `/solo` | WebSocket 的 `data.game.rounds[最后一项]` 里 `panoId` + `round` 变化 |
| 首次进入 | 普通 API 响应 `challenge/getGameInfo`、`solo/get` 的 `data.rounds` |

实现上分两条路：

1. `page-hook.js` 在主世界挂了 WebSocket 消息监听、XHR 和 fetch 响应监听，提取到新 panoId 时用 `window.postMessage` 广播
2. `content.js` 另用 `PerformanceObserver` 观察 `/mapProxy/getPanoInfo`、`getTuxunPanoInfo`、`getQQPanoInfo` 这类街景信息请求（站点只在加载本回合街景时请求，移动视角不会触发），作为主世界钩子失效时的兜底

两条路都按 panoId 去重，收到信号后延迟 2.5 秒（等街景渲染）再触发分析。页面 Console 里能看到 `[tuxun-ai] 检测到换图: <panoId>` 和 `[tuxun-ai] 开始自动识别`。

注意：

- 只在页面可见时触发，避免后台标签页截图失败
- 同一个 panoId / round 只触发一次；如果上一次识别还没结束，会等 3 秒重试（最多 2 次）
- 移动模式里在街景中走动不会改变 panoId，因此不会重复触发

## 🔧 技术架构

### 文件结构

```
tuxun/
├── manifest.json          # 扩展配置文件
├── popup.html             # 弹窗界面
├── popup.js               # 弹窗逻辑
├── background.js          # 后台服务脚本（截图 / 请求 / 结果展示）
├── content.js             # 页面悬浮按钮 + 换图自动识别触发
├── page-hook.js           # 主世界脚本：记录站点的 WebSocket 连接（积分赛用，由后台动态注册）
├── providers.js           # 多接口格式适配层（拼地址 / 拼请求体 / 解析响应）
├── tuxun.js               # 图寻自动选点（坐标解析 + 调用选点/提交接口）
├── styles/
│   ├── popup.css          # 设置面板样式（shadcn/ui 风格：CSS 变量 + 中性色板）
│   ├── float-button.css   # 页面悬浮按钮样式
│   └── toast.css          # 结果提示样式
└── README.md              # 项目说明
```

### 核心功能

- **截图捕获**: 自动获取当前页面截图
- **接口适配**: `providers.js` 统一处理三种协议的地址、请求头、请求体与响应解析
- **AI分析**: 调用视觉AI模型分析地理特征
- **结果展示**: 以toast形式显示分析结果
- **设置管理**: 本地存储API配置信息

## 🛡️ 权限说明

扩展需要以下权限：

- `activeTab`: 访问当前活动标签页
- `storage`: 存储用户设置
- `scripting`: 注入脚本和样式
- `tabs`: 管理标签页
- `desktopCapture`: 捕获屏幕截图
- `host_permissions: <all_urls>`: 允许向用户自定义的任意 API 域名发起请求（否则会被浏览器跨域限制拦截）

## 🔒 隐私保护

- 所有设置信息仅存储在本地浏览器中
- 截图数据仅用于AI分析，不会被永久存储
- 支持自定义API服务，数据处理完全由用户控制

## 🐛 故障排除

### 常见问题

1. **分析失败**
   - 检查API域名和密钥是否正确
   - 确认网络连接正常
   - 检查弹窗里显示的"实际请求"地址是否与服务商文档一致
   - 接口格式选错时通常返回 404 或 `unknown endpoint`

2. **401 / 403 鉴权失败**
   - OpenAI 系用 `Authorization: Bearer`，Claude 系用 `x-api-key`
   - 确认接口格式与你的服务商匹配（第三方中转多数是 Chat Completions）

3. **模型报 `max_tokens` 不支持**
   - 扩展会自动改用 `max_completion_tokens` 重试一次
   - 若仍然失败，换用 Responses 格式或较新的兼容模型

4. **提示"模型把 N 个输出额度全用在了思考上"**
   - 说明用的是推理/思考模型（deepseek-reasoner、Qwen3 思考、GLM-Z1、o 系列等），
     它把 `max_tokens` 全部花在思维链上，还没输出答案就被截断
   - 在弹窗里把"最大输出"调到 65536 或更高再试（默认已经是 32768）
   - 仍然不够就换非推理模型（如 `gpt-4o-mini`、`claude-sonnet-4-5`）
   - 错误提示里会带上当前使用的额度，方便确认配置有没有生效

5. **没有自动选点**
   - 确认勾选了"自动选点"
   - 确认地址是 `tuxun.fun/challenge/...`、`tuxun.fun/solo/...` 或 `tuxun.fun/point`，且已经进入对局
   - 挑战页提示`获取对局失败`通常是没有进入对局或登录失效
   - 积分赛提示`实时连接未就绪/已断开`：内容脚本没注入，刷新一次页面即可
   - 提示`选点失败：xxx`会带上服务端返回的原因

6. **无法截图**
   - 确认在支持的网站上使用
   - 检查浏览器权限设置

7. **结果不准确**
   - 尝试更换AI模型
   - 确保截图内容清晰可见

## 🤝 贡献指南

欢迎提交Issue和Pull Request！

1. Fork 项目
2. 创建功能分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 开启 Pull Request

## 📄 许可证

本项目采用 MIT 许可证 - 查看 [LICENSE](LICENSE) 文件了解详情

## 🙏 致谢

- 感谢图寻游戏提供的平台
- 感谢AI视觉技术的支持
- 感谢所有贡献者和用户的反馈

---

**注意**: 本扩展仅供学习和娱乐使用，请遵守相关游戏规则和服务条款。
