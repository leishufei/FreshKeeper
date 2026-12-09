export type PrivacyResolveFn = (result: {
  buttonId?: string;
  event: 'agree' | 'disagree';
}) => void;

type PrivacyListener = (resolve: PrivacyResolveFn) => void;

const listeners: PrivacyListener[] = [];
let initialized = false;

interface WxPrivacyExt {
  onNeedPrivacyAuthorization?: (
    cb: (resolve: PrivacyResolveFn, eventInfo?: { referrer?: string }) => void
  ) => void;
  openPrivacyContract?: (opts?: { fail?: () => void }) => void;
}

export function ensurePrivacyListener(): void {
  if (initialized || typeof wx === 'undefined') {
    return;
  }
  initialized = true;
  const wxExt = wx as unknown as WxPrivacyExt;
  if (typeof wxExt.onNeedPrivacyAuthorization === 'function') {
    wxExt.onNeedPrivacyAuthorization((resolve) => {
      const topListener = listeners[listeners.length - 1];
      if (topListener) {
        topListener(resolve);
      } else {
        resolve({ event: 'disagree' });
      }
    });
  }
}

export function registerPrivacyPopup(listener: PrivacyListener): () => void {
  ensurePrivacyListener();
  listeners.push(listener);
  return () => {
    const idx = listeners.lastIndexOf(listener);
    if (idx >= 0) {
      listeners.splice(idx, 1);
    }
  };
}

export function openPrivacyContractSafe(): void {
  if (typeof wx === 'undefined') return;
  const wxExt = wx as unknown as WxPrivacyExt;
  if (typeof wxExt.openPrivacyContract === 'function') {
    wxExt.openPrivacyContract({
      fail: () => {
        wx.showToast({ title: '请在小程序设置中查看隐私协议', icon: 'none' });
      },
    });
  } else {
    wx.showToast({ title: '当前基础库暂不支持打开协议页', icon: 'none' });
  }
}
