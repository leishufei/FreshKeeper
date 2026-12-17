import {
  DEFAULT_CATEGORIES,
  DEFAULT_LOCATIONS,
  findPresetByName,
  FRESH_FOOD_PRESETS,
  getPresetsForTray,
  QUICK_DURATION_OPTIONS,
  REMIND_DAY_OPTIONS,
  resolveItemIconPath,
  resolvePresetLocationId,
  resolveRemindOptionIndex,
  UNIT_OPTIONS,
} from '../../constants/presets';
import { groupItemIconsByCategory, inferCategoryByName, isKnownItemIcon } from '../../constants/icons';
import { parseDatesFromText } from '../../utils/parse';
import { FreshPreset, InventoryItem, ItemOwnership, StorageLocation } from '../../models/types';
import { lookupBarcode, saveBarcodeCache } from '../../services/barcode.service';
import { ENABLE_OCR } from '../../constants/config';
import { isCloudReady, isUnsafeTextError } from '../../services/cloud';
import { createItem, getItemDetail, recognizeTextFromImage, updateItem } from '../../services/item.service';
import { getCurrentSpace, initUserProfile } from '../../services/space.service';
import { requestAndAccumulateSubscribeQuota } from '../../services/subscribe.service';
import {
  addDaysToYMD,
  computeEffectiveExpireDate,
  computeNextRemindTimestamp,
  daysBetweenYMD,
  formatDateYMD,
  parseYMDToTimestamp,
} from '../../utils/date';
import { deleteCloudFileSafe, persistLocalImage } from '../../utils/media';
import { parsePositiveInt } from '../../utils/validator';
import { setPendingBatchOpen } from '../../utils/nav-intent';

