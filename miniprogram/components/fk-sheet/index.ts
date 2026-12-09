import { acquireTabBarHide, releaseTabBarHide } from '../../utils/tabbar';

interface SheetInstanceExt {
  _locked?: boolean;
  _leaveTimer?: ReturnType<typeof setTimeout> | null;
}

/** 与 index.less 中 fkDown / fkMaskOut 动画时长保持一致 */
const LEAVE_MS = 180;

Component({
  options: {
    multipleSlots: true,
    styleIsolation: 'apply-shared',
  },

  properties: {
    show: {
      type: Boolean,
      value: false,
    },
    title: {
      type: String,
      value: '',
    },
    subtitle: {
      type: String,
      value: '',
    },
    hasFooter: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    // rendered 控制节点是否存在；leaving 用于播放收起动画，避免面板「瞬间消失」
    rendered: false,
    leaving: false,
  },

  observers: {
    show(nextShow: boolean) {
      const ext = this as unknown as SheetInstanceExt;
      if (ext._leaveTimer) {
        clearTimeout(ext._leaveTimer);
        ext._leaveTimer = null;
      }
      if (nextShow) {
        if (!ext._locked) {
          acquireTabBarHide();
          ext._locked = true;
        }
        this.setData({ rendered: true, leaving: false });
        return;
      }
      // 关闭时立即恢复原生 tabBar：若延迟到动画结束，关闭后紧接 navigateTo 的场景
      // （如「详情与编辑」）会在非 tab 页调用 showTabBar 而失败，返回后 tabBar 消失
      if (ext._locked) {
        releaseTabBarHide();
        ext._locked = false;
      }
      if (!this.data.rendered) return;
      this.setData({ leaving: true });
      ext._leaveTimer = setTimeout(() => {
        ext._leaveTimer = null;
        this.setData({ rendered: false, leaving: false });
      }, LEAVE_MS);
    },
  },

  lifetimes: {
    detached() {
      const ext = this as unknown as SheetInstanceExt;
      if (ext._leaveTimer) {
        clearTimeout(ext._leaveTimer);
        ext._leaveTimer = null;
      }
      if (ext._locked) {
        releaseTabBarHide();
        ext._locked = false;
      }
    },
  },

  methods: {
    onClose() {
      this.triggerEvent('close');
    },
    noop() {
      // prevent scroll penetration on mask/header/footer
    },
  },
});
