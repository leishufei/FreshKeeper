import {
  openPrivacyContractSafe,
  PrivacyResolveFn,
  registerPrivacyPopup,
} from '../../services/privacy.service';
import { acquireTabBarHide, releaseTabBarHide } from '../../utils/tabbar';

interface PrivacyPopupExt {
  _unregister?: () => void;
  _pendingResolve?: PrivacyResolveFn | null;
  _locked?: boolean;
}

Component({
  options: {
    // 让 app.less 中的通用类（is-pressed / num / btn-* 等）在组件内生效
    addGlobalClass: true,
  },

  data: {
    visible: false,
  },

  observers: {
    visible(nextVisible: boolean) {
      const ext = this as unknown as PrivacyPopupExt;
      if (nextVisible && !ext._locked) {
        acquireTabBarHide();
        ext._locked = true;
      } else if (!nextVisible && ext._locked) {
        releaseTabBarHide();
        ext._locked = false;
      }
    },
  },

  lifetimes: {
    attached() {
      const ext = this as unknown as PrivacyPopupExt;
      ext._unregister = registerPrivacyPopup((resolve) => {
        ext._pendingResolve = resolve;
        this.setData({ visible: true });
      });
    },
    detached() {
      const ext = this as unknown as PrivacyPopupExt;
      if (ext._locked) {
        releaseTabBarHide();
        ext._locked = false;
      }
      if (ext._pendingResolve) {
        ext._pendingResolve({ event: 'disagree' });
        ext._pendingResolve = null;
      }
      if (ext._unregister) {
        ext._unregister();
        ext._unregister = undefined;
      }
    },
  },

  methods: {
    noop() {
      // prevent backdrop close
    },
    onOpenContract() {
      openPrivacyContractSafe();
    },
    onDisagree() {
      const ext = this as unknown as { _pendingResolve?: PrivacyResolveFn | null };
      if (ext._pendingResolve) {
        ext._pendingResolve({ event: 'disagree' });
        ext._pendingResolve = null;
      }
      this.setData({ visible: false });
      wx.showToast({ title: '未同意隐私指引，相关能力暂不可用', icon: 'none' });
    },
    onAgree() {
      const ext = this as unknown as { _pendingResolve?: PrivacyResolveFn | null };
      if (ext._pendingResolve) {
        ext._pendingResolve({ buttonId: 'fk-privacy-agree-btn', event: 'agree' });
        ext._pendingResolve = null;
      }
      this.setData({ visible: false });
    },
  },
});
