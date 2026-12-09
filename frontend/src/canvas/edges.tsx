import { useEffect, useRef, useState } from 'react'
import { getBezierPath, getSmoothStepPath } from '@xyflow/react'
import type { Edge, EdgeProps } from '@xyflow/react'

/** 卡片矩形（画布坐标），画布拖拽吸附复用 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** 统一卡片连线的数据：颜色、粗细、样式、方向箭头与悬停删除 */
export type ConnectionEdgeData = {
  /** 后端连接 id：悬停后按 Delete 删除 */
  linkId: string
  color: string
  width: number
  /** true = 直角线，false = 曲线 */
  orthogonal: boolean
  /** 连线拖拽期间整体变淡 */
  dimmed?: boolean
  /** 是否在连线中点显示上下文方向箭头（附件↔附件不显示） */
  showArrow?: boolean
  /** 方向箭头缩放：跟随卡片字号，与 --card-font-scale 一致 */
  arrowScale?: number
  /** 鼠标进入 / 离开时回写当前 hover 的连线 id */
  onHoverChange?: (linkId: string | null) => void
  [key: string]: unknown
}

type ConnectionEdgeType = Edge<ConnectionEdgeData>

/**
 * 统一卡片连线：所有卡片之间的连接使用同一套绘制方式。
 * 中点箭头表示上下文方向（source → target），附件与附件之间不显示箭头。
 */
export function ConnectionEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  data,
}: EdgeProps<ConnectionEdgeType>) {
  const [hovered, setHovered] = useState(false)
  const hoveredRef = useRef(false)
  const pathRef = useRef<SVGPathElement | null>(null)
  const [arrow, setArrow] = useState<{ x: number; y: number; angle: number } | null>(null)
  const onHoverChange = data?.onHoverChange
  const color = data?.color ?? 'var(--edge)'
  const width = data?.width ?? 1.5
  const dimmed = data?.dimmed ?? false
  // 箭头随卡片字号缩放；基础尺寸在原有 10×7 上略微放大到 12×8.4
  const arrowScale = data?.arrowScale ?? 1

  const [path] = data?.orthogonal
    ? getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 0,
      })
    : getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })

  // 连线被删除或卸载时清空 hover 记录，避免 Delete 指向已不存在的连线
  useEffect(
    () => () => {
      if (!hoveredRef.current) return
      hoveredRef.current = false
      onHoverChange?.(null)
    },
    [onHoverChange],
  )

  // 中点箭头：按路径实际长度取中点与切线方向，曲线与折线都适用
  useEffect(() => {
    if (!data?.showArrow) {
      setArrow(null)
      return
    }
    const element = pathRef.current
    if (!element) return
    let length = 0
    try {
      length = element.getTotalLength()
    } catch {
      length = 0
    }
    if (!length) {
      setArrow(null)
      return
    }
    const middle = length / 2
    const point = element.getPointAtLength(middle)
    const before = element.getPointAtLength(Math.max(0, middle - 1))
    const after = element.getPointAtLength(Math.min(length, middle + 1))
    setArrow({
      x: point.x,
      y: point.y,
      angle: (Math.atan2(after.y - before.y, after.x - before.x) * 180) / Math.PI,
    })
  }, [path, data?.showArrow])

  const updateHover = (next: boolean) => {
    if (hoveredRef.current === next) return
    hoveredRef.current = next
    setHovered(next)
    onHoverChange?.(next ? (data?.linkId ?? id) : null)
  }

  return (
    <g
      onMouseEnter={() => updateHover(true)}
      onMouseLeave={() => updateHover(false)}
      style={{ opacity: dimmed ? 0.25 : 1 }}
    >
      {/* 透明加宽路径：扩大 hover 命中范围 */}
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={Math.max(14, width + 10)}
        style={{ pointerEvents: dimmed ? 'none' : 'stroke' }}
      />
      <path
        ref={pathRef}
        d={path}
        fill="none"
        className="react-flow__edge-path connection-edge-path"
        style={{
          stroke: hovered ? 'var(--accent)' : color,
          strokeWidth: hovered ? width + 1 : width,
          pointerEvents: 'none',
          transition: 'stroke 120ms ease-out, stroke-width 120ms ease-out',
        }}
      />
      {arrow && (
        <path
          d="M -6 -4.2 L 6 0 L -6 4.2 Z"
          transform={`translate(${arrow.x} ${arrow.y}) rotate(${arrow.angle}) scale(${arrowScale})`}
          fill={hovered ? 'var(--accent)' : 'var(--accent-secondary)'}
          style={{ pointerEvents: 'none' }}
        />
      )}
    </g>
  )
}

/** 建议箭头连线：父卡片右连接点 → ghost 左侧，保持虚线且不参与删除 */
export function GhostEdge({
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
}: EdgeProps) {
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  })
  return (
    <path
      d={path}
      fill="none"
      stroke="var(--edge)"
      strokeWidth={1.2}
      strokeDasharray="4 4"
      opacity={0.7}
    />
  )
}
