<p align="center">
  <img src="docs/images/hero.png" width="880" alt="CodePal — AI 编程的 Token 账本">
</p>

<p align="center">
  <strong>本机 AI 编程的 Token 与订阅统计。</strong><br>
  装上不用配，先看清今天用了多少 Token；填上订阅费，再算清每份 Coding Plan 值回几倍。
</p>

<p align="center">
  <a href="https://github.com/yunshu0909/CodePal/releases/latest"><img src="https://img.shields.io/badge/version-v3.0.2-blue?style=flat-square" alt="version"></a>
  <a href="https://github.com/yunshu0909/CodePal/releases"><img src="https://img.shields.io/badge/macOS-Apple%20Silicon-1d1d1f?style=flat-square&logo=apple" alt="macOS Apple Silicon"></a>
  <a href="https://github.com/yunshu0909/CodePal/releases"><img src="https://img.shields.io/badge/Windows-x64-0a66e8?style=flat-square&logo=windows" alt="Windows x64"></a>
  <img src="https://img.shields.io/badge/%E7%BA%AF%E6%9C%AC%E6%9C%BA%E8%AF%BB%E5%8F%96-%E4%B8%8D%E4%B8%8A%E4%BC%A0-30a14e?style=flat-square" alt="纯本机读取">
  <a href="#license"><img src="https://img.shields.io/badge/license-ISC-6e6e73?style=flat-square" alt="ISC License"></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> &nbsp;|&nbsp;
  <a href="#快速开始"><strong>下载使用</strong></a> ·
  <a href="#两个页面一眼看懂">功能预览</a> ·
  <a href="#支持的工具与订阅模板">支持清单</a> ·
  <a href="#数据口径与隐私">口径与隐私</a> ·
  <a href="#常见问题">常见问题</a>
</p>

---

同时用着 Claude Code、Codex、Antigravity、ZCode，又订了国内外好几份 Coding Plan，很容易卡在两个问题上：

- **每个工具各记各的账**：今天一共跑了多少 Token、主要耗在哪个工具和模型上，得自己一家家翻。
- **买了套餐却不知道值不值**：按 API 价折算到底回没回本、是第几天回本的，还是其实一直没用够。

**CodePal 只管这件事。** 它只读本机记录，把分散在各工具里的用量汇总到一起，按「工具 + 供应商」归到你买的订阅上，再按 API 价折算对比。**打开不配置就能先看到 Token 数**，所有数据留在你自己的电脑里。

> **先说清边界**：CodePal 只做 **Token 用量和订阅统计**，不管「还剩多少额度」「会不会被限流」，也不替你管理账号或切换模型。

---

## 两个页面，一眼看懂

从 3.0.0 起，CodePal 砍掉了其余模块，只留两个页面：**用量监测** 和 **订阅管理**。

### 1. 用量监测 · 今天用了多少，这个月花在哪

<p align="center">
  <img src="docs/images/usage.webp" width="840" alt="CodePal 用量监测：今天 Token 大数、按工具叠色每日柱状图、本月构成">
</p>

<sub>本页所有截图均使用虚构演示数据生成，不含任何个人记录、账号信息、真实路径或密钥。</sub>

- **打开一两秒看完今天**：顶部大数直接给今日 Token，副行并列「按 API 价折合约多少 · 昨天 · 近 7 天日均」，下面按工具分条。
- **回看整月起伏**：一个月 31 根按工具叠色的每日柱子，点任意一天就把顶部换成那天，随时「回到今天」。
- **看清大头在哪**：底部「本月构成」一键在**按工具**和**按模型**之间切换，Token 与折合参考价并排对齐。
- **读不出、缺价格都不糊弄**：某个工具的记录没权限或读取出错时，写明原因、**不算成 0**，可单独重试；遇到价格表里没有的模型，会直接提示「补价格」，填入官方价后立刻重算。

### 2. 订阅管理 · 每份订阅这一期值回几倍

<p align="center">
  <img src="docs/images/plan.webp" width="840" alt="CodePal 订阅管理：每份订阅的回本倍数、第几天回本、往期细柱以及没算进订阅的用量">
