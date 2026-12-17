import {
  canItemTransferToFreezer,
  DEFAULT_LOCATIONS,
  FREEZER_EXTEND_OPTIONS,
  getCategoryName,
  getLocationName,
  getRecommendedFreezerExtendDays,
  resolveItemIconPath,
  resolveOpenedDays,
} from '../../constants/presets';
import { ExpiryHealthStatus, InventoryItem, StorageLocation } from '../../models/types';
import {
  deleteItem,
  getItemDetail,
  markItemOpened,
  moveItemLocation,
  transferItemToFreezer,
  updateItemStatus,
} from '../../services/item.service';
import { addShoppingItem } from '../../services/shopping.service';
import { getCurrentSpace, initUserProfile } from '../../services/space.service';
import { maybeAutoTopUpQuota } from '../../services/subscribe.service';
import {
  addDaysToYMD,
  computeEffectiveExpireDate,
  computeShelfLifeProgress,
  formatDateYMD,
  formatRemainingLong,
  getExpiryHealthStatus,
  getRemainingDays,
} from '../../utils/date';
import { parsePositiveInt } from '../../utils/validator';
import { tapFeedback } from '../../utils/feedback';
import { setPendingUndo, shortName } from '../../utils/undo';
import { takeItemPeek } from '../../utils/item-peek';

