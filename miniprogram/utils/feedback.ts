/**
 * 轻触觉反馈：用于「已用完」「勾选待购」等完成类操作，对标主流 App 的完成确认手感。
 * 不支持的设备静默忽略。
 */
export function tapFeedback(): void {
  try {
    wx.vibrateShort({
      type: 'light',
      fail: () => {
        // 设备不支持或用户关闭了振动，忽略
      },
    });
  } catch (_err) {
    // 低版本基础库无该能力，忽略
  }
}
