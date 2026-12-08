import { useSyncExternalStore } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

/** 连接点圆点直径（px，随卡片字号缩放） */
export const CONNECTION_DOT_SIZE = 12

/** 连接点距卡片左右边缘的内缩（px，随卡片字号缩放） */
export const CONNECTION_DOT_INSET = 8

/** 连接点距卡片顶部的高度（px，随卡片字号缩放） */
export const CONNECTION_DOT_TOP = 10

/** 连接点所在的一侧：所有卡片都固定在顶部左右两端 */
export type ConnectionSide = 'left' | 'right'

/** 画布坐标中的节点矩形 */
export interface ConnectionRect {
  x: number
  y: number
  width: number
  height: number
}

/** 连接点圆心（flow 坐标）；scale 与卡片正文字号同步 */
export function connectionAnchor(
  rect: ConnectionRect,
  side: ConnectionSide,
  scale = 1,
): { x: number; y: number } {
  const size = CONNECTION_DOT_SIZE * scale
  const inset = CONNECTION_DOT_INSET * scale
  const top = CONNECTION_DOT_TOP * scale
  return {
    x: side === 'left' ? rect.x + inset + size / 2 : rect.x + rect.width - inset - size / 2,
    y: rect.y + top + size / 2,
  }
}

/** 连接点按下时的起点信息 */
export interface ConnectionStartPayload {
  nodeId: string
  side: ConnectionSide
  clientX: number
  clientY: number
}

/** 节点内连接点向画布广播「开始连线」的自定义事件名 */
export const CONNECTION_START_EVENT = 'tt:connection-start'

/** 连接点被按下：通知画布开始绘制预览线 */
export function startConnectionDrag(
  event: ReactPointerEvent<HTMLElement>,
  nodeId: string,
  side: ConnectionSide,
): void {
  // 只响应左键；阻止卡片拖动、选中与文字选择
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  window.dispatchEvent(
    new CustomEvent<ConnectionStartPayload>(CONNECTION_START_EVENT, {
      detail: { nodeId, side, clientX: event.clientX, clientY: event.clientY },
    }),
  )
}

/** 连线拖拽的全局高亮信号：供各卡片连接点自行订阅 */
export interface ConnectionDragSignal {
  active: boolean
  /** 起点节点与起点连接点 */
  sourceNodeId: string | null
  sourceSide: ConnectionSide | null
  /** 当前被吸附的目标节点与目标连接点 */
  snappedNodeId: string | null
  snappedSide: ConnectionSide | null
}

const IDLE_SIGNAL: ConnectionDragSignal = {
  active: false,
  sourceNodeId: null,
  sourceSide: null,
  snappedNodeId: null,
  snappedSide: null,
}

let signal: ConnectionDragSignal = IDLE_SIGNAL
const listeners = new Set<() => void>()

/** 更新高亮信号：内容未变化时不触发订阅者重渲染 */
export function setConnectionDragSignal(next: ConnectionDragSignal): void {
  if (
    signal.active === next.active &&
    signal.sourceNodeId === next.sourceNodeId &&
    signal.sourceSide === next.sourceSide &&
    signal.snappedNodeId === next.snappedNodeId &&
    signal.snappedSide === next.snappedSide
  ) {
    return
  }
  signal = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 卡片内读取连线拖拽状态：是否正在连线、从哪个连接点出发、吸附在哪个节点 */
export function useConnectionDragSignal(): ConnectionDragSignal {
  return useSyncExternalStore(subscribe, () => signal, () => IDLE_SIGNAL)
}
