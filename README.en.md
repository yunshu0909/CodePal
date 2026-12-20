<p align="center">
  <img src="docs/images/hero-en.png" width="880" alt="CodePal — Your local Token and subscription ledger for AI coding">
</p>

<p align="center">
  <strong>Local-only Token usage and Coding Plan ROI tracking for AI coding tools.</strong><br>
  Zero setup to see today's tokens. Add your subscription fees to see which plans pay for themselves.
</p>

<p align="center">
  <a href="https://github.com/yunshu0909/CodePal/releases/latest"><img src="https://img.shields.io/badge/version-v3.0.2-blue?style=flat-square" alt="version"></a>
  <a href="https://github.com/yunshu0909/CodePal/releases"><img src="https://img.shields.io/badge/macOS-Apple%20Silicon-1d1d1f?style=flat-square&logo=apple" alt="macOS Apple Silicon"></a>
  <a href="https://github.com/yunshu0909/CodePal/releases"><img src="https://img.shields.io/badge/Windows-x64-0a66e8?style=flat-square&logo=windows" alt="Windows x64"></a>
  <img src="https://img.shields.io/badge/local--only-no%20upload-30a14e?style=flat-square" alt="Local-only">
  <a href="#license"><img src="https://img.shields.io/badge/license-ISC-6e6e73?style=flat-square" alt="ISC License"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> &nbsp;|&nbsp;
  <a href="#quick-start"><strong>Download</strong></a> ·
  <a href="#two-focused-views">Preview</a> ·
  <a href="#supported-tools--plan-templates">Supported Tools</a> ·
  <a href="#accounting-rules--privacy">Privacy &amp; Rules</a> ·
  <a href="#faq">FAQ</a>
</p>

---

If you juggle Claude Code, Codex, Antigravity, ZCode, and multiple Coding Plans at once, two questions get annoying fast:

- **Every tool keeps its own log.** You have to check each one separately just to know how many tokens you burned today and where they went.
- **You pay for several plans without knowing which ones are worth it.** Hard to tell which subscriptions actually broke even—and on what day—versus the ones sitting underused.

**CodePal focuses on that single job.** It reads local logs read-only, groups usage by **tool + provider**, maps it onto your subscriptions, and converts token volume into API-equivalent estimates. **Open it with zero config to see today's tokens immediately.** Everything stays on your machine.

> **Clear boundary:** CodePal only tracks **token usage and subscription ROI**. It does **not** monitor remaining quota, rate-limit risk, account switching, or model routing.

---

## Two Focused Views

Starting in v3.0.0, CodePal retired all other modules to stay focused on two views: **Usage Monitor** and **Subscription Management**.

> *Note: The app UI is currently in Simplified Chinese. All screenshots below are rendered with 100% synthetic demo data—no personal logs, accounts, paths, or keys.*

### 1. Usage Monitor — Today's tokens & monthly breakdown

<p align="center">
  <img src="docs/images/usage.webp" width="840" alt="CodePal Usage Monitor: today's token total, daily stacked bars by tool, and monthly mix">
</p>

- **Glanceable daily headline:** Today's token count up front, alongside API-equivalent USD estimate, yesterday, and 7-day daily average—broken down per tool.
- **Full-month stacked rhythm:** 31 daily bars stacked by tool. Click any day to swap the top card to that date, and jump back to today in one click.
- **Clear cost drivers:** Toggle the monthly breakdown between **By Tool** and **By Model** with tokens and API-equivalent values side by side.
- **Honest about missing data:** When a tool log is unreadable or lacks permission, CodePal states the reason clearly, **never reports it as 0**, and lets you retry that day. Models missing from the price table prompt you to fill in official pricing and recalculate immediately.

### 2. Subscription Management — ROI multiple per plan

<p align="center">
  <img src="docs/images/plan.webp" width="840" alt="CodePal Subscription Management: ROI multiple, break-even day, past billing cycles, and unassigned usage">
</p>

- **One card per subscription:** Shows this billing cycle's **ROI multiple** (API-equivalent value of matched usage ÷ subscription fee), plus either the **break-even day** or an orange reminder of **how much is left to break even**.
- **Past cycles at a glance:** Mini bars below each card show previous cycles (under 1× in orange). Click any bar to inspect that period. In-progress cycles show "calculating", and unreadable or ambiguous periods show `—`.
- **Global & China Coding Plans:** Built-in templates cover Claude, ChatGPT (Codex), Google AI (agy), Zhipu GLM, Kimi, MiniMax, Alibaba Bailian, Volcengine Ark, Baidu Qianfan, DeepSeek, plus custom plans. RMB plans are converted using a reference exchange rate before calculating ROI.
- **Explicit unassigned usage:** Usage with no matching subscription or unclear billing attribution sits in a dedicated list with the reason shown. Assign it to any plan or mark it as pay-as-you-go in one click (reversible anytime).

### Closer Look

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/usage-model.webp" width="100%" alt="Monthly breakdown by model">
      <br><sub><b>By Model:</b> Breaks usage down to individual models; unpriced models are surfaced explicitly instead of folded into "Other".</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/plan-add.webp" width="100%" alt="Add subscription template dialog">
      <br><sub><b>Plan Templates:</b> Previews which locally detected usage will be mapped into the plan before you add it.</sub>
    </td>
  </tr>
</table>

<details>
<summary>Expand to view the "Assign to…" attribution menu</summary>
<p align="center">
  <img src="docs/images/plan-assign.webp" width="760" alt="Unassigned usage attribution menu">
