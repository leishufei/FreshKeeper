/**
 * 左滑操作行：向左滑出「用完 / 丢弃」两个快捷按钮。
 * - 只在横向位移明显大于纵向位移时才接管手势，不影响页面上下滚动
 * - 展开状态下点内容区只会收起，不会误触打开详情
 */
const ACTION_WIDTH_RPX = 256;

interface SwipeExt {
  _startX: number;
  _startY: number;
  _baseOffset: number;
  _locked: 'none' | 'x' | 'y';
  _maxPx: number;
}

Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    rowId: { type: String, value: '' },
    disabled: { type: Boolean, value: false },
    /** 为 true 时自动左滑露出按钮再收回一次，教用户「这里可以左滑」 */
    hint: { type: Boolean, value: false },
  },

  observers: {
    hint(on: boolean) {
      if (!on) return;
      const ext = this as unknown as SwipeExt;
      const peek = Math.round((ext._maxPx || 128) * 0.75);
      this.setData({ offset: -peek, dragging: false });
      setTimeout(() => {
        if (this.data.offset === -peek) this.setData({ offset: 0 });
      }, 900);
    },
  },

  data: {
    offset: 0,
    dragging: false,
  },

  lifetimes: {
    attached() {
      const ext = this as unknown as SwipeExt;
      let width = 375;
      try {
        width = wx.getWindowInfo().windowWidth || 375;
      } catch (err) {
        console.warn('读取窗口宽度失败', err);
      }
      ext._maxPx = Math.round((ACTION_WIDTH_RPX * width) / 750);
      ext._locked = 'none';
    },
  },

  methods: {
    onTouchStart(e: WechatMiniprogram.TouchEvent) {
      if (this.data.disabled) return;
      const ext = this as unknown as SwipeExt;
      const t = e.touches[0];
      ext._startX = t.clientX;
      ext._startY = t.clientY;
      ext._baseOffset = this.data.offset;
      ext._locked = 'none';
    },

    onTouchMove(e: WechatMiniprogram.TouchEvent) {
      if (this.data.disabled) return;
      const ext = this as unknown as SwipeExt;
      const t = e.touches[0];
      const dx = t.clientX - ext._startX;
      const dy = t.clientY - ext._startY;
      if (ext._locked === 'none') {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        ext._locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      }
      if (ext._locked !== 'x') return;
      const next = Math.max(-ext._maxPx, Math.min(0, ext._baseOffset + dx));
      this.setData({ offset: next, dragging: true });
    },

    onTouchEnd() {
      const ext = this as unknown as SwipeExt;
      if (ext._locked !== 'x') {
        ext._locked = 'none';
        return;
      }
      ext._locked = 'none';
      const open = this.data.offset < -ext._maxPx / 3;
      this.setData({ offset: open ? -ext._maxPx : 0, dragging: false });
    },

    close() {
      this.setData({ offset: 0, dragging: false });
    },

    onTapContent() {
      if (this.data.offset !== 0) {
        this.close();
        return;
      }
      this.triggerEvent('tapcontent', { rowId: this.data.rowId });
    },

    onTapAction(e: WechatMiniprogram.BaseEvent) {
      const action = String(e.currentTarget.dataset.action || '');
      this.close();
      this.triggerEvent('action', { rowId: this.data.rowId, action });
    },
  },
});