</p>

- **每份订阅一张卡**：直接显示这一期**值回几倍**（归到这份订阅的用量按 API 价折合 ÷ 订阅费）；已经回本的写**第几天就回本**，还没回本的橙字提醒**还差多少回本**。
- **往期一目了然**：卡片下方是往期每期倍数的细柱（未回本的标橙），点任意一期就能回看当时的起止日期与折合情况；还在算的期写「统计中」，读不出或分不清归属的写「—」。
- **国内外套餐都能算**：从模板添加 Claude、ChatGPT（Codex）、Google AI（agy）以及智谱、Kimi、MiniMax、阿里云百炼、火山方舟、百度千帆、DeepSeek 等 Coding Plan，或自定义套餐；人民币订阅会**按参考汇率换算成美元**后再算倍数。
- **没算进订阅的用量单独列清**：像还没建订阅的来源，或者分不清走订阅还是按量的记录，都会写在底部并说明原因，点「归到…」即可归到某份订阅，或标成按量付费（之后也能改回）。

### 更多细节

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/usage-model.webp" width="100%" alt="本月构成按模型查看">
      <br><sub><b>按模型看构成</b>：拆到具体模型，缺价模型单独列出不混入「其他」</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/plan-add.webp" width="100%" alt="添加国内外 Coding Plan 订阅模板">
      <br><sub><b>添加订阅模板</b>：自动提示本机检测到了哪些用量会被算进来</sub>
    </td>
  </tr>
</table>

<details>
<summary>展开看「归到…」归属菜单截图</summary>
<p align="center">
  <img src="docs/images/plan-assign.webp" width="760" alt="没算进订阅的用量：归到某份订阅或标成按量付费">
</p>
</details>

---

## 支持的工具与订阅模板

### 本机用量读取

| 工具 | 备注 |
| --- | --- |
| **Claude Code** | 尊重 `CLAUDE_CONFIG_DIR` 自定义目录；能按模型区分走 Anthropic 或第三方供应商 |
| **Codex** | 尊重 `CODEX_HOME` 自定义目录；可从本机登录文件读取档位与扣费日参考，并记录供应商 |
| **Antigravity（agy）** | 只读本机对话日志 |
| **ZCode** | 只读本机 SQLite 用量库 |
| **Kimi Code** | 兼容新旧两代本机记录目录 |
| **MiniMax Code** | 只读本机 SQLite 用量库 |
| **DeepSeek Harness（dsh）** | 支持多帧 zstd 日志解析并记录供应商；没记供应商的旧记录会放进「没算进订阅的用量」让你自己归 |
| **CodePal 后台调用** | 单独列出，默认不自动归到任何订阅，需要你手动指定归属 |

### 订阅模板

内置模板覆盖：**Claude Code**、**Codex**、**Google AI（agy）**、**智谱 GLM Coding Plan**、**Kimi Code 会员**、**MiniMax Coding Plan**、**阿里云百炼 Coding Plan**、**火山方舟 Coding Plan**、**百度千帆 Coding Plan**、**DeepSeek**，也支持**自定义套餐**。

> 填写订阅费时，弹层里会列出这份订阅算进来的具体「工具 · 供应商」来源，不会暗地里混算。

---

## 数据口径与隐私

算账工具最重要的不是花哨，是别算糊涂、也别碰不该碰的东西：

1. **「折合约 $X」不是真实账单，也不是「省了多少钱」**
   它只是把本机记录的 Token 数按对应 API 价折算出来的参考价值；缺价模型不计入折合，界面会明确标出。
2. **「值回几倍」的算法透明**
   `值回几倍 = 这期归到这份订阅的用量按 API 价折合 ÷ 这期订阅费`。按每份订阅、每一账期单独算，不跨订阅混算。
3. **分不清的不替你乱猜**
   用量按「工具 + 供应商」归属；遇到分不清走包月还是按量的记录（例如 CodePal 后台调用、没记供应商的旧 DeepSeek Harness 记录），会放进「没算进订阅的用量」等你自己决定。
