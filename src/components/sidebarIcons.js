/**
 * 侧栏导航图标（Native+）
 *
 * 负责：
 * - 每个导航项的线形图案（SVG path，viewBox 0 0 16 16）与图标方块底色
 * - 底色只用 design-tokens.css 里的 --ic-* 与工具品牌色（设计总纲 3.4 / 3.7）
 *
 * @module components/sidebarIcons
 */

/** @type {Record<string, {color: string, path: string}>} 模块 ID → 图标 */
export const SIDEBAR_ICONS = {
  usage: { color: 'var(--ic-blue)', path: 'M2 13.5h12M4 11V6M8 11V3M12 11V8' },
  'claude-usage': { color: 'var(--ic-purple)', path: 'M3.5 4h9a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 10.5v-5A1.5 1.5 0 0 1 3.5 4zM2 7h12' },
}
