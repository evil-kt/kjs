/**
 * @param {number} page
 * @param {number} total
 * @returns {string}
 */
export function statusLabel(page, total) {
  if (page === 0) return "想读"
  return page === total ? "已读完" : "在读"
}
