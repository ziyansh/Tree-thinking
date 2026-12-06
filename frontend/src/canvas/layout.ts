import type { NoteLinkDTO } from '../api/types'
import type { GraphFlowNode } from '../store/graphStore'
import { GHOST_WIDTH, collectGhostUsage, ghostGroupHeight, showsGhostGroup } from './ghosts'

/** 节点 id → 左上角坐标；只包含聊天卡片，笔记不参与整理 */
export type LayoutPositions = Map<string, { x: number; y: number }>

/** 只保留聊天卡片：笔记卡片保持原位 */
function chatCardsOf(cards: GraphFlowNode[]): GraphFlowNode[] {
  return cards.filter((card) => card.data.node.nodeType === 'chat')
}

/** 布局矩形：聊天卡片或某张卡片右侧的 ghost 组 */
interface LayoutRect {
  id: string
  kind: 'card' | 'ghost'
  x: number
  y: number
  width: number
  height: number
}

/** 收集所有聊天卡片与 ghost 组的矩形，用于碰撞检查 */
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

    rects.push({
      id: card.id,
      kind: 'card',
      x: position.x,
      y: position.y,
      width: size.width,
      // 折叠卡片只占标题高度，自动整理不为其预留展开后的空间
      height: card.data.node.collapsed ? collapsedHeight : size.height,
    })

    // 猜你想问组从卡片右侧一个卡片间距处开始，纵向从卡片顶部向下堆叠
    const hasChildren = (childCount.get(card.id) ?? 0) > 0
    if (!showsGhostGroup(card.data.node, hasChildren)) continue
    rects.push({
      id: card.id,
      kind: 'ghost',
      x: position.x + size.width + gap,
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
  const newRect: LayoutRect = {
    id: newNodeId,
    kind: 'card',
    x: newNode.position.x,
    y: newNode.position.y,
    width: size.width,
    height: newNode.data.node.collapsed ? collapsedHeight : size.height,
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

/** 把节点及其整棵子树整体下推，保持子树内部相对位置不变 */
function pushSubtree(
  positions: LayoutPositions,
  cards: GraphFlowNode[],
  rootId: string,
  deltaY: number,
) {
  const ids = new Set<string>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const card of cards) {
      const parentId = card.data.node.parentId
      if (parentId && ids.has(parentId) && !ids.has(card.id)) {
        ids.add(card.id)
        changed = true
      }
    }
  }

  for (const id of ids) {
    const position = positions.get(id)
    if (position) positions.set(id, { x: position.x, y: position.y + deltaY })
  }
}

/**
 * 碰撞检查：同列矩形相交时把较低的那个（含整棵子树）整体下推一个卡片间距，
 * 重复直到任意卡片与卡片、卡片与 ghost 组之间都不相交。
 */
function resolveOverlaps(
  positions: LayoutPositions,
  cards: GraphFlowNode[],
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
        pushSubtree(positions, cards, lower.id, delta)
        pushed = true
        break
      }
    }

    if (!pushed) return
  }
}

/** 按父节点分组子卡片，并按创建时间升序（第一个为主干，其余为分支头） */
function childrenByParent(cards: GraphFlowNode[]): Map<string, GraphFlowNode[]> {
  const groups = new Map<string, GraphFlowNode[]>()
  for (const card of cards) {
    const parentId = card.data.node.parentId
    if (!parentId) continue
    const group = groups.get(parentId) ?? []
    group.push(card)
    groups.set(parentId, group)
  }
  groups.forEach((group) =>
    group.sort((a, b) =>
      (a.data.node.createdAt ?? '').localeCompare(b.data.node.createdAt ?? ''),
    ),
  )
  return groups
}

/**
 * 自动整理：两种连接方式共用「主干同线 + 分支头按 lane 堆叠」的规则。
 *
 * - 第一条未勾选「整理分支到上方」的子卡片为主干：放在父卡片正右方，与父卡片同一 y。
 * - 其余子卡片为分支头：
 *   - 勾选「整理分支到上方」的放在父卡片分支上方（负 lane，从近到远向上堆叠）；
 *   - 未勾选的按创建顺序向下堆叠；
 *   - 直接分支：落在父卡片同 x 列；共用母线：落在父卡片右侧下一列。
 * - 每行 lane 的高度取该行最高的卡片，折叠卡片只占标题高度。
 */
