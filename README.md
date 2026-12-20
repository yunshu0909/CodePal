# CodePal — AI 编程的 Token 账本

> 一个地方看清所有 AI 编程工具用了多少 Token、折合多少钱、订阅值不值。国外的 Claude Code、Codex、agy，国内的 ZCode、Kimi Code、MiniMax Code、dsh，以及智谱、Kimi、MiniMax、百炼、火山方舟、千帆等 Coding Plan 都能统计。

[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-black?logo=apple)](https://github.com/yunshu0909/CodePal/releases) [![Windows](https://img.shields.io/badge/Windows-x64-blue?logo=windows)](https://github.com/yunshu0909/CodePal/releases) [![version](https://img.shields.io/badge/version-v3.0.1-blue)](https://github.com/yunshu0909/CodePal/releases/latest) [![license](https://img.shields.io/badge/license-ISC-green)](#license)

<p align="center">
  <img src="docs/images/usage.webp" width="860" alt="CodePal 用量监测：按月历看每天用了多少 Token">
</p>

<p align="center"><sub>本页截图全部来自作者日常使用的真实界面和真实数据（出口 IP、用户目录已打码）</sub></p>

---

## 为什么需要 CodePal？

同时用好几个 AI 编程工具、订了好几家 Coding Plan 以后，最难回答的是：

- 这个月 **Token 一共用了多少**，各工具、各模型各占多少
- 按 API 价折算值多少钱，**每份订阅值不值**
- 同一个模型（比如 GLM）走套餐 key 和走按量 key 各用了多少

每个工具只记自己的账。CodePal 把它们的本机记录读到一起，按渠道（哪个工具 + 哪家供应商）归到你的套餐上。

所有数据都在本机读取，不上传任何服务器。

---

## 功能一览

3.0.0 起 CodePal 只做 Token 统计，两个页面：

### 用量监测 · 今天用了多少、这个月花在哪

- 「今天」卡：今天的 Token 数、折合约多少美元、和昨天 / 近 7 天日均对比，按工具分条；点「每天」里任一天的柱子换成那天
- 「每天」卡：一个月 31 根按工具叠色的柱子，底部是本月合计和折合费用
- 「本月构成」：按工具或按模型看 Token 和折合费用；缺价模型单独列出，可直接「补价格」
- 读这些工具的本机记录：Claude Code、Codex、agy（Antigravity）、ZCode、Kimi Code、MiniMax Code、dsh，以及 CodePal 后台调用
- 尊重 `CLAUDE_CONFIG_DIR`、`CODEX_HOME` 等自定义目录；某个工具读不出时写明原因、不把它算成 0，可单独重试

### 订阅管理 · 每份订阅值不值

<p align="center"><img src="docs/images/plan.webp" width="760" alt="订阅管理：每个套餐一张卡，显示值回多少倍"></p>

- 每份订阅一张卡：这一期**值回几倍**、第几天就回本（没回本写还差多少）、折合约多少 / 订阅费，下面是往期每期倍数的细柱，点开看那一期
- 「添加订阅」从模板选：Claude、ChatGPT（Codex）、Google AI（agy）、智谱 GLM Coding Plan、Kimi、MiniMax、阿里云百炼、火山方舟、百度千帆、DeepSeek，或自定义；人民币订阅按汇率换算比较；会提示本机检测到的哪些用量会算进来
- 「改价格」里填订阅费、扣费日，并列出这份订阅算进来的用量（工具 · 供应商）
- 底部「没算进订阅的用量」写清为什么没算进去，一键「归到…」某份订阅或标成按量付费
- 按用量发生当天的模型价格计算，可自填缺价模型

---

## 快速开始

### 🚀 下载使用（推荐）

从 [Releases](https://github.com/yunshu0909/CodePal/releases/latest) 下载最新安装包：

- **macOS Apple Silicon (M 系列)** — `.dmg`，主力支持
- **Windows (x64)** — NSIS 安装包，用量监测和订阅管理与 macOS 一致
- Intel macOS — 暂未打包，如需请自行本地构建

应用内会检查新版本并提示更新。

### 🧑‍💻 本地开发

```bash
git clone https://github.com/yunshu0909/CodePal.git
cd CodePal
npm install
npm run dev
```

`npm run dev` 会同时启动 Vite 开发服务器和 Electron 主进程，支持热重载。

### 📦 自行打包

```bash
npm run dist:mac    # macOS (arm64) .dmg
npm run dist:win    # Windows (x64) NSIS 安装包
```

产物在 `release/` 目录。

---

## 环境要求

- **macOS**（Apple Silicon 优先，Intel 能跑但未打包发布）或 **Windows x64**
- **Node.js 24+**（与 Electron 40 内置的 Node 一致；DSH 用量解析依赖 Node 自带的 zstd）
- **npm 9+**

---

## 技术栈

| 技术 | 版本 | 用途 |
|---|---|---|
| Electron | ^40.2.1 | 桌面容器 |
| React | ^19.2.4 | 渲染层 |
| Vite | ^7.3.1 | 前端构建 |
| Vitest | ^4.0.18 | 单元测试 |
| smol-toml | 1.9.0 | 按 TOML 语义读 Codex 配置 |
| node:sqlite | Electron 内置 | 只读 ZCode、MiniMax Code 的用量库 |

---

## 项目结构

```
CodePal/
├── electron/                  # 主进程（Node.js 环境）
│   ├── main.js                # 入口：窗口 + 注册
│   ├── preload.js             # contextBridge 暴露 electronAPI
│   ├── handlers/ · ipc/       # 按领域拆分的 IPC handlers
│   ├── modules/               # 按领域竖切的新模块（ipc + service，如模型接入）
│   ├── platform/              # 跨领域底座
│   └── services/              # 可复用业务服务（可测试）
├── src/                       # 渲染进程（React）
│   ├── App.jsx                # 根组件 + 模块路由
│   ├── pages/ · features/     # 各功能页面
│   ├── components/            # 通用组件库
│   ├── hooks/                 # 自定义 hook
│   ├── store/                 # 数据层
│   └── styles/                # 设计 tokens 与 macOS 原生风格共用样式
├── tests/                     # 自动化测试（Vitest）
├── docs/images/               # README 截图
└── package.json               # build 配置、scripts、依赖
```

提交前跑 `npm run lint && npm test`，CI 也会跑同样的检查。

---

## 版本历史 & Release

完整版本信息见 [GitHub Releases](https://github.com/yunshu0909/CodePal/releases)。

**最新版本：v3.0.1**

- 📊 用量监测改版：今天卡（Token、折合、昨天 / 近 7 天）、每天叠色柱、本月构成，去掉每日目标和打卡圆环
- 🧾 订阅管理改版：每份订阅显示值回几倍、第几天回本、往期倍数；「没算进订阅的用量」写清原因，可归到订阅或标成按量付费
- 🩺 某个工具读不出时写明原因，不再算成 0；自填价只在价格表没有这个模型时生效

**v3.0.0**

- 🧮 只留「用量监测」「订阅管理」两个页面，专做 Token 和费用统计；其他模块下线
- 🔌 新接 agy、ZCode、Kimi Code、MiniMax Code 的本机用量；dsh、Codex 记下供应商
- 🧾 订阅管理支持添加国内外 Coding Plan、按渠道归卡、人民币计价、「未归套餐 / 待确认」卡
- 📅 用量监测可按工具看、显示当天和本月折合 API 费用
- 🪟 Windows 改用系统标题栏

**v2.1.26**

- 🧩 新增「开发流程 › 插件管理」：一页看 dev-workflow 插件的版本，以及它在 Claude Code、Codex 里各自开没开；每个工具一个开关，点了就保存，新开的会话生效
- 🧹 模型汇总的审核规则页签去掉 dev 插件状态行（挪到插件管理页看）

**v2.1.24**

- 🔧 修复：模型汇总里设过的审核思考强度，模型后来不再支持时，改为退回这个模型实际支持的档（支持 high 用 high，否则用它自己的默认档），不再写一个它跑不了的档
- 🔧 修复：审核配置「重试」仍写不进去时，提示按当下实际情况说明 dev 在用什么；设置其实已退回时不再误报「没能退回」；读已有审核配置时多核对几个字段，坏了就按设置重写
- 🎨 模型接入详情「终端手动用」小字间距对齐设计规范

**v2.1.23**

- ⌨️ 在终端里用：任意终端输入 `codepal`，↑↓ 选测过能用的模型，回车就在当前文件夹打开 Claude Code，不用再回 CodePal 展开复制命令；`codepal --resume` 等参数原样交给 Claude Code
- 🧭 模型接入页顶上一行「在终端里用」：装好没有、终端找不找得到、命令是否连着别的 CodePal 一眼看清；需要时「安装命令 / 加入 PATH / 更新命令」一键补上，加入 PATH 前先告诉你改哪个文件、加哪一行
- 📊 Skills 管理：近 30 天用了几次直接显示，恢复「在用 / 没用」分组

**v2.1.16**

- 🧠 思考强度分两处管：模型接入页管你在终端里用的强度，新的模型汇总页管审核用的强度，两边各存各的
- 📋 新增模型汇总：一页看本机能用的模型（Claude Code、Codex 订阅和接入的各家），逐个决定是否用于审核、审核用多大强度
- 🔌 模型接入新增 MiniMax API 与 MiniMax M Plan 两个渠道
- 🔧 修复：终端命令还交给旧版 CodePal 执行时（会报「不认识的供应商」），接入页顶部会提示，点「安装命令」即改用当前版本
- 🛠 Skills 管理只留一套引擎：后台不再自动导入或推送，读取不再改配置；项目里和外部的 Skill 进「要处理」，逐份收进资产库或忽略，可撤回；左栏改为页签
- ⚡ 文档查阅、对话回顾、订阅管理减少重复读取，切换更快

**v2.1.7**

- 🗂 新建项目换成 macOS 原生风格：一张表单填项目名称、放在哪、代码文件夹、Git 方式，下面实时看会生成什么，不再一项项勾选
- 🧱 生成的项目照 CodePal 自己的工作区：协议 v4、记忆、一条一个文件的需求池、specs、docs 与两个检查小工具，代码单独一个仓；建好的仓各做一次初始提交（分支 `main`）
- 🔧 修复：创建时找不到 Git 会直接说「没找到 Git」，不再显示英文报错

**v2.1.4**

- 🔧 修复：会话状态和对话回顾不再把系统注入的消息当成你的任务显示
- 🛠 Skills 管理切回来时先显示上次的结果，后台刷新完再更新，不再整页空白等待

**v2.1.3**

- 🛠 Skills 管理换成 macOS 原生风格双栏：装载总览看两个工具各装了多少、占多少上下文；左栏按近 30 天用没用分组；详情里每个工具一个开关
- 🔧 修复：Codex 的 Skill 开关以前写进配置但 Codex 不认，现在改走 Codex 官方接口，写完核对，要么生效要么失败；以前关了没生效的会自动补关（先备份配置）
- 🧹 插件页下线：插件的安装和开关交还各工具自己的命令行
- 📄 文档查阅：子目录在根目录下正确缩进

**v2.1.2**

- 📄 文档查阅换成 macOS 原生风格：左栏像访达边栏的目录树，正文排版更好读（标题分层、表格数字不再断行、开头元数据和注释不再显示）
- 🔌 模型接入新增 MiMo、智谱、Kimi 的 API 与 Coding Plan 渠道，每家单独填 Key、测一下、开终端
- 📊 用量监测与对话回顾把 CodePal 在后台调用别家模型的记录也算进来（对话回顾里默认隐藏，勾选「自动调用」可见）
- 🔧 修复：打开 CodePal 时不再重写内容没变的 `~/.claude/settings.json`，也不再多存备份

**v2.1.1**

- 🔧 修复：安装版里打开「会话状态」报「未找到内置会话状态模板」（v2.0.0 起就有）

**v2.1.0**

- 🔌 新增「模型接入」（macOS）：填 DeepSeek 的 Key 就能用它开 Claude Code；一键装终端命令 `codepal-deepseek-flash`，CodePal 关着也能用，不改你的 Claude 配置
- 🧪 「测一下」直接告诉你能不能用；失败时说清是 Key 无效、余额不足、模型名不对还是连不上
- 🤖 AI 在后台调用别家模型也走同一个命令，结果回到页面上
- 💬 对话回顾：用别家模型开的会话，详情里标出模型名

之前的里程碑版本：
- **v2.0.0** — 界面换成 macOS 原生风格；会话状态与订阅管理；配置写入更安全
- **v1.9.11** — 修正 Codex 额度窗口口径
- **v1.9.10** — 网络诊断默认零公网请求；新建项目使用托管 Coding 协议 v3.1
- **v1.5.2** — 稳定版发布 + 配置打包兜底 + 对话回顾恢复链路
- **v1.4.5** — 对话回顾支持「启动历史对话」（复制 resume / 新终端启动）
- **v1.2.6** — 对话回顾页上线

---

## 贡献

CodePal 目前是作者自用驱动的产品，**不提前规划功能列表**，遵循"用 → 痛 → 解决 → 沉淀"的飞轮。如果你有痛点，欢迎提 Issue；如果想贡献代码，建议先开 Issue 讨论。

---

## License

ISC — by [云舒](https://github.com/yunshu0909)