Page({
  data: {
    editingItemId: '',
    currentNickName: '新鲜主理人',
    spaceId: '',
    spaceName: '',
    /** 空间和收纳格加载完之前不能保存、不能点速录，防止存进错误的空间 */
    ready: false,
    /** 从首页「+ 录入」进来：顶部显示「逐件录入 / 买菜速录」切换 */
    fromDashboard: false,
    spaceType: 'family' as 'family' | 'shared' | 'personal',
    presets: FRESH_FOOD_PRESETS as FreshPreset[],
    durationOptions: QUICK_DURATION_OPTIONS,
    activePresetId: '',
    locations: DEFAULT_LOCATIONS as StorageLocation[],
    categories: DEFAULT_CATEGORIES,
    units: UNIT_OPTIONS,
    remindOptions: REMIND_DAY_OPTIONS.map((d) => (d === 0 ? '到期当天' : `提前 ${d} 天`)),
    name: '',
    categoryIndex: 0,
    locationIndex: 0,
    quantity: 1,
    unitIndex: 0,
    purchaseDate: formatDateYMD(),
    shelfLifeDays: 3,
    shelfLifeText: '3',
    expireDate: addDaysToYMD(formatDateYMD(), 3),
    remindIndex: 1,
    remindDaysBefore: 1,
    isOpened: false,
    openedDate: formatDateYMD(),
    openedShelfLifeDays: 3,
    openedShelfLifeText: '3',
    effectiveExpireDate: addDaysToYMD(formatDateYMD(), 3),
    expireHint: '',
    nameError: false,
    expireHintType: '' as '' | 'expired' | 'today',
    ownership: 'public' as ItemOwnership,
    iconKey: '',
    /** 用户手动挑过图标：之后改名也不再自动换图标 */
    iconPicked: false,
    iconPreview: '/assets/icons/box.svg',
    autoIconPath: '/assets/icons/box.svg',
    showIconPicker: false,
    iconGroups: [] as ReturnType<typeof groupItemIconsByCategory>,
    nameFocus: false,
    canOcr: false,
    expireDaysText: '',
    moreSummary: '',
    priceText: '',
    isStaple: false,
    restockAt: 1,
    savedCount: 0,
    barcode: '',
    imageFileId: '',
    initialImageFileId: '',
    uploadedTempCloudFileId: '',
    notes: '',
    showMoreOptions: false,
    saving: false,
  },

  _saved: false,
  _leaveGuardOn: false,
  /** 用户手动改过分类后，输入名称不再自动推断分类 */
  _categoryTouched: false,

  async onLoad(query: Record<string, string | undefined>) {
    try {
      const app = getApp<IAppOption>();
      const profile = await initUserProfile();
      app.globalData.openid = profile.user.openid;
      const currentNickName = profile.user.nickName || '新鲜主理人';

      let existingItem: InventoryItem | null = null;
      if (query.id) {
        wx.setNavigationBarTitle({ title: '编辑物品' });
        const detailRes = await getItemDetail(query.id);
        existingItem = detailRes.item;
        if (existingItem && existingItem.status !== 'active') {
          wx.showToast({ title: '已归档物品请先恢复在库', icon: 'none' });
          setTimeout(() => wx.navigateBack(), 600);
          return;
        }
      }

      // 首页当前空间优先：profile 可能是缓存，切过空间后它的 space 会落后一拍
      const targetSpaceId =
        existingItem?.spaceId || app.globalData.currentSpaceId || profile.space._id || '';
      if (!existingItem) {
        app.globalData.currentSpaceId = targetSpaceId;
      }

      const spaceRes = await getCurrentSpace(targetSpaceId);
      const space = spaceRes.space;
      const locations = space.locations || DEFAULT_LOCATIONS;
      const spaceType = space.spaceType || 'family';
      const defaultOwnership: ItemOwnership = spaceType === 'shared' ? 'personal' : 'public';

      let locationIndex = 0;
      if (query.locationId) {
        const idx = locations.findIndex((l) => l.id === decodeURIComponent(query.locationId || ''));
        if (idx >= 0) locationIndex = idx;
      }

      const presets = getPresetsForTray(locations[locationIndex], space.templateId);

      this.setData({
        canOcr: ENABLE_OCR && isCloudReady(),
        currentNickName,
        spaceId: space._id || targetSpaceId,
        spaceName: space.name,
        spaceType,
        locations,
        locationIndex,
        presets,
        ownership: defaultOwnership,
        ready: true,
        fromDashboard: query.from === 'dashboard' && !query.id,
      });

      if (existingItem) {
        this.applyExistingItem(existingItem, locations);
        return;
      }
      this.refreshDerived();

      const initPatch: Record<string, unknown> = {};
      if (query.barcode) {
        initPatch.barcode = decodeURIComponent(query.barcode);
      }
      if (query.name) {
        initPatch.name = decodeURIComponent(query.name);
      }
      if (query.qty) {
        initPatch.quantity = parsePositiveInt(decodeURIComponent(query.qty), 1, 999);
      }
      if (query.unit) {
        const decodedUnit = decodeURIComponent(query.unit);
        const uIdx = UNIT_OPTIONS.indexOf(decodedUnit);
        if (uIdx >= 0) initPatch.unitIndex = uIdx;
      }
      if (query.categoryId) {
        const decodedCat = decodeURIComponent(query.categoryId);
        const cIdx = DEFAULT_CATEGORIES.findIndex((c) => c.id === decodedCat);
        if (cIdx >= 0) {
          initPatch.categoryIndex = cIdx;
          this._categoryTouched = decodedCat !== 'daily';
        }
      }
      if (query.iconKey) {
        initPatch.iconKey = decodeURIComponent(query.iconKey);
      }
      if (query.days) {
        const days = parsePositiveInt(decodeURIComponent(query.days), 7);
        const expireDate = addDaysToYMD(this.data.purchaseDate, days);
        initPatch.shelfLifeDays = days;
        initPatch.shelfLifeText = String(days);
        initPatch.expireDate = expireDate;
      }

      if (Object.keys(initPatch).length > 0) {
        this.setData(initPatch, () => this.recomputeEffectiveDate());
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '未能初始化录入页';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onUnload() {
    if (
      !this._saved &&
      this.data.uploadedTempCloudFileId &&
      this.data.uploadedTempCloudFileId !== this.data.initialImageFileId
    ) {
      deleteCloudFileSafe(this.data.uploadedTempCloudFileId);
    }
  },

  onToggleMoreOptions() {
    this.setData({ showMoreOptions: !this.data.showMoreOptions });
  },

  /** 图标预览、「更多信息」摘要、到期还有几天：这些都由表单字段推导 */
  refreshDerived() {
    const category = this.data.categories[this.data.categoryIndex] || this.data.categories[0];
    const iconPreview = resolveItemIconPath({
      iconKey: this.data.iconKey,
      iconPicked: this.data.iconPicked,
      name: this.data.name,
      categoryId: category.id,
    });
    const autoIconPath = resolveItemIconPath({ name: this.data.name, categoryId: category.id });
    const unit = this.data.units[this.data.unitIndex] || '份';
    const parts = [`${this.data.quantity}${unit}`, category.name, `${this.data.remindOptions[this.data.remindIndex]}提醒`];
    if (this.data.priceText) parts.push(`¥${this.data.priceText}`);
    if (this.data.isStaple) parts.push('常备');
    if (this.data.isOpened) parts.push('已开封');
    const left = daysBetweenYMD(formatDateYMD(), this.data.effectiveExpireDate);
    const expireDaysText = left > 0 ? `${left} 天后到期` : left === 0 ? '今天到期' : `已过期 ${-left} 天`;
    this.setData({ iconPreview, autoIconPath, moreSummary: parts.join(' · '), expireDaysText });
    this.syncLeaveGuard();
  },

  /** 新增时填了名称还没保存，按返回先确认，免得白填 */
  syncLeaveGuard() {
    const dirty = !this.data.editingItemId && !this._saved && this.data.name.trim() !== '';
    if (dirty === this._leaveGuardOn) return;
    this._leaveGuardOn = dirty;
    try {
      if (dirty) wx.enableAlertBeforeUnload({ message: '填的内容还没保存，确定离开吗？' });
      else wx.disableAlertBeforeUnload();
    } catch (err) {
      // 低版本基础库没有这个接口，不拦也能用
      console.warn('返回确认不可用', err);
    }
  },

  /** 顶部切到「买菜速录」：回首页并直接打开速录抽屉 */
  onSwitchToBatch() {
    // 主动切走不算误返回，先关掉返回确认
    if (this._leaveGuardOn) {
      this._leaveGuardOn = false;
      try {
        wx.disableAlertBeforeUnload();
      } catch (err) {
        console.warn('关闭返回确认失败', err);
      }
    }
    setPendingBatchOpen();
    wx.navigateBack();
  },

  // ---------- 图标选择 ----------
  onOpenIconPicker() {
    const patch: Record<string, unknown> = { showIconPicker: true };
    if (this.data.iconGroups.length === 0) patch.iconGroups = groupItemIconsByCategory(DEFAULT_CATEGORIES);
    this.setData(patch);
  },

  onCloseIconPicker() {
    this.setData({ showIconPicker: false });
  },

  onPickIcon(e: WechatMiniprogram.BaseEvent) {
    const key = String(e.currentTarget.dataset.key || '');
    if (!isKnownItemIcon(key)) return;
    this.setData({ iconKey: key, iconPicked: true, showIconPicker: false }, () => this.refreshDerived());
  },

  onPickAutoIcon() {
    this.setData({ iconPicked: false, iconKey: '', showIconPicker: false }, () => this.refreshDerived());
  },

  // ---------- 价格 / 常备品 ----------
  onPriceInput(e: WechatMiniprogram.Input) {
    const raw = String(e.detail.value || '').replace(/[^\d.]/g, '');
    const [int, dec] = raw.split('.');
    const priceText = dec !== undefined ? `${int.slice(0, 6)}.${dec.slice(0, 2)}` : int.slice(0, 6);
    this.setData({ priceText }, () => this.refreshDerived());
    return priceText;
  },

  onStapleChange(e: WechatMiniprogram.SwitchChange) {
    this.setData({ isStaple: Boolean(e.detail.value) }, () => this.refreshDerived());
  },

  onDecRestock() {
    this.setData({ restockAt: Math.max(0, this.data.restockAt - 1) });
  },

  onIncRestock() {
    this.setData({ restockAt: Math.min(99, this.data.restockAt + 1) });
  },

  // ---------- 拍照识别日期（云端模式） ----------
  async onOcrDate() {
    if (!this.data.canOcr) return;
    let tempPath = '';
    try {
      const media = await wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['camera', 'album'] });
      tempPath = media.tempFiles[0]?.tempFilePath || '';
    } catch {
      return;
    }
    if (!tempPath) return;
    wx.showLoading({ title: '识别中', mask: true });
    try {
      let uploadPath = tempPath;
      try {
        const compressed = await wx.compressImage({ src: tempPath, quality: 70 });
        if (compressed.tempFilePath) uploadPath = compressed.tempFilePath;
      } catch {
        // 模拟器不支持压缩时用原图
      }
      const uploaded = await wx.cloud.uploadFile({ cloudPath: `ocr/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`, filePath: uploadPath });
      const res = await recognizeTextFromImage(uploaded.fileID);
      const parsed = parseDatesFromText(res.text, formatDateYMD());
      wx.hideLoading();
      if (!parsed.expireDate && !parsed.produceDate) {
        wx.showToast({ title: '没认出日期，请手动选择', icon: 'none' });
        return;
      }
      const patch: Record<string, unknown> = {};
      const purchaseDate = parsed.produceDate || this.data.purchaseDate;
      patch.purchaseDate = purchaseDate;
      if (parsed.expireDate) {
        patch.expireDate = parsed.expireDate;
        const days = Math.max(1, daysBetweenYMD(purchaseDate, parsed.expireDate));
        patch.shelfLifeDays = days;
        patch.shelfLifeText = String(days);
      } else if (parsed.shelfLifeDays) {
        patch.shelfLifeDays = parsed.shelfLifeDays;
        patch.shelfLifeText = String(parsed.shelfLifeDays);
        patch.expireDate = addDaysToYMD(purchaseDate, parsed.shelfLifeDays);
      }
      this.setData(patch, () => this.recomputeEffectiveDate());
      const tip = parsed.expireDate ? `识别到期日 ${parsed.expireDate}` : `识别生产日 ${parsed.produceDate}，请确认保质期`;
      wx.showToast({ title: tip, icon: 'none' });
    } catch (err) {
      wx.hideLoading();
      const message = err instanceof Error ? err.message : '识别失败，请手动选择';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  applyExistingItem(item: InventoryItem, locations: StorageLocation[]) {
    const locationIndex = Math.max(
      0,
      locations.findIndex((l) => l.id === item.locationId)
    );
    const categoryIndex = Math.max(
      0,
      DEFAULT_CATEGORIES.findIndex((c) => c.id === item.categoryId)
    );
    const unitIndex = Math.max(0, UNIT_OPTIONS.indexOf(item.unit));
    const remindIndex = resolveRemindOptionIndex(item.remindDaysBefore);
    const hasExtra = Boolean(
      item.imageFileId || item.notes || item.remindDaysBefore !== 1 || item.isOpened || item.price || item.isStaple
    );
    this._categoryTouched = true;
    const openedDays = item.openedShelfLifeDays || 3;

    this.setData(
      {
        editingItemId: item._id || '',
        name: item.name,
        locationIndex,
        categoryIndex,
        quantity: item.quantity,
        unitIndex,
        purchaseDate: item.purchaseDate,
        shelfLifeDays: item.shelfLifeDays,
        shelfLifeText: String(item.shelfLifeDays),
        expireDate: item.expireDate,
        remindDaysBefore: item.remindDaysBefore,
        remindIndex,
        isOpened: item.isOpened,
        openedDate: item.openedDate || formatDateYMD(),
        openedShelfLifeDays: openedDays,
        openedShelfLifeText: String(openedDays),
        effectiveExpireDate: item.effectiveExpireDate,
        ownership: item.ownership || 'public',
        iconKey: item.iconKey || '',
        iconPicked: Boolean(item.iconPicked),
        priceText: typeof item.price === 'number' ? String(item.price) : '',
        isStaple: Boolean(item.isStaple),
        restockAt: typeof item.restockAt === 'number' ? item.restockAt : 1,
        barcode: item.barcode || '',
        imageFileId: item.imageFileId || '',
        initialImageFileId: item.imageFileId || '',
        notes: item.notes || '',
        showMoreOptions: hasExtra,
      },
      () => this.recomputeEffectiveDate()
    );
  },

  onSelectPreset(e: WechatMiniprogram.BaseEvent) {
    const presetId = String(e.currentTarget.dataset.id || '');
    const preset =
      this.data.presets.find((p) => p.id === presetId) ||
      FRESH_FOOD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    const categoryIndex = Math.max(
      0,
      DEFAULT_CATEGORIES.findIndex((c) => c.id === preset.categoryId)
    );
    const resolvedLocId = resolvePresetLocationId(preset, this.data.locations);
    const locIdx = this.data.locations.findIndex((l) => l.id === resolvedLocId);
    const locationIndex = locIdx >= 0 ? locIdx : this.data.locationIndex;
    const unitIndex = Math.max(0, UNIT_OPTIONS.indexOf(preset.defaultUnit));
    const remindIndex = resolveRemindOptionIndex(preset.remindDaysBefore);
    const expireDate = addDaysToYMD(this.data.purchaseDate, preset.shelfLifeDays);
    const openedDays = preset.openedShelfLifeDays || 3;

    this._categoryTouched = true;
    this.setData(
      {
        activePresetId: preset.id,
        name: preset.name,
        nameError: false,
        iconKey: this.data.iconPicked ? this.data.iconKey : preset.iconKey,
        categoryIndex,
        locationIndex,
        unitIndex,
        shelfLifeDays: preset.shelfLifeDays,
        shelfLifeText: String(preset.shelfLifeDays),
        expireDate,
        remindDaysBefore: preset.remindDaysBefore,
        remindIndex,
        openedShelfLifeDays: openedDays,
        openedShelfLifeText: String(openedDays),
      },
      () => this.recomputeEffectiveDate()
    );
  },

  onSelectQuickDuration(e: WechatMiniprogram.BaseEvent) {
    const days = Math.max(1, Number(e.currentTarget.dataset.days) || 7);
    const expireDate = addDaysToYMD(this.data.purchaseDate, days);
    this.setData(
      {
        shelfLifeDays: days,
        shelfLifeText: String(days),
        expireDate,
      },
      () => this.recomputeEffectiveDate()
    );
  },

  onNameInput(e: WechatMiniprogram.Input) {
    const val = e.detail.value;
    const matched = findPresetByName(val);
    const patch: Record<string, unknown> = {
      name: val,
      nameError: false,
      activePresetId: '',
    };
    if (!this.data.iconPicked) patch.iconKey = matched ? matched.iconKey : '';
    // 分类收进了「更多信息」，所以按名称自动推断；用户改过分类就不再动
    if (!this._categoryTouched) {
      const catId = matched ? matched.categoryId : inferCategoryByName(val);
      const idx = catId ? DEFAULT_CATEGORIES.findIndex((c) => c.id === catId) : -1;
      if (idx >= 0) patch.categoryIndex = idx;
    }
    this.setData(patch, () => this.refreshDerived());
  },

  onSelectOwnership(e: WechatMiniprogram.BaseEvent) {
    const val = String(e.currentTarget.dataset.val || 'personal') as ItemOwnership;
    this.setData({ ownership: val });
  },

  onDecQuantity() {
    this.setData({ quantity: Math.max(1, this.data.quantity - 1) }, () => this.refreshDerived());
  },

  onIncQuantity() {
    this.setData({ quantity: this.data.quantity + 1 }, () => this.refreshDerived());
  },

  onUnitChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ unitIndex: Number(e.detail.value) }, () => this.refreshDerived());
  },

  onShelfLifeInput(e: WechatMiniprogram.Input) {
    const text = e.detail.value;
    const parsed = parsePositiveInt(text, 0);
    if (parsed > 0) {
      const expireDate = addDaysToYMD(this.data.purchaseDate, parsed);
      this.setData(
        { shelfLifeText: text, shelfLifeDays: parsed, expireDate },
        () => this.recomputeEffectiveDate()
      );
      return;
    }
    this.setData({ shelfLifeText: text });
  },

  onShelfLifeBlur() {
    const days = parsePositiveInt(this.data.shelfLifeText, this.data.shelfLifeDays);
    const expireDate = addDaysToYMD(this.data.purchaseDate, days);
    this.setData(
      { shelfLifeDays: days, shelfLifeText: String(days), expireDate },
      () => this.recomputeEffectiveDate()
    );
  },

  onPurchaseDateChange(e: WechatMiniprogram.PickerChange) {
    const purchaseDate = String(e.detail.value);
    const expireDate = addDaysToYMD(purchaseDate, this.data.shelfLifeDays);
    this.setData({ purchaseDate, expireDate }, () => this.recomputeEffectiveDate());
  },

  onExpireDateChange(e: WechatMiniprogram.PickerChange) {
    const expireDate = String(e.detail.value);
    const shelfLifeDays = Math.max(1, daysBetweenYMD(this.data.purchaseDate, expireDate));
    this.setData(
      { expireDate, shelfLifeDays, shelfLifeText: String(shelfLifeDays) },
      () => this.recomputeEffectiveDate()
    );
  },

  onLocationChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ locationIndex: Number(e.detail.value) });
  },

  onCategoryChange(e: WechatMiniprogram.PickerChange) {
    this._categoryTouched = true;
    this.setData({ categoryIndex: Number(e.detail.value) }, () => this.refreshDerived());
  },

  onRemindChange(e: WechatMiniprogram.PickerChange) {
    const remindIndex = Number(e.detail.value);
    const remindDaysBefore = REMIND_DAY_OPTIONS[remindIndex] ?? 1;
    this.setData({ remindIndex, remindDaysBefore }, () => this.refreshDerived());
  },

  onOpenedSwitchChange(e: WechatMiniprogram.SwitchChange) {
    this.setData({ isOpened: Boolean(e.detail.value) }, () => this.recomputeEffectiveDate());
  },

  onOpenedDateChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ openedDate: String(e.detail.value) }, () => this.recomputeEffectiveDate());
  },

  onOpenedDaysInput(e: WechatMiniprogram.Input) {
    const text = e.detail.value;
    const parsed = parsePositiveInt(text, 0);
    if (parsed > 0) {
      this.setData(
        { openedShelfLifeText: text, openedShelfLifeDays: parsed },
        () => this.recomputeEffectiveDate()
      );
      return;
    }
    this.setData({ openedShelfLifeText: text });
  },

  onOpenedDaysBlur() {
    const days = parsePositiveInt(this.data.openedShelfLifeText, this.data.openedShelfLifeDays);
    this.setData(
      { openedShelfLifeDays: days, openedShelfLifeText: String(days) },
      () => this.recomputeEffectiveDate()
    );
  },

  onNotesInput(e: WechatMiniprogram.Input) {
    this.setData({ notes: e.detail.value });
  },

  recomputeEffectiveDate() {
    const { expireDate, isOpened, openedDate, openedShelfLifeDays } = this.data;
    const effectiveExpireDate = computeEffectiveExpireDate({
      expireDate,
      isOpened,
      openedDate,
      openedShelfLifeDays,
    });
    const today = formatDateYMD();
    let expireHint = '';
    let expireHintType: '' | 'expired' | 'today' = '';
    if (effectiveExpireDate < today) {
      expireHint = '该日期已过期';
      expireHintType = 'expired';
    } else if (effectiveExpireDate === today) {
      expireHint = '今天到期';
      expireHintType = 'today';
    }
    this.setData({ effectiveExpireDate, expireHint, expireHintType }, () => this.refreshDerived());
  },

  async onScanBarcode() {
    try {
      const scanRes = await wx.scanCode({ scanType: ['barCode'] });
      const barcode = scanRes.result;
      this.setData({ barcode });

      const lookup = await lookupBarcode(barcode);
      if (lookup.hit && lookup.product) {
        const p = lookup.product;
        const categoryIndex = Math.max(
          0,
          DEFAULT_CATEGORIES.findIndex((c) => c.id === p.categoryId)
        );
        const locIdx = this.data.locations.findIndex((l) => l.id === p.defaultLocationId);
        const locationIndex = locIdx >= 0 ? locIdx : this.data.locationIndex;
        const shelfLifeDays = p.defaultShelfLifeDays || this.data.shelfLifeDays;
        const expireDate = addDaysToYMD(this.data.purchaseDate, shelfLifeDays);
        this.setData(
          {
            name: p.name,
            categoryIndex,
            locationIndex,
            shelfLifeDays,
            shelfLifeText: String(shelfLifeDays),
            expireDate,
          },
          () => this.recomputeEffectiveDate()
        );
        wx.showToast({ title: '已匹配条码商品', icon: 'success' });
        return;
      }
      wx.showToast({ title: `扫码成功 (${barcode})，请补充信息`, icon: 'none' });
    } catch {
      // 用户取消扫码不提示错误
    }
  },

  async onChoosePhoto() {
    try {
      const media = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
      });
      const tempPath = media.tempFiles[0]?.tempFilePath;
      if (!tempPath) return;

      let uploadPath = tempPath;
      try {
        const compressed = await wx.compressImage({ src: tempPath, quality: 65 });
        if (compressed.tempFilePath) uploadPath = compressed.tempFilePath;
      } catch {
        // 部分模拟器不支持 compressImage，回退原路径
      }

      if (isCloudReady()) {
        const cloudPath = `items/${this.data.spaceId}/${Date.now()}.jpg`;
        const uploaded = await wx.cloud.uploadFile({ cloudPath, filePath: uploadPath });
        if (this.data.uploadedTempCloudFileId && this.data.uploadedTempCloudFileId !== uploaded.fileID) {
          await deleteCloudFileSafe(this.data.uploadedTempCloudFileId);
        }
        this.setData({
          imageFileId: uploaded.fileID,
          uploadedTempCloudFileId: uploaded.fileID,
        });
      } else {
        const savedPath = await persistLocalImage(uploadPath);
        this.setData({ imageFileId: savedPath });
      }
      wx.showToast({ title: '已添加实物照片', icon: 'success' });
    } catch {
      // 用户取消选图
    }
  },

  onPreviewPhoto() {
    if (!this.data.imageFileId) return;
    wx.previewImage({
      current: this.data.imageFileId,
      urls: [this.data.imageFileId],
    });
  },

  async onRemovePhoto() {
    if (
      this.data.uploadedTempCloudFileId &&
      this.data.uploadedTempCloudFileId === this.data.imageFileId &&
      this.data.uploadedTempCloudFileId !== this.data.initialImageFileId
    ) {
      await deleteCloudFileSafe(this.data.uploadedTempCloudFileId);
    }
    this.setData({ imageFileId: '', uploadedTempCloudFileId: '' });
  },

  /** 继续录入：清空和这件物品相关的字段，保留位置、分类、归属、购买日 */
  resetForNext() {
    const days = 3;
    this._saved = false;
    this.setData(
      {
        name: '',
        nameError: false,
        activePresetId: '',
        iconKey: '',
        iconPicked: false,
        quantity: 1,
        shelfLifeDays: days,
        shelfLifeText: String(days),
        expireDate: addDaysToYMD(this.data.purchaseDate, days),
        isOpened: false,
        priceText: '',
        isStaple: false,
        restockAt: 1,
        barcode: '',
        imageFileId: '',
        initialImageFileId: '',
        uploadedTempCloudFileId: '',
        notes: '',
        nameFocus: false,
      },
      () => {
        this.recomputeEffectiveDate();
        wx.pageScrollTo({ scrollTop: 0, duration: 200 });
        wx.setNavigationBarTitle({ title: `继续录入（已放 ${this.data.savedCount} 件）` });
        this.setData({ nameFocus: true });
      }
    );
  },

  async onSaveItem() {
    if (this.data.saving || !this.data.ready) return;
    const name = this.data.name.trim();
    if (!name) {
      // 错误就地提示在字段下方（微信设计指南：表单错误应标明出错字段），并滚回顶部
      this.setData({ nameError: true });
      wx.pageScrollTo({ scrollTop: 0, duration: 200 });
      wx.showToast({ title: '请填写物品名称', icon: 'none' });
      return;
    }

    const shelfLifeDays = parsePositiveInt(this.data.shelfLifeText, this.data.shelfLifeDays);
    const openedShelfLifeDays = parsePositiveInt(
      this.data.openedShelfLifeText,
      this.data.openedShelfLifeDays
    );
    const expireDate =
      daysBetweenYMD(this.data.purchaseDate, this.data.expireDate) > 0
        ? this.data.expireDate
        : addDaysToYMD(this.data.purchaseDate, shelfLifeDays);
    const effectiveExpireDate = computeEffectiveExpireDate({
      expireDate,
      isOpened: this.data.isOpened,
      openedDate: this.data.openedDate,
      openedShelfLifeDays,
    });

    this.setData({ saving: true });
    try {
      await requestAndAccumulateSubscribeQuota(false);

      const location = this.data.locations[this.data.locationIndex] || this.data.locations[0];
      const category = this.data.categories[this.data.categoryIndex] || this.data.categories[0];
      const unit = this.data.units[this.data.unitIndex] || '份';

      const basePayload = {
        spaceId: this.data.spaceId,
        name,
        categoryId: category.id,
        locationId: location.id,
        quantity: this.data.quantity,
        unit,
        purchaseDate: this.data.purchaseDate,
        shelfLifeDays,
        expireDate,
        isOpened: this.data.isOpened,
        openedDate: this.data.isOpened ? this.data.openedDate : null,
        openedShelfLifeDays: this.data.isOpened ? openedShelfLifeDays : null,
        effectiveExpireDate,
        effectiveExpireTimestamp: parseYMDToTimestamp(effectiveExpireDate),
        remindDaysBefore: this.data.remindDaysBefore,
        nextRemindTimestamp: computeNextRemindTimestamp(
          effectiveExpireDate,
          this.data.remindDaysBefore
        ),
        barcode: this.data.barcode || null,
        imageFileId: this.data.imageFileId || null,
        iconKey: this.data.iconKey || undefined,
        iconPicked: this.data.iconPicked,
        price: this.data.priceText ? Number(this.data.priceText) : null,
        isStaple: this.data.isStaple,
        restockAt: this.data.isStaple ? this.data.restockAt : null,
        ownership: this.data.ownership,
        ownerName:
          this.data.ownership === 'public' ? '公用' : this.data.currentNickName || '我',
        notes: this.data.notes.trim(),
      };

      if (this.data.editingItemId) {
        await updateItem(this.data.editingItemId, basePayload);
      } else {
        await createItem({ ...basePayload, status: 'active' as const });
      }

      if (this.data.barcode) {
        await saveBarcodeCache({
          barcode: this.data.barcode,
          name,
          categoryId: category.id,
          defaultLocationId: location.id,
          defaultShelfLifeDays: shelfLifeDays,
        });
      }

      this._saved = true;
      this.syncLeaveGuard();
      if (this.data.editingItemId) {
        wx.showToast({ title: '修改已保存', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 450);
        return;
      }
      // 新增：问一句要不要接着录下一件（位置、分类保留），买完菜一次录多件不用反复进出
      const savedCount = this.data.savedCount + 1;
      this.setData({ saving: false, savedCount });
      wx.showModal({
        title: `已放入「${location.name}」`,
        content: '接着录下一件？位置分类会保留',
        confirmText: '继续录入',
        cancelText: '完成',
        success: (res) => {
          if (res.confirm) this.resetForNext();
          else wx.navigateBack();
        },
      });
    } catch (err) {
      console.error('保存物品失败:', err);
      this.setData({ saving: false });
      const message = isUnsafeTextError(err) ? (err as Error).message : '保存失败，请重试';
      wx.showToast({ title: message, icon: 'none' });
    }
  },
});
