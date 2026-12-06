import { Check, ChevronDown, ChevronUp, LayoutGrid } from 'lucide-react'
import { useEscapeHandler } from '../lib/escapeStack'

/** 聊天卡片专属操作；在画布空白处或其它节点上右键时为空 */
interface CardMenuActions {
  collapsed: boolean
  branchAbove: boolean
  /** 根卡片没有父分支，不显示「整理分支到上方」 */
  showBranchAbove: boolean
  onToggleCollapsed: () => void
  onToggleBranchAbove: () => void
}

interface CanvasContextMenuProps {
  /** 视口坐标（clientX / clientY） */
  x: number
  y: number
  card?: CardMenuActions
  onAutoLayout: () => void
  onClose: () => void
}

/** 画布右键菜单：毛玻璃浮层，所有位置都提供「自动整理」 */
export function CanvasContextMenu({
  x,
  y,
  card,
  onAutoLayout,
  onClose,
}: CanvasContextMenuProps) {
  useEscapeHandler(true, onClose)

  // 贴边时向内收，避免菜单被视口裁掉
  const width = 208
  const height = card ? 136 : 56
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8))

  return (
    <>
      {/* 透明遮罩：点击菜单外的任意位置关闭 */}
      <div
        className="fixed inset-0 z-[2999]"
        onPointerDown={(event) => {
          event.stopPropagation()
          onClose()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          onClose()
        }}
      />
      <div
        role="menu"
        aria-label="画布操作"
        className="glass-surface panel-pop fixed z-[3000] w-52 rounded-xl border border-subtle p-1 shadow-2xl"
        style={{ left, top }}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        {card && (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={card.onToggleCollapsed}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
            >
              {card.collapsed ? (
                <ChevronDown size={14} className="shrink-0 text-muted" />
              ) : (
                <ChevronUp size={14} className="shrink-0 text-muted" />
              )}
              <span className="flex-1">{card.collapsed ? '展开卡片' : '折叠卡片'}</span>
            </button>
            {card.showBranchAbove && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={card.branchAbove}
                onClick={card.onToggleBranchAbove}
                className={[
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors duration-150',
                  card.branchAbove
                    ? 'bg-accent-dim text-accent'
                    : 'text-body hover:bg-ghost-border hover:text-ink',
                ].join(' ')}
              >
                <span
                  aria-hidden="true"
                  className={[
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    card.branchAbove ? 'border-accent bg-accent-dim text-accent' : 'border-strong',
                  ].join(' ')}
                >
                  {card.branchAbove && <Check size={11} />}
                </span>
                <span className="flex-1">整理分支到上方</span>
              </button>
            )}
            <div className="my-1 h-px bg-subtle" />
          </>
        )}
        <button
          type="button"
          role="menuitem"
          onClick={onAutoLayout}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
        >
          <LayoutGrid size={14} className="shrink-0 text-muted" />
          <span className="flex-1">自动整理</span>
        </button>
      </div>
    </>
  )
}
