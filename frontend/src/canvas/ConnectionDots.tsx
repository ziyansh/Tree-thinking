import { Handle, Position } from '@xyflow/react'
import {
  CONNECTION_DOT_INSET,
  CONNECTION_DOT_SIZE,
  CONNECTION_DOT_TOP,
  startConnectionDrag,
  useConnectionDragSignal,
} from './connection'
import type { ConnectionSide } from './connection'

/** 不可见锚点的定位：与可见圆点完全重合，供 React Flow 计算连线端点 */
function anchorStyle(side: ConnectionSide) {
  const size = `calc(${CONNECTION_DOT_SIZE}px * var(--card-font-scale))`
  const inset = `calc(${CONNECTION_DOT_INSET}px * var(--card-font-scale))`
  const top = `calc(${CONNECTION_DOT_TOP}px * var(--card-font-scale))`
  return {
    top,
    ...(side === 'left' ? { left: inset } : { right: inset }),
    width: size,
    height: size,
    minWidth: size,
    minHeight: size,
    transform: 'none',
  }
}

/** 可见圆点的定位：顶部左右两端，尺寸随卡片字号缩放 */
function dotStyle(side: ConnectionSide) {
  const size = `calc(${CONNECTION_DOT_SIZE}px * var(--card-font-scale))`
  const inset = `calc(${CONNECTION_DOT_INSET}px * var(--card-font-scale))`
  const top = `calc(${CONNECTION_DOT_TOP}px * var(--card-font-scale))`
  return {
    top,
    ...(side === 'left' ? { left: inset } : { right: inset }),
    width: size,
    height: size,
  }
}

/**
 * 卡片连接点：所有卡片共用顶部左右两个实心圆点。
 * 圆点本身可双向发起拖拽；不可见锚点只用于 React Flow 计算连线端点。
 */
export function ConnectionDots({ nodeId }: { nodeId: string }) {
  const drag = useConnectionDragSignal()
  const isSourceNode = drag.active && drag.sourceNodeId === nodeId
  const isSnappedNode = drag.active && drag.snappedNodeId === nodeId

  return (
    <>
      <Handle
        id="conn-left-source"
        type="source"
        position={Position.Left}
        isConnectable={false}
        className="connection-anchor"
        style={anchorStyle('left')}
      />
      <Handle
        id="conn-right-source"
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="connection-anchor"
        style={anchorStyle('right')}
      />
      <Handle
        id="conn-left-target"
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="connection-anchor"
        style={anchorStyle('left')}
      />
      <Handle
        id="conn-right-target"
        type="target"
        position={Position.Right}
        isConnectable={false}
        className="connection-anchor"
        style={anchorStyle('right')}
      />
      {(['left', 'right'] as const).map((side) => (
        <button
          key={side}
          type="button"
          title="拖动连接卡片"
          aria-label="拖动连接卡片"
          onPointerDown={(event) => startConnectionDrag(event, nodeId, side)}
          onClick={(event) => event.stopPropagation()}
          className={[
            'card-connect-dot nodrag nopan',
            drag.active ? 'is-connectable' : '',
            isSourceNode && drag.sourceSide === side ? 'is-source' : '',
            isSnappedNode && drag.snappedSide === side ? 'is-snapped' : '',
          ].join(' ')}
          style={dotStyle(side)}
        />
      ))}
    </>
  )
}
