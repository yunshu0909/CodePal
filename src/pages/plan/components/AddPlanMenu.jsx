/**
 * 「添加套餐」下拉：按国外 / 国内 / 自定义分组列出模板，点一个就加一张卡。
 * @module pages/plan/AddPlanMenu
 */
import React, { useRef } from 'react'
import Button from '../../../components/Button/Button'
import usePopoverDismiss from '../../../hooks/usePopoverDismiss'
import { routeLabel } from '../channels'

const GROUPS = [
  ['global', '国外'],
  ['cn', '国内'],
  ['custom', '其他'],
]

/** @param {{templates: Array<object>, onPick: (id: string) => void, onClose: () => void}} props @returns {JSX.Element} */
export default function AddPlanMenu({ templates, onPick, onClose }) {
  const root = useRef(null)
  usePopoverDismiss(root, onClose)
  return (
    <div className="plan-pop np-pop plan-add-menu" ref={root} role="menu" aria-label="添加套餐" data-testid="plan-add-menu">
      {GROUPS.map(([region, label]) => {
        const list = templates.filter((t) => t.region === region)
        if (!list.length) return null
        return (
          <div className="plan-add-group" key={region}>
            <div className="plan-pop-lab">{label}</div>
            {list.map((t) => (
              <Button key={t.id} variant="ghost" size="sm" role="menuitem" className="plan-add-item" onClick={() => onPick(t.id)}>
                <span>{t.name}</span>
                <span className="plan-add-hint">{t.routes.length ? t.routes.map(routeLabel).join('，') : '自己设渠道'} · {t.currency === 'CNY' ? '¥' : '$'}</span>
              </Button>
            ))}
          </div>
        )
      })}
    </div>
  )
}
