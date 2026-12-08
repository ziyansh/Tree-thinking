import type { GraphFlowNode } from '../store/graphStore'
import { NOTE_DEFAULT_HEIGHT, NOTE_DEFAULT_WIDTH } from '../store/graphStore'
import { GHOST_WIDTH, collectGhostUsage, ghostGroupHeight, showsGhostGroup } from './ghosts'

/** 节点 id → 左上角坐标；聊天卡片与笔记卡片都参与 DAG 自动整理 */
export type LayoutPositions = Map<string, { x: number; y: number }>

/** 布局只用到的边字段：source -> target */
export interface LayoutEdge {
  sourceId: string
  targetId: string
}

/** 布局矩形：卡片或某张卡片右侧的 ghost 组 */
interface LayoutRect {
  id: string
  kind: 'card' | 'ghost'
  x: number
  y: number
  width: number
  height: number
}

/** 单张卡片的实际布局尺寸：聊天卡片用全局尺寸，笔记用自身尺寸 */
function cardDimensions(
  card: GraphFlowNode,
  size: { width: number; height: number },
  collapsedHeight: number,
): { width: number; height: number } {
  const node = card.data.node
  if (node.nodeType === 'note') {
    return {
      width: node.width ?? NOTE_DEFAULT_WIDTH,
      height: node.collapsed ? collapsedHeight : (node.height ?? NOTE_DEFAULT_HEIGHT),
    }
  }
  return {
    width: size.width,
    height: node.collapsed ? collapsedHeight : size.height,
  }
}

/** 收集所有卡片与 ghost 组的矩形，用于碰撞检查 */
function collectRects(
  positions: LayoutPositions,
  cards: GraphFlowNode[],
  size: { width: number; height: number },
  gap: number,
  fontScale = 1,
  collapsedHeight = size.height,
): LayoutRect[] {
  const rects: LayoutRect[] = []
  // 子卡片数量与已消费建议与 ghosts.ts 共用同一份统计
  const { childCount, usedSuggestions } = collectGhostUsage(cards)
  for (const card of cards) {
    const position = positions.get(card.id)
    if (!position) continue
    const dims = cardDimensions(card, size, collapsedHeight)

    rects.push({
      id: card.id,
      kind: 'card',
      x: position.x,
      y: position.y,
      width: dims.width,
      height: dims.height,
    })

    // 猜你想问组从卡片右侧一个卡片间距处开始，纵向从卡片顶部向下堆叠；笔记没有提问区
    if (card.data.node.nodeType !== 'chat') continue
    const hasChildren = (childCount.get(card.id) ?? 0) > 0
    if (!showsGhostGroup(card.data.node, hasChildren)) continue
    rects.push({
      id: card.id,
      kind: 'ghost',
      x: position.x + dims.width + gap,
      y: position.y,
      width: GHOST_WIDTH * fontScale,
      height: ghostGroupHeight(card.data.node, hasChildren, usedSuggestions, fontScale),
    })
  }
  return rects
}

function intersects(a: LayoutRect, b: LayoutRect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  )
}

/**
 * 检测某个新卡片矩形是否与「其它聊天卡片右侧的提问区」相交。
 * 新建分支卡片后用来判断是否需要自动整理；只排除新卡片自身，父卡片的提问区同样参与检测。
 */
