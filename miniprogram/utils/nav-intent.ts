/**
 * 页面之间的一次性跳转意图。
 * 录入页顶部切到「买菜速录」时返回首页，首页 onShow 取到后直接打开速录抽屉。
 */
let pendingBatchOpen = false;

export function setPendingBatchOpen(): void {
  pendingBatchOpen = true;
}

export function takePendingBatchOpen(): boolean {
  const v = pendingBatchOpen;
  pendingBatchOpen = false;
  return v;
}
