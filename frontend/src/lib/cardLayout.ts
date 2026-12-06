/** 折叠卡片只保留一行标题：上下内边距 24px + 边框 2px + 标题行高（字号 + 2）× 1.4 */
export function collapsedCardHeight(cardFontSize: number): number {
  return Math.round(26 + (cardFontSize + 2) * 1.4)
}