export function newCardOverlapsGhost(
  cards: GraphFlowNode[],
  size: { width: number; height: number },
  gap: number,
  newNodeId: string,
  fontScale = 1,
  collapsedHeight = size.height,
): boolean {
  const newNode = cards.find((card) => card.id === newNodeId)
  if (!newNode) return false

  const { childCount, usedSuggestions } = collectGhostUsage(cards)
  const newNodeDims = cardDimensions(newNode, size, collapsedHeight)
  const newRect: LayoutRect = {
    id: newNodeId,
    kind: 'card',
    x: newNode.position.x,
    y: newNode.position.y,
    width: newNodeDims.width,
    height: newNodeDims.height,
  }

  for (const card of cards) {
    if (card.id === newNodeId) continue
    const node = card.data.node
    if (node.nodeType !== 'chat') continue
    const hasChildren = (childCount.get(card.id) ?? 0) > 0
    if (!showsGhostGroup(node, hasChildren)) continue

    const ghostRect: LayoutRect = {
      id: card.id,
      kind: 'ghost',
      x: card.position.x + size.width + gap,
      y: card.position.y,
      width: GHOST_WIDTH * fontScale,
      height: ghostGroupHeight(node, hasChildren, usedSuggestions, fontScale),
    }
    if (intersects(newRect, ghostRect)) return true
  }

  return false
}

/** 沿出边把节点及其全部后代整体下推，保持子树内部相对位置不变 */
function pushDescendants(
  positions: LayoutPositions,
  childrenOf: Map<string, string[]>,
  rootId: string,
  deltaY: number,
) {
  const ids = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const childId of childrenOf.get(id) ?? []) {
      if (ids.has(childId)) continue
      ids.add(childId)
      queue.push(childId)
    }
  }

  for (const id of ids) {
    const position = positions.get(id)
    if (position) positions.set(id, { x: position.x, y: position.y + deltaY })
  }
}

/**
 * 碰撞检查：同列矩形相交时把较低的那个（含全部后代）整体下推一个卡片间距，
 * 重复直到任意卡片与卡片、卡片与 ghost 组之间都不相交。
 */
function resolveOverlaps(
  positions: LayoutPositions,
  cards: GraphFlowNode[],
  childrenOf: Map<string, string[]>,
  size: { width: number; height: number },
  gap: number,
  fontScale = 1,
  collapsedHeight = size.height,
) {
  for (let pass = 0; pass < 300; pass += 1) {
    const rects = collectRects(positions, cards, size, gap, fontScale, collapsedHeight).sort(
      (a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id),
    )

    let pushed = false
    for (let i = 0; i < rects.length && !pushed; i += 1) {
      const upper = rects[i]
      for (let j = i + 1; j < rects.length; j += 1) {
        const lower = rects[j]
        if (lower.y >= upper.y + upper.height) break
        if (!intersects(upper, lower)) continue
        // 按实际遮挡高度下推，折叠卡片的矮行不会被整张卡片高度撑开
        const delta = upper.y + upper.height + gap - lower.y
        if (delta <= 0) continue
        pushDescendants(positions, childrenOf, lower.id, delta)
        pushed = true
        break
      }
    }

    if (!pushed) return
  }
}

/** 节点创建时间：用于布局中的稳定排序 */
function createdAtOf(card: GraphFlowNode): string {
  return card.data.node.createdAt ?? ''
}

/**
 * DAG 自动整理：
 * 1. 连接关系以通用边为准（同时兼容仍只有 parentId 的旧数据）；
 * 2. 按拓扑层级向右排开，串联链路自然延伸，并联兄弟在同一层纵向堆叠；
 * 3. 层内按父节点重心排序，「整理分支到上方」的兄弟排在同层更靠上的位置；
 * 4. 最后做碰撞消解，ghost 提问区与折叠卡片高度都参与计算。
 * 无任何连接的游离笔记保持原位，避免自动整理把独立笔记甩到画布角落。
 */