</p>
</details>

---

## Supported Tools & Plan Templates

### Local Log Readers

| Tool | Notes |
| --- | --- |
| **Claude Code** | Respects `CLAUDE_CONFIG_DIR`; distinguishes Anthropic vs. third-party providers by model |
| **Codex** | Respects `CODEX_HOME`; reads tier and billing-day hints from local auth metadata and tracks provider |
| **Antigravity (agy)** | Read-only local conversation logs |
| **ZCode** | Read-only local SQLite usage database |
| **Kimi Code** | Supports both legacy and newer local log directories |
| **MiniMax Code** | Read-only local SQLite usage database |
| **DeepSeek Harness (dsh)** | Parses multi-frame zstd logs with provider tracking; legacy records without provider go to Unassigned |
| **CodePal background calls** | Listed separately; never auto-assigned without your choice |

### Built-in Subscription Templates

**Claude Code**, **Codex**, **Google AI (agy)**, **Zhipu GLM Coding Plan**, **Kimi Code**, **MiniMax Coding Plan**, **Alibaba Bailian Coding Plan**, **Volcengine Ark Coding Plan**, **Baidu Qianfan Coding Plan**, **DeepSeek**, and **Custom Plans**.

> When editing a plan's fee, the popover explicitly lists which `tool · provider` channels feed into that card.

---

## Accounting Rules & Privacy

1. **API-equivalent value is not a real bill—and not "money saved."**
   It estimates what the recorded tokens would cost at API rates. Models without prices are excluded and surfaced clearly.
2. **Transparent ROI formula:**
   `ROI multiple = (API-equivalent value of usage mapped to this plan in this cycle) ÷ (plan fee for this cycle)`. Calculated per plan, per billing cycle—never mixed across plans.
3. **No silent guessing on attribution:**
   Usage maps by `tool + provider`. Ambiguous records (such as CodePal background calls or older DeepSeek Harness logs missing a provider) land in Unassigned for you to decide.
4. **Local-only; API keys never leave local validation:**
   All parsing and aggregation run locally with zero uploads. Raw API keys are never stored, logged, uploaded, or displayed in the UI. Custom model prices apply only when a model is absent from the built-in table, and automatically yield once official pricing is added.

---

## Quick Start

### Download Installer (Recommended)

Grab the latest release from [GitHub Releases](https://github.com/yunshu0909/CodePal/releases/latest) and open it directly:

- **macOS (Apple Silicon / M-series):** `.dmg` (primary target)
- **Windows (x64):** NSIS installer
- **Intel macOS:** Not currently prebuilt; build from source below if needed

The app checks for new versions and notifies you when updates are available.

### Local Development & Build

Requirements: **Node.js 24+** (matches Electron 40's built-in Node, needed for native zstd support in dsh log parsing) and **npm 9+**.

```bash
git clone https://github.com/yunshu0909/CodePal.git
cd CodePal
npm install
npm run dev         # Starts Vite + Electron with hot reload
```

Package locally (outputs to `release/`):

```bash
npm run dist:mac    # macOS (arm64) .dmg
npm run dist:win    # Windows (x64) NSIS installer
```

Run `npm run lint && npm test` before submitting PRs (matches CI checks).

---

## FAQ

<details>
<summary><b>Why does a plan say "subscription fee not set" right after install?</b></summary>
<p>CodePal only reads local usage logs—it doesn't know what you actually paid. Click "Fill fee" to enter your monthly price and billing day, and it will calculate your ROI multiple and break-even day per cycle.</p>
</details>

<details>
<summary><b>Does it show remaining quota or warn about rate limits?</b></summary>
<p>No. CodePal is strictly a token and subscription ledger: tokens consumed, API-equivalent value, and per-plan ROI multiple.</p>
</details>

<details>
<summary><b>What if a domestic or newly released model has no price yet?</b></summary>
<p>It is explicitly flagged as missing instead of counted as 0. Click "Fill price", enter the official per-1M-token rates (input / output / cache read / cache write), and CodePal recalculates immediately.</p>
</details>

<details>
<summary><b>Where did Skills / Model Connect / Session History from v2.x go?</b></summary>
<p>Starting in v3.0.0, CodePal narrowed to Usage Monitor and Subscription Management only. Previously installed <code>codepal</code> and <code>codepal-*</code> CLI commands continue to work. See <a href="CHANGELOG.md">CHANGELOG.md</a> for full details.</p>
</details>

---

## Tech Stack & Structure

- **Stack:** Electron 40 · React 19 · Vite 7 · Vitest 4 · `node:sqlite` (read-only ZCode / MiniMax Code DBs) · `smol-toml` (Codex TOML configs)

```text
CodePal/
├── electron/         # Main process: IPC handlers, local log readers & plan services
├── src/              # Renderer: Usage Monitor & Subscription Management views, design tokens
├── src/config/       # Built-in model pricing table and registry
├── tests/            # Automated tests (Vitest)
├── docs/images/      # README hero banners & screenshots
└── CHANGELOG.md      # Full release history
```

## Releases & Contributing

Latest version: **v3.0.2** (2026-12-20) — see [CHANGELOG.md](CHANGELOG.md) and [GitHub Releases](https://github.com/yunshu0909/CodePal/releases).

CodePal is dogfood-driven. Feel free to open an Issue if you run into a pain point or want to propose a PR.

## License

ISC — by [云舒](https://github.com/yunshu0909)