Page({
  data: {
    itemId: '',
    item: null as InventoryItem | null,
    locations: DEFAULT_LOCATIONS as StorageLocation[],
    locationIndex: 0,
    locationName: '',
    categoryName: '',
    iconPath: '/assets/icons/daily.png',
    ownerLabel: '',
    canFreeze: false,
    freezerExtendOptions: FREEZER_EXTEND_OPTIONS,
    freezerExtendDays: 60,
    remainingDays: 0,
    healthStatus: 'fresh' as ExpiryHealthStatus,
    remindStartDate: '',
    openedMMDD: '',
    openedDays: 3,
    openedDaysText: '3',
    openPreviewDate: '',
    addShop: false,
    remainingLabel: '',
    lifeProgress: 100,
    resolvedDateText: '',
    subscribeQuota: 0,
    showOpenModal: false,
    showFreezeModal: false,
    busy: false,
  },

  onLoad(query: Record<string, string | undefined>) {
    const itemId = query.id || '';
    // 列表里已经有这件物品的数据：先直接显示，不等骨架，云端结果回来再刷新
    const peek = takeItemPeek(itemId);
    if (peek) {
      const openid = getApp<IAppOption>().globalData.openid || '';
      this.setData({ itemId, ...this.buildDetailView(peek.item, peek.locations, peek.spaceType, openid) });
      return;
    }
    this.setData({ itemId });
  },

  onShow() {
    if (this.data.itemId) {
      this.loadDetail();
    }
  },

  computeOpenPreview(item: InventoryItem, daysText: string): string {
    const fallback = resolveOpenedDays(item);
    const days = parsePositiveInt(daysText, fallback);
    return computeEffectiveExpireDate({
      expireDate: item.expireDate,
      isOpened: true,
      openedDate: formatDateYMD(),
      openedShelfLifeDays: days,
    });
  },

  /** 由物品数据推导出详情页要显示的全部字段（先显示的预览和云端结果共用） */
  buildDetailView(item: InventoryItem, locations: StorageLocation[], spaceType: string | undefined, openid: string) {
    const locationIndex = Math.max(
      0,
      locations.findIndex((l) => l.id === item.locationId)
    );
    const remainingDays = getRemainingDays(item.effectiveExpireDate);
    const healthStatus = getExpiryHealthStatus(remainingDays, item.remindDaysBefore);
    const remindStartDate = addDaysToYMD(
      item.effectiveExpireDate,
      -Math.max(0, item.remindDaysBefore)
    );
    const iconPath = item.imageFileId
      ? item.imageFileId
      : resolveItemIconPath({ iconKey: item.iconKey, iconPicked: item.iconPicked, name: item.name, categoryId: item.categoryId });

    let ownerLabel = '';
    if (spaceType === 'shared') {
      ownerLabel =
        item.ownership === 'public'
          ? '公用'
          : !openid || (item.ownerOpenid || item.createdBy) === openid
          ? '我的'
          : `@${item.ownerName || '成员'}`;
    }

    const resolvedTs = item.resolvedAt || item.updatedAt || 0;
    const resolvedDateText = resolvedTs ? formatDateYMD(new Date(resolvedTs)) : '';
    const freezerExtendDays = getRecommendedFreezerExtendDays(item);
    const openedDays = resolveOpenedDays(item);
    const openedDaysText = String(openedDays);
    const openedMMDD = item.openedDate ? item.openedDate.slice(5) : '';

    return {
      item,
      locations,
      locationIndex,
      locationName: getLocationName(item.locationId, locations),
      categoryName: getCategoryName(item.categoryId),
      iconPath,
      ownerLabel,
      canFreeze: canItemTransferToFreezer(item, locations),
      freezerExtendDays,
      remainingDays,
      healthStatus,
      remainingLabel: formatRemainingLong(remainingDays, item.remindDaysBefore).label,
      lifeProgress: computeShelfLifeProgress(item.purchaseDate, item.effectiveExpireDate),
      remindStartDate,
      openedMMDD,
      openedDays,
      openedDaysText,
      openPreviewDate: this.computeOpenPreview(item, openedDaysText),
      resolvedDateText,
    };
  },

  async loadDetail() {
    try {
      const [{ item }, profile] = await Promise.all([
        getItemDetail(this.data.itemId),
        initUserProfile(),
      ]);
      const spaceRes = await getCurrentSpace(item.spaceId);
      const locations = spaceRes.space.locations || DEFAULT_LOCATIONS;
      this.setData({
        ...this.buildDetailView(item, locations, spaceRes.space.spaceType, profile.user.openid),
        subscribeQuota: profile.user.subscribeQuota,
      });
    } catch {
      wx.showToast({ title: '物品不存在或已删除', icon: 'none' });
    }
  },

  onToggleAddShop() {
    this.setData({ addShop: !this.data.addShop });
  },

  onPreviewPhoto() {
    const url = this.data.item?.imageFileId;
    if (!url) return;
    wx.previewImage({
      current: url,
      urls: [url],
    });
  },

  onOpenOpenedModal() {
    const item = this.data.item;
    if (!item) return;
    const openedDays = resolveOpenedDays(item);
    const openedDaysText = String(openedDays);
    this.setData({
      showOpenModal: true,
      openedDays,
      openedDaysText,
      openPreviewDate: this.computeOpenPreview(item, openedDaysText),
    });
  },

  onCloseOpenedModal() {
    this.setData({ showOpenModal: false });
  },

  onOpenFreezeModal() {
    this.setData({ showFreezeModal: true });
  },

  onCloseFreezeModal() {
    this.setData({ showFreezeModal: false });
  },

  onOpenedDaysInput(e: WechatMiniprogram.Input) {
    const text = e.detail.value;
    const item = this.data.item;
    this.setData({
      openedDaysText: text,
      openPreviewDate: item ? this.computeOpenPreview(item, text) : this.data.openPreviewDate,
    });
  },

  onOpenedDaysBlur() {
    const item = this.data.item;
    const fallback = item ? resolveOpenedDays(item) : 3;
    const days = parsePositiveInt(this.data.openedDaysText, fallback);
    const daysText = String(days);
    this.setData({
      openedDays: days,
      openedDaysText: daysText,
      openPreviewDate: item ? this.computeOpenPreview(item, daysText) : this.data.openPreviewDate,
    });
  },

  onSelectFreezerDays(e: WechatMiniprogram.BaseEvent) {
    const days = Number(e.currentTarget.dataset.days || 60);
    this.setData({ freezerExtendDays: days });
  },

  async onLocationPickerChange(e: WechatMiniprogram.PickerChange) {
    const idx = Number(e.detail.value);
    const loc = this.data.locations[idx];
    if (!this.data.item || !loc || loc.id === this.data.item.locationId || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await moveItemLocation(this.data.itemId, loc.id);
      wx.showToast({
        title: `已移至「${loc.name}」`,
        icon: 'none',
      });
      this.loadDetail();
    } catch (err) {
      const message = err instanceof Error ? err.message : '移动失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onAdjustQty(e: WechatMiniprogram.BaseEvent) {
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const item = this.data.item;
    if (!item || item.status !== 'active' || !delta || this.data.busy) return;

    if (delta < 0 && item.quantity <= 1) {
      wx.showModal({
        title: '这是最后 1 份',
        content: '标记为已用完？',
        confirmText: '已用完',
        confirmColor: '#059669',
        success: (res) => {
          if (res.confirm) {
            this.onConsume();
          }
        },
      });
      return;
    }

    this.setData({ busy: true });
    try {
      await updateItemStatus({ itemId: this.data.itemId, deltaQuantity: delta });
      if (delta < 0) {
        const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
        if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });
      }
      this.loadDetail();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onGoEdit() {
    wx.navigateTo({ url: `/pages/item-editor/index?id=${this.data.itemId}` });
  },

  async onToggleOpened() {
    const item = this.data.item;
    if (!item || item.status !== 'active' || this.data.busy) return;
    const days = parsePositiveInt(this.data.openedDaysText, resolveOpenedDays(item));
    this.setData({ busy: true });
    try {
      const res = await markItemOpened({
        itemId: this.data.itemId,
        isOpened: !item.isOpened,
        openedDate: formatDateYMD(),
        openedShelfLifeDays: days,
      });
      this.setData({ showOpenModal: false });
      let tip = '已恢复未开封效期';
      if (!item.isOpened) {
        tip =
          res.item.effectiveExpireDate === item.expireDate
            ? '已标记开封（到期日不变）'
            : `已开封，到期日改为 ${res.item.effectiveExpireDate}`;
      }
      wx.showToast({ title: tip, icon: 'none' });
      this.loadDetail();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onTransferFreezer() {
    if (!this.data.item || this.data.busy) return;
    const extendDays = this.data.freezerExtendDays || 60;
    this.setData({ busy: true });
    try {
      await transferItemToFreezer({ itemId: this.data.itemId, extendDays });
      const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
      if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });
      this.setData({ showFreezeModal: false });
      wx.showToast({ title: `已移入冷冻 (+${extendDays}天)`, icon: 'none' });
      this.loadDetail();
    } catch (err) {
      const message = err instanceof Error ? err.message : '转冷冻失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onConsume() {
    if (this.data.busy) return;
    const addShop = this.data.addShop;
    this.setData({ busy: true });
    try {
      const res = await updateItemStatus({
        itemId: this.data.itemId,
        status: 'consumed',
        addToShoppingList: addShop,
      });
      const restocked = Boolean(res && res.autoRestocked);
      const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
      if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });
      tapFeedback();
      // 返回首页后弹出撤销条，误点可以一键恢复
      if (this.data.item) {
        const name = shortName(this.data.item.name);
        setPendingUndo(
          this.data.item,
          addShop
            ? `已用完「${name}」并加入待购`
            : restocked
            ? `已用完「${name}」· 常备品已加入待购`
            : `已用完「${name}」· 又少浪费 1 件`,
          !addShop && !restocked
        );
      }
      wx.showToast({
        title: addShop || restocked ? '已用完并加入待购' : '已用完',
        icon: 'none',
      });
      setTimeout(() => wx.navigateBack(), 450);
    } catch (err) {
      this.setData({ busy: false });
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onDiscard() {
    const item = this.data.item;
    if (!item || this.data.busy) return;
    wx.showModal({
      title: `确认丢弃「${item.name}」？`,
      content: '将计入本月浪费统计',
      confirmText: '丢弃',
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          await updateItemStatus({ itemId: this.data.itemId, status: 'discarded' });
          setPendingUndo(item, `已丢弃「${shortName(item.name)}」`, false);
          wx.showToast({ title: '已计入本月过期损耗', icon: 'none' });
          setTimeout(() => wx.navigateBack(), 450);
        } catch (err) {
          this.setData({ busy: false });
          const message = err instanceof Error ? err.message : '操作失败';
          wx.showToast({ title: message, icon: 'none' });
        }
      },
    });
  },

  async onRestoreActive() {
    if (!this.data.item || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await updateItemStatus({ itemId: this.data.itemId, status: 'active' });
      wx.showToast({ title: '已恢复为在库状态', icon: 'none' });
      this.loadDetail();
    } catch (err) {
      const message = err instanceof Error ? err.message : '恢复失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onAddToShoppingFromArchive() {
    const item = this.data.item;
    if (!item || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await addShoppingItem({
        spaceId: item.spaceId,
        name: item.name,
        categoryId: item.categoryId,
        defaultLocationId: item.locationId,
        quantity: Math.max(1, item.quantity || 1),
        unit: item.unit || '份',
        shelfLifeDays: item.shelfLifeDays || 7,
        sourceItemId: item._id || null,
      });
      wx.showToast({
        title: res.merged ? '已在清单中，数量 +1' : '已加入待购清单',
        icon: 'none',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加入失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onDeleteItem() {
    if (this.data.busy) return;
    wx.showModal({
      title: '删除记录',
      content: '确认彻底删除该物品记录？',
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          await deleteItem(this.data.itemId);
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => wx.navigateBack(), 400);
        } catch (err) {
          this.setData({ busy: false });
          const message = err instanceof Error ? err.message : '删除失败';
          wx.showToast({ title: message, icon: 'none' });
        }
      },
    });
  },
});
