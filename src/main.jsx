/**
 * React 应用入口
 *
 * 负责：
 * - 创建 React 根节点
 * - 渲染 App 组件
 * - 启用 StrictMode
 *
 * @module main
 */

import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import ErrorBoundary from './components/ErrorBoundary'
import './styles/design-tokens.css'
import './styles/index.css'
import { applyInitialAppearance } from './store/appearance'

// React 第一次渲染前先应用已存的显示模式和字体，避免先画一帧默认浅色
applyInitialAppearance()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
