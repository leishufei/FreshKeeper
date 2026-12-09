let lockCount = 0;

/** 弹出全宽/全屏浮层时引用计数隐藏底部 TabBar */
export function acquireTabBarHide(): void {
  lockCount += 1;
  if (lockCount === 1 && typeof wx !== 'undefined' && typeof wx.hideTabBar === 'function') {
    wx.hideTabBar({
      animation: false,
      fail: () => undefined,
    });
  }
}

/** 浮层关闭或销毁时按引用计数恢复底部 TabBar */
export function releaseTabBarHide(): void {
  if (lockCount <= 0) return;
  lockCount -= 1;
  if (lockCount === 0 && typeof wx !== 'undefined' && typeof wx.showTabBar === 'function') {
    wx.showTabBar({
      animation: false,
      fail: () => undefined,
    });
  }
}