export function computeDagLayout(
  cards: GraphFlowNode[],
  edges: LayoutEdge[],
  size: { width: number; height: number },
  gap: number,
  fontScale = 1,
  collapsedHeight = size.height,
): LayoutPositions {
  const positions: LayoutPositions = new Map()
  if (cards.length === 0) return positions

  const byId = new Map(cards.map((card) => [card.id, card]))
  const ids = new Set(byId.keys())
  const parentsOf = new Map<string, string[]>()
  const childrenOf = new Map<string, string[]>()
  const pairKeys = new Set<string>()

  const addPair = (sourceId: string, targetId: string) => {
    if (sourceId === targetId || !ids.has(sourceId) || !ids.has(targetId)) return
    const key = `${sourceId}\u0000${targetId}`
    if (pairKeys.has(key)) return
    pairKeys.add(key)
    const parents = parentsOf.get(targetId) ?? []
    parents.push(sourceId)
    parentsOf.set(targetId, parents)
    const children = childrenOf.get(sourceId) ?? []
    children.push(targetId)
    childrenOf.set(sourceId, children)
  }

  // 通用边为权威；旧数据可能尚未刷新 edges，用 parentId 兜底
  for (const edge of edges) addPair(edge.sourceId, edge.targetId)
  for (const card of cards) {
    const parentId = card.data.node.parentId
    if (parentId) addPair(parentId, card.id)
  }
  for (const list of parentsOf.values()) list.sort()
  for (const list of childrenOf.values()) list.sort()

  // 游离节点（既无入边也无出边）不参与重排，保持原位
  const isolated = new Set<string>()
  for (const card of cards) {
    if (!parentsOf.has(card.id) && !childrenOf.has(card.id)) isolated.add(card.id)
  }
  const layoutCards = cards.filter((card) => !isolated.has(card.id))
  for (const card of cards) {
    if (isolated.has(card.id)) positions.set(card.id, { ...card.position })
  }
  if (layoutCards.length === 0) return positions

  const inDegree = new Map<string, number>()
  for (const card of layoutCards) {
    inDegree.set(card.id, (parentsOf.get(card.id) ?? []).length)
  }

  // Kahn 拓扑序 + 层级：层级取所有父节点的最大值 + 1
  const layerOf = new Map<string, number>()
  const queue = layoutCards
    .filter((card) => (inDegree.get(card.id) ?? 0) === 0)
    .sort(
      (a, b) =>
        a.position.y - b.position.y ||
        a.position.x - b.position.x ||
        createdAtOf(a).localeCompare(createdAtOf(b)) ||
        a.id.localeCompare(b.id),
    )
  for (const card of queue) layerOf.set(card.id, 0)

  let cursor = 0
  while (cursor < queue.length) {
    const card = queue[cursor]
    cursor += 1
    for (const childId of childrenOf.get(card.id) ?? []) {
      if (isolated.has(childId)) continue
      const nextLayer = (layerOf.get(card.id) ?? 0) + 1
      layerOf.set(childId, Math.max(layerOf.get(childId) ?? 0, nextLayer))
      const remaining = (inDegree.get(childId) ?? 0) - 1
      inDegree.set(childId, remaining)
      if (remaining === 0) {
        const child = byId.get(childId)
        if (child) queue.push(child)
      }
    }
  }

  // 环等脏数据兜底：未分层的节点按父层 + 1 或 0 处理，保证仍能整理
  for (const card of layoutCards) {
    if (layerOf.has(card.id)) continue
    let maxParentLayer = -1
    for (const parentId of parentsOf.get(card.id) ?? []) {
      maxParentLayer = Math.max(maxParentLayer, layerOf.get(parentId) ?? -1)
    }
    layerOf.set(card.id, maxParentLayer + 1)
  }

  const maxLayer = Math.max(...layoutCards.map((card) => layerOf.get(card.id) ?? 0))
  const layers: GraphFlowNode[][] = Array.from({ length: maxLayer + 1 }, () => [])
  for (const card of layoutCards) layers[layerOf.get(card.id) ?? 0].push(card)
  for (const layer of layers) {
    layer.sort(
      (a, b) =>
        createdAtOf(a).localeCompare(createdAtOf(b)) || a.id.localeCompare(b.id),
    )
  }

  // X：按层向右延伸，层宽取该层最宽卡片
  const layerX: number[] = []
  const layerWidth: number[] = []
  for (let index = 0; index <= maxLayer; index += 1) {
    layerWidth[index] = Math.max(
      ...layers[index].map((card) => cardDimensions(card, size, collapsedHeight).width),
    )
  }
  const roots = layers[0]
  const baseX = roots.length > 0 ? Math.min(...roots.map((card) => card.position.x)) : 0
  const baseY = roots.length > 0 ? Math.min(...roots.map((card) => card.position.y)) : 0
  layerX[0] = baseX
  for (let index = 1; index <= maxLayer; index += 1) {
    layerX[index] = layerX[index - 1] + layerWidth[index - 1] + gap
  }

  /** 节点父节点的平均中心 y；无父节点时回落到当前坐标 */
  const parentCenterY = (card: GraphFlowNode): number => {
    const parents = parentsOf.get(card.id) ?? []
    if (parents.length === 0) return card.position.y
    let sum = 0
    let count = 0
    for (const parentId of parents) {
      const position = positions.get(parentId)
      const parent = byId.get(parentId)
      if (!position || !parent) continue
      const dims = cardDimensions(parent, size, collapsedHeight)
      sum += position.y + dims.height / 2
      count += 1
    }
    return count > 0 ? sum / count : card.position.y
  }

  /** 层内排序：同父兄弟中「整理到上方」的排在前面，其余按父节点重心 */
  const sortLayer = (layer: GraphFlowNode[]) => {
    layer.sort((a, b) => {
      const parentsA = parentsOf.get(a.id) ?? []
      const parentsB = parentsOf.get(b.id) ?? []
      const primaryA = parentsA[0] ?? ''
      const primaryB = parentsB[0] ?? ''
      if (primaryA === primaryB && primaryA) {
        if (a.data.node.branchAbove !== b.data.node.branchAbove) {
          return a.data.node.branchAbove ? -1 : 1
        }
      }
      return (
        parentCenterY(a) - parentCenterY(b) ||
        createdAtOf(a).localeCompare(createdAtOf(b)) ||
        a.id.localeCompare(b.id)
      )
    })
  }

  // 逐层堆叠：首层从最上方的根开始，后续层从父节点重心的最小值开始
  for (let index = 0; index <= maxLayer; index += 1) {
    if (index > 0) sortLayer(layers[index])
    const desired = layers[index].map((card) => {
      const dims = cardDimensions(card, size, collapsedHeight)
      return index === 0 ? baseY : parentCenterY(card) - dims.height / 2
    })
    let y = desired.length > 0 ? Math.min(...desired) : baseY
    layers[index].forEach((card, position) => {
      const dims = cardDimensions(card, size, collapsedHeight)
      // 重心法的初始位置决定堆叠起点，按顺序依次向下排开
      y = Math.max(y, desired[position])
      positions.set(card.id, { x: layerX[index], y })
      y += dims.height + gap
    })
  }

  // 再做两轮重心排序，让同层节点更贴近父节点，同时不破坏层与层的顺序
  for (let iteration = 0; iteration < 2; iteration += 1) {
    let changed = false
    for (let index = 1; index <= maxLayer; index += 1) {
      const before = layers[index].map((card) => card.id).join(',')
      sortLayer(layers[index])
      if (layers[index].map((card) => card.id).join(',') !== before) changed = true

      const desired = layers[index].map((card) => {
        const dims = cardDimensions(card, size, collapsedHeight)
        return parentCenterY(card) - dims.height / 2
      })
      let y = desired.length > 0 ? Math.min(...desired) : baseY
      layers[index].forEach((card, position) => {
        const dims = cardDimensions(card, size, collapsedHeight)
        y = Math.max(y, desired[position])
        positions.set(card.id, { x: layerX[index], y })
        y += dims.height + gap
      })
    }
    if (!changed) break
  }

  resolveOverlaps(positions, layoutCards, childrenOf, size, gap, fontScale, collapsedHeight)
  return positions
}
