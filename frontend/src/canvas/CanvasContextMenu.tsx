import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, ChevronUp, LayoutGrid, Plus, Upload } from 'lucide-react'
import { useEscapeHandler } from '../lib/escapeStack'

/** 聊天卡片专属操作；附件卡片提供折叠、重新上传与 Markdown 开关 */
interface CardMenuActions {
  collapsed: boolean
  branchAbove: boolean
  /** 只有聊天卡片且存在父分支时显示「整理分支到上方」 */
  showBranchAbove: boolean
  /** 非文字附件卡片：重新选择文件 */
  onReupload?: () => void
  /** 文字附件卡片：是否按 Markdown 渲染 */
  markdown?: boolean
  onToggleMarkdown?: () => void
  /** 与对话卡片串联的附件卡片：内容是否进入上下文 */
  noteInContext?: boolean
  onToggleNoteInContext?: () => void
  onToggleCollapsed: () => void
  onToggleBranchAbove: () => void
}

interface CanvasContextMenuProps {
  /** 视口坐标（clientX / clientY） */
  x: number
  y: number
  card?: CardMenuActions
  onAutoLayout: () => void
  /** 在菜单坐标新建对话卡片 */
  onCreateChatCard?: () => void
  /** 在菜单坐标新建文字附件卡片（界面称「笔记卡片」） */
  onCreateTextCard?: () => void
  /** 在菜单坐标新建空白附件卡片 */
  onCreateAttachmentCard?: () => void
  /** 双击空白画布：直接展开「新建」二级菜单 */
  initialNewMenu?: boolean
  onClose: () => void
}

/** 画布右键菜单：毛玻璃浮层，「新建」展开二级菜单选择卡片类型 */
export function CanvasContextMenu({
  x,
  y,
  card,
  onAutoLayout,
  onCreateChatCard,
  onCreateTextCard,
  onCreateAttachmentCard,
  initialNewMenu = false,
  onClose,
}: CanvasContextMenuProps) {
  useEscapeHandler(true, onClose)
  const [newMenuOpen, setNewMenuOpen] = useState(initialNewMenu)

  // 与 Windows / 浏览器右键菜单一致：失焦、缩放、滚动时自动关闭
  useEffect(() => {
    const close = () => onClose()
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('wheel', close, { passive: true })
    document.addEventListener('visibilitychange', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('wheel', close)
      document.removeEventListener('visibilitychange', close)
    }
  }, [onClose])

  // 贴边时向内收，避免菜单被视口裁掉
  const width = 208
  const height = card ? 230 : 112
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8))
  // 右侧空间不足时，二级菜单向左展开；下方空间不足时向上对齐
  const submenuLeft = left + width + width > window.innerWidth
  const submenuUp = top + 130 > window.innerHeight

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
        {card ? (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                card.onToggleCollapsed()
                onClose()
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
            >
              {card.collapsed ? (
                <ChevronDown size={14} className="shrink-0 text-muted" />
              ) : (
                <ChevronUp size={14} className="shrink-0 text-muted" />
              )}
              <span className="flex-1">{card.collapsed ? '展开卡片' : '折叠卡片'}</span>
            </button>
            {card.onReupload && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  card.onReupload?.()
                  onClose()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
              >
                <Upload size={14} className="shrink-0 text-muted" />
                <span className="flex-1">重新上传</span>
              </button>
            )}
            {card.onToggleMarkdown && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={card.markdown}
                onClick={() => {
                  card.onToggleMarkdown?.()
                  onClose()
                }}
                className={[
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors duration-150',
                  card.markdown
                    ? 'bg-accent-dim text-accent'
                    : 'text-body hover:bg-ghost-border hover:text-ink',
                ].join(' ')}
              >
                <span
                  aria-hidden="true"
                  className={[
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    card.markdown ? 'border-accent bg-accent-dim text-accent' : 'border-strong',
                  ].join(' ')}
                >
                  {card.markdown && <Check size={11} />}
                </span>
                <span className="flex-1">使用MarkDown格式</span>
              </button>
            )}
            {card.onToggleNoteInContext && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={card.noteInContext}
                onClick={() => {
                  card.onToggleNoteInContext?.()
                  onClose()
                }}
                className={[
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors duration-150',
                  card.noteInContext
                    ? 'bg-accent-dim text-accent'
                    : 'text-body hover:bg-ghost-border hover:text-ink',
                ].join(' ')}
              >
                <span
                  aria-hidden="true"
                  className={[
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    card.noteInContext ? 'border-accent bg-accent-dim text-accent' : 'border-strong',
                  ].join(' ')}
                >
                  {card.noteInContext && <Check size={11} />}
                </span>
                <span className="flex-1">卡片进入上下文</span>
              </button>
            )}
            {card.showBranchAbove && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={card.branchAbove}
                onClick={() => {
                  card.onToggleBranchAbove()
                  onClose()
                }}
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
        ) : (
          <>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={newMenuOpen}
              onClick={() => setNewMenuOpen((open) => !open)}
              onMouseEnter={() => setNewMenuOpen(true)}
              className={[
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors duration-150',
                newMenuOpen
                  ? 'bg-accent-dim text-accent'
                  : 'text-body hover:bg-ghost-border hover:text-ink',
              ].join(' ')}
            >
              <Plus size={14} className="shrink-0" />
              <span className="flex-1">新建</span>
              <ChevronRight size={13} className="shrink-0 text-muted" />
            </button>
            {newMenuOpen && (
              <div
                role="menu"
                aria-label="新建卡片"
                className={[
                  'glass-surface absolute w-44 rounded-xl border border-subtle p-1 shadow-2xl',
                  submenuUp ? 'bottom-0' : 'top-0',
                  submenuLeft ? 'right-full mr-1' : 'left-full ml-1',
                ].join(' ')}
                onMouseLeave={() => setNewMenuOpen(false)}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCreateChatCard?.()
                    onClose()
                  }}
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
                >
                  对话卡片
                </button>
                <div className="my-1 h-px bg-subtle" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCreateTextCard?.()
                    onClose()
                  }}
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
                >
                  笔记卡片
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCreateAttachmentCard?.()
                    onClose()
                  }}
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
                >
                  附件卡片
                </button>
              </div>
            )}
          </>
        )}
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setNewMenuOpen(false)}
          onClick={() => {
            onAutoLayout()
            onClose()
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-body transition-colors duration-150 hover:bg-ghost-border hover:text-ink"
        >
          <LayoutGrid size={14} className="shrink-0 text-muted" />
          <span className="flex-1">自动整理</span>
        </button>
      </div>
    </>
  )
}