4. **纯本机读取，不保存、不上传、不显示 Key 原文**
   所有日志和统计都在本机完成，不上传任何服务器，密钥原文不会被保存、上传，也不会出现在界面与日志里。自填的模型价格仅在内置价格表缺少该模型时生效，以后价格表补上后自动切回官方价。

---

## 快速开始

### 下载安装包（推荐）

前往 [GitHub Releases](https://github.com/yunshu0909/CodePal/releases/latest) 下载对应安装包，打开即可自动读取本机记录，无需额外配置：

- **macOS（Apple Silicon，M 系列）**：`.dmg` 安装包（主力支持）
- **Windows（x64）**：NSIS 安装包
- **Intel macOS**：暂未打包发布，如需请按下方步骤本地构建

应用内会检查新版本并提示更新。

### 本地开发与自行打包

环境要求：**Node.js 24+**（与 Electron 40 内置版本一致，DSH 日志解析依赖 Node 自带 zstd）、**npm 9+**。

```bash
git clone https://github.com/yunshu0909/CodePal.git
cd CodePal
npm install
npm run dev         # 启动 Vite 开发服务器与 Electron（支持热重载）
```

自行打包（产物在 `release/`）：

```bash
npm run dist:mac    # macOS (arm64) .dmg
npm run dist:win    # Windows (x64) NSIS 安装包
```

提交前请运行 `npm run lint && npm test`（CI 会跑同样的检查）。

---

## 常见问题

<details>
<summary><b>为什么装好以后，某些订阅只看到「还没填订阅费」？</b></summary>
<p>CodePal 只读本机用量记录，不知道你实际付了多少钱。点卡片上的「填订阅费」填上每月价格和扣费日后，就会自动按周期算出值回几倍和第几天回本。</p>
</details>

<details>
<summary><b>它能告诉我 Claude / Codex 还剩多少额度、会不会被限流吗？</b></summary>
<p>不能。CodePal 定位就是本机 Token 和订阅统计工具，只算已经用掉多少 Token、折合约多少 API 价、每份订阅值回几倍。</p>
</details>

<details>
<summary><b>国内模型或新出的模型没有显示折合价怎么办？</b></summary>
<p>价格表里还没有的模型会明确标成缺价，不会瞎算成 0。点击旁边的「补价格」，填入每 100 万 Token 的官方输入 / 输出 / 缓存价即可立刻重算。</p>
</details>

<details>
<summary><b>从 2.x 升级上来，Skills / 模型接入 / 对话回顾等页面去哪了？</b></summary>
<p>从 3.0.0 起，CodePal 收敛为只做 Token 与订阅统计的工具，只保留「用量监测」和「订阅管理」两个页面；原先已在终端里安装好的 <code>codepal</code> 和 <code>codepal-*</code> 命令照常可用。详细变更见 <a href="CHANGELOG.md">CHANGELOG.md</a>。</p>
</details>

---

## 技术栈与目录结构

- **核心技术**：Electron 40 · React 19 · Vite 7 · Vitest 4 · `node:sqlite`（只读 ZCode / MiniMax Code 用量库）· `smol-toml`（按 TOML 语义读 Codex 配置）

```text
CodePal/
├── electron/         # 主进程：IPC handlers、跨领域底座、本机用量与订阅服务
├── src/              # 渲染进程：用量监测 / 订阅管理页面、通用组件、设计 tokens
├── src/config/       # 内置模型价格表与注册信息
├── tests/            # 自动化测试（Vitest）
├── docs/images/      # README 头图与截图
└── CHANGELOG.md      # 完整版本更新记录
```

## 版本与贡献

当前版本：**v3.0.2**（2026-12-20）——完整历史见 [CHANGELOG.md](CHANGELOG.md) 与 [GitHub Releases](https://github.com/yunshu0909/CodePal/releases)。

CodePal 是作者自用驱动的项目，遵循「用 → 痛 → 解决 → 沉淀」。欢迎提交 Issue 反馈痛点；如需贡献代码，建议先开 Issue 沟通。

## License

ISC — by [云舒](https://github.com/yunshu0909)
