/** 折叠卡片最多保留两行标题：上下内边距 26px + 行高（字号 + 2）× 1.4 × 行数 */
export function collapsedCardHeight(cardFontSize: number, lines = 2): number {
  const lineHeight = (cardFontSize + 2) * 1.4
  return Math.round(26 + lineHeight * Math.max(1, lines))
}