function lanePositions(
  cards: GraphFlowNode[],
  size: { width: number; height: number },
  connectionStyle: 'direct' | 'bus',
  gap: number,
  collapsedHeight: number,
): LayoutPositions {
  const positions: LayoutPositions = new Map()
  const root = cards.find((card) => card.data.node.parentId === null)
  if (!root) return positions

  const groups = childrenByParent(cards)
  const stepX = size.width + gap
  const baseX = root.position.x
  const baseY = root.position.y
  const heightOf = (card: GraphFlowNode) =>
    card.data.node.collapsed ? collapsedHeight : size.height

  const laneOf = new Map<string, number>()
  const xOf = new Map<string, number>()
  let minLane = 0
  let maxLane = 0

  /** 递归摆放子树：先放主干，再按勾选状态向上下分配 lane */
  const place = (card: GraphFlowNode, x: number, lane: number) => {
    laneOf.set(card.id, lane)
    xOf.set(card.id, x)

    const children = groups.get(card.id) ?? []
    // 第一条未勾选上方的子卡片作为主干，勾选的卡片让出主干位置
    const mainChild = children.find((child) => !child.data.node.branchAbove)
    if (mainChild) {
      place(mainChild, x + stepX, lane)
    }

    for (const child of children) {
      if (child === mainChild) continue
      const branchX = connectionStyle === 'direct' ? x : x + stepX
      if (child.data.node.branchAbove) {
        minLane -= 1
        place(child, branchX, minLane)
      } else {
        maxLane += 1
        place(child, branchX, maxLane)
      }
    }
  }

  place(root, baseX, 0)

  // 每个 lane 的实际高度取该行最高卡片（折叠卡片只按标题高度参与）
  const laneHeights = new Map<number, number>()
  for (const card of cards) {
    const lane = laneOf.get(card.id)
    if (lane === undefined) continue
    laneHeights.set(lane, Math.max(laneHeights.get(lane) ?? 0, heightOf(card)))
  }

  const laneY = new Map<number, number>()
  laneY.set(0, baseY)
  for (let lane = 1; lane <= maxLane; lane += 1) {
    const prevY = laneY.get(lane - 1) ?? baseY
    laneY.set(lane, prevY + (laneHeights.get(lane - 1) ?? size.height) + gap)
  }
  for (let lane = -1; lane >= minLane; lane -= 1) {
    const belowY = laneY.get(lane + 1) ?? baseY
    laneY.set(lane, belowY - (laneHeights.get(lane) ?? size.height) - gap)
  }

  for (const card of cards) {
    const lane = laneOf.get(card.id)
    const x = xOf.get(card.id)
    if (lane === undefined || x === undefined) continue
    positions.set(card.id, { x, y: laneY.get(lane) ?? baseY })
  }
  return positions
}

/**
 * 自动整理入口：按连接方式计算聊天卡片最终坐标。
 * 元卡片保持当前位置作为基准，笔记卡片不参与布局。
 */
export function computeAutoLayout(
  cards: GraphFlowNode[],
  size: { width: number; height: number },
  connectionStyle: 'direct' | 'bus',
  gap: number,
  fontScale = 1,
  collapsedHeight = size.height,
): LayoutPositions {
  const chatCards = chatCardsOf(cards)
  const positions = lanePositions(chatCards, size, connectionStyle, gap, collapsedHeight)
  resolveOverlaps(positions, chatCards, size, gap, fontScale, collapsedHeight)
  return positions
}

/**
 * 自动整理后让笔记跟随母卡片：
 * 收集笔记连接的全部回答卡片在布局前后的位移，取平均加到笔记原位，
 * 使笔记与母卡片作为整体平移；无连接或连接的回答未参与布局时保持原位。
 */
export function followNotesWithLinks(
  cards: GraphFlowNode[],
  links: NoteLinkDTO[],
  positions: LayoutPositions,
): void {
  /** 笔记 id → 连接的回答卡片 id 列表 */
  const answersByNote = new Map<string, string[]>()
  for (const link of links) {
    const list = answersByNote.get(link.noteNodeId) ?? []
    list.push(link.answerNodeId)
    answersByNote.set(link.noteNodeId, list)
  }

  for (const card of cards) {
    if (card.data.node.nodeType !== 'note') continue
    const answerIds = answersByNote.get(card.id)
    if (!answerIds || answerIds.length === 0) continue

    let sumX = 0
    let sumY = 0
    let count = 0
    for (const answerId of answerIds) {
      const answer = cards.find((item) => item.id === answerId)
      const target = positions.get(answerId)
      if (!answer || !target) continue
      sumX += target.x - answer.position.x
      sumY += target.y - answer.position.y
      count += 1
    }
    // 没有任何母卡片参与布局时不做移动
    if (count === 0) continue

    positions.set(card.id, {
      x: card.position.x + sumX / count,
      y: card.position.y + sumY / count,
    })
  }
}
