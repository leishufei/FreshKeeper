import {
  DEFAULT_CATEGORIES,
  DEFAULT_LOCATIONS,
  findPresetByName,
  FRESH_FOOD_PRESETS,
  getLocationName,
  resolveItemIconPath,
  UNIT_OPTIONS,
} from '../../constants/presets';
import { FamilySpace, ShoppingItem, StorageLocation } from '../../models/types';
import { inferCategoryByName } from '../../constants/icons';
import {
  addShoppingItem,
  clearCheckedShoppingItems,
  deleteShoppingItem,
  listShoppingItems,
  restockShoppingItems,
  updateShoppingItem,
} from '../../services/shopping.service';
import { listItems } from '../../services/item.service';
import { getCurrentSpace, initUserProfile, listMySpaces } from '../../services/space.service';
import { requestAndAccumulateSubscribeQuota } from '../../services/subscribe.service';
import { parsePositiveInt } from '../../utils/validator';
import { tapFeedback } from '../../utils/feedback';
import { invalidateProfileCache } from '../../services/profile-cache';

interface ShoppingRowView extends ShoppingItem {
  locationName: string;
  iconPath: string;
}

interface ShopGroupView {
  id: string;
  name: string;
  items: ShoppingRowView[];
}

/** 待采购按分类分组（顺序同分类表），逛超市时一个区域买齐 */
function groupByCategory(rows: ShoppingRowView[]): ShopGroupView[] {
  const groups: ShopGroupView[] = [];
  for (const cat of DEFAULT_CATEGORIES) {
    const items = rows.filter((r) => r.categoryId === cat.id);
    if (items.length > 0) groups.push({ id: cat.id, name: cat.name, items });
  }
  const known = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
  const other = rows.filter((r) => !known.has(r.categoryId));
  if (other.length > 0) groups.push({ id: 'other', name: '其他', items: other });
  return groups;
}

function buildListText(rows: ShoppingRowView[]): string {
  return groupByCategory(rows)
    .map((g) => `【${g.name}】\n${g.items.map((r) => `· ${r.name} ×${r.quantity}${r.unit}`).join('\n')}`)
    .join('\n');
}

interface NameSuggestion {
  name: string;
  iconPath: string;
  hint: string;
}

/** 勾选动效时长：圆圈填充 + 整行淡出 */
const CHECK_ANIM_MS = 280;

/** 没有历史时的「常买」兜底 */
const FALLBACK_FREQUENT = ['鲜鸡蛋', '巴氏鲜牛奶', '绿叶蔬菜', '新鲜水果', '面包吐司', '冷藏酸奶'];

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSuggestion(name: string): NameSuggestion {
  const preset = findPresetByName(name);
  return {
    name,
    iconPath: resolveItemIconPath({ name, categoryId: preset ? preset.categoryId : 'daily' }),
    hint: preset ? `保质 ${preset.shelfLifeDays} 天` : '',
  };
}

Page({
  data: {
    loaded: false,
    /** 首次加载或切换「当前空间 / 全部空间汇总」时显示骨架，不停着旧数据 */
    listLoading: true,
    spaceId: '',
    spaceName: '我的小家',
    scope: 'current' as 'current' | 'all',
    spaces: [] as FamilySpace[],
    targetSpaceIndex: 0,
    locations: DEFAULT_LOCATIONS as StorageLocation[],
    spaceLocationMap: {} as Record<string, StorageLocation[]>,
    newItemName: '',
    inputFocused: false,
    suggestions: [] as NameSuggestion[],
    frequentNames: [] as string[],
    checkingId: '',
    pendingList: [] as ShoppingRowView[],
    pendingGroups: [] as ShopGroupView[],
    checkedList: [] as ShoppingRowView[],
    busy: false,

    // 编辑待购条目弹窗
    editingItem: null as ShoppingRowView | null,
    editName: '',
    editQty: 1,
    units: UNIT_OPTIONS,
    editUnitIndex: 0,
    categories: DEFAULT_CATEGORIES,
    editCategoryIndex: 0,
    editLocations: DEFAULT_LOCATIONS as StorageLocation[],
    editLocationIndex: 0,
    editShelfLifeDays: 7,
    editShelfLifeText: '7',
  },

  /** 汇总模式下用户手动选过添加目标空间 */
  _targetSpacePicked: false,

  onShow() {
    this.loadList();
  },

  /** 发给家人：分享卡片标题带上清单内容，对方一眼能看到要买什么 */
  onShareAppMessage() {
    const rows = this.data.pendingList;
    const names = rows.slice(0, 6).map((r) => r.name).join('、');
    const more = rows.length > 6 ? ` 等 ${rows.length} 项` : '';
    return {
      title: rows.length > 0 ? `帮忙买：${names}${more}` : '还新鲜吗 · 待购清单',
      path: '/pages/shopping-list/index',
    };
  },

  onCopyList() {
    const text = buildListText(this.data.pendingList);
    if (!text) return;
    wx.setClipboardData({
      data: `待购清单（${this.data.pendingList.length} 项）\n${text}`,
      success: () => wx.showToast({ title: '已复制，可粘贴到微信发给家人', icon: 'none' }),
    });
  },

  async onPullDownRefresh() {
    // 下拉刷新时强制重新取用户资料，不用内存缓存
    invalidateProfileCache();
    try {
      await this.loadList();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadList() {
    try {
      const app = getApp<IAppOption>();
      const profile = await initUserProfile();
      const spaceId = profile.space._id || app.globalData.currentSpaceId || '';
      app.globalData.currentSpaceId = spaceId;

      const [spaceRes, spacesRes, historyRes] = await Promise.all([
        getCurrentSpace(spaceId),
        listMySpaces(),
        listItems({ spaceId, status: 'consumed', onlyMine: false }).catch(() => ({ items: [] as Array<{ name: string }> })),
      ]);
      const spaces = spacesRes.spaces || [spaceRes.space];
      const effectiveScope = spaces.length > 1 ? this.data.scope : 'current';
      const querySpaceId = effectiveScope === 'all' ? 'all' : spaceId;
      const shopRes = await listShoppingItems(querySpaceId);

      const locations = spaceRes.space.locations || DEFAULT_LOCATIONS;
      const spaceLocationMap: Record<string, StorageLocation[]> = {};
      for (const sp of spaces) {
        if (sp._id) {
          spaceLocationMap[sp._id] = sp.locations || DEFAULT_LOCATIONS;
        }
      }

      // 汇总模式下添加的默认目标是当前空间；用户手动选过才沿用他选的
      let targetSpaceIndex = this.data.targetSpaceIndex;
      if (!this._targetSpacePicked || targetSpaceIndex < 0 || targetSpaceIndex >= spaces.length) {
        targetSpaceIndex = Math.max(0, spaces.findIndex((s) => s._id === spaceId));
      }

      const mapped: ShoppingRowView[] = shopRes.items.map((item) => {
        // 用户手动添加的待购项分类常是默认的「家居日用」，按名称再推断一次，分组才准
        const guessed = item.categoryId === 'daily' ? findPresetByName(item.name)?.categoryId || inferCategoryByName(item.name) : '';
        const targetLocs = spaceLocationMap[item.spaceId] || locations;
        return {
          ...item,
          locationName: getLocationName(item.defaultLocationId, targetLocs),
          categoryId: guessed || item.categoryId,
          iconPath: resolveItemIconPath({ name: item.name, categoryId: guessed || item.categoryId }),
        };
      });

      // 「常买」：按已用完记录里出现的次数排序，去掉已在清单里的
      const inList = new Set(mapped.filter((i) => !i.checked).map((i) => i.name));
      const freq: Record<string, number> = {};
      for (const it of historyRes.items || []) {
        const n = String(it.name || '').trim();
        if (n) freq[n] = (freq[n] || 0) + 1;
      }
      const ranked = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
      const frequentNames = [...ranked, ...FALLBACK_FREQUENT]
        .filter((n, i, arr) => arr.indexOf(n) === i && !inList.has(n))
        .slice(0, 8);

      this.setData({
        loaded: true,
        listLoading: false,
        frequentNames,
        spaceId,
        spaceName: spaceRes.space.name,
        scope: effectiveScope,
        spaces,
        targetSpaceIndex,
        locations,
        spaceLocationMap,
        pendingList: mapped.filter((i) => !i.checked),
        pendingGroups: groupByCategory(mapped.filter((i) => !i.checked)),
        checkedList: mapped.filter((i) => i.checked),
      });
    } catch (err) {
      this.setData({ listLoading: false, loaded: true });
      const message = err instanceof Error ? err.message : '加载待购清单失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onScopeChange(e: WechatMiniprogram.BaseEvent) {
    const scope = String(e.currentTarget.dataset.scope || 'current') as 'current' | 'all';
    if (scope === this.data.scope) return;
    this.setData({ scope, listLoading: true }, () => this.loadList());
  },

  onTargetSpaceChange(e: WechatMiniprogram.PickerChange) {
    this._targetSpacePicked = true;
    this.setData({ targetSpaceIndex: Number(e.detail.value) });
  },

  onNameInput(e: WechatMiniprogram.Input) {
    const value = e.detail.value;
    this.setData({ newItemName: value, suggestions: this.computeSuggestions(value) });
  },

  onInputFocus() {
    this.setData({ inputFocused: true });
  },

  onInputBlur() {
    // 延迟收起，保证点击联想项时事件先触发
    setTimeout(() => this.setData({ inputFocused: false }), 150);
  },

  /** 联想：常买记录 + 内置预设名，包含关键字即可 */
  computeSuggestions(keyword: string): NameSuggestion[] {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return [];
    const pool = [...this.data.frequentNames, ...FRESH_FOOD_PRESETS.map((p) => p.name)];
    const seen = new Set<string>();
    const out: NameSuggestion[] = [];
    for (const n of pool) {
      if (seen.has(n)) continue;
      seen.add(n);
      if (n.toLowerCase() !== kw && n.toLowerCase().includes(kw)) out.push(buildSuggestion(n));
      if (out.length >= 5) break;
    }
    return out;
  },

  onPickSuggestion(e: WechatMiniprogram.BaseEvent) {
    const name = String(e.currentTarget.dataset.name || '');
    if (!name) return;
    this.addByName(name);
  },

  onTapFrequent(e: WechatMiniprogram.BaseEvent) {
    const name = String(e.currentTarget.dataset.name || '');
    if (!name) return;
    this.addByName(name);
  },

  async onAddShoppingItem() {
    await this.addByName(this.data.newItemName);
  },

  async addByName(rawName: string) {
    if (this.data.busy) return;
    const name = rawName.trim();
    if (!name) return;

    const targetSpace =
      this.data.scope === 'all' && this.data.spaces[this.data.targetSpaceIndex]
        ? this.data.spaces[this.data.targetSpaceIndex]
        : null;
    const targetSpaceId = targetSpace?._id || this.data.spaceId;
    const targetLocs = targetSpace?.locations || this.data.locations;

    const matched = findPresetByName(name);
    const defaultLoc =
      matched && targetLocs.some((l) => l.id === matched.defaultLocationId)
        ? matched.defaultLocationId
        : targetLocs[0]?.id || 'fridge_chill';

    this.setData({ busy: true });
    try {
      const res = await addShoppingItem({
        spaceId: targetSpaceId,
        name,
        categoryId: matched ? matched.categoryId : 'daily',
        defaultLocationId: defaultLoc,
        quantity: 1,
        unit: matched ? matched.defaultUnit : '份',
        shelfLifeDays: matched ? matched.shelfLifeDays : 7,
        sourceItemId: null,
      });
      this.setData({ newItemName: '', suggestions: [] });
      tapFeedback();
      if (res.merged) {
        wx.showToast({ title: `「${name}」已在清单中，数量 +1`, icon: 'none' });
      }
      this.loadList();
    } catch (err) {
      const message = err instanceof Error ? err.message : '添加失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onToggleCheck(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const id = String(e.currentTarget.dataset.id || '');
    const all = [...this.data.pendingList, ...this.data.checkedList];
    const row = all.find((r) => r._id === id);
    if (!row || !row._id) return;

    this.setData({ busy: true });
    try {
      if (!row.checked) {
        // 勾选动效：圆圈填充打勾 + 整行淡出，再落到「已买到」
        tapFeedback();
        this.setData({ checkingId: row._id });
        await Promise.all([updateShoppingItem({ shoppingId: row._id, checked: true }), wait(CHECK_ANIM_MS)]);
      } else {
        await updateShoppingItem({ shoppingId: row._id, checked: false });
      }
      await this.loadList();
    } catch (err) {
      const message = err instanceof Error ? err.message : '更新状态失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false, checkingId: '' });
    }
  },

  async onAdjustQty(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const id = String(e.currentTarget.dataset.id || '');
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const all = [...this.data.pendingList, ...this.data.checkedList];
    const row = all.find((r) => r._id === id);
    if (!row || !row._id) return;
    if (delta < 0 && row.quantity <= 1) return;

    this.setData({ busy: true });
    try {
      await updateShoppingItem({
        shoppingId: row._id,
        quantity: Math.max(1, row.quantity + delta),
      });
      this.loadList();
    } catch (err) {
      const message = err instanceof Error ? err.message : '调整数量失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onOpenEditRow(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    const row = this.data.pendingList.find((r) => r._id === id);
    if (!row) return;

    const editLocations = this.data.spaceLocationMap[row.spaceId] || this.data.locations;
    const editLocationIndex = Math.max(
      0,
      editLocations.findIndex((l) => l.id === row.defaultLocationId)
    );
    const editCategoryIndex = Math.max(
      0,
      DEFAULT_CATEGORIES.findIndex((c) => c.id === row.categoryId)
    );
    const editUnitIndex = Math.max(0, UNIT_OPTIONS.indexOf(row.unit));
    const shelfLife = row.shelfLifeDays || 7;

    this.setData({
      editingItem: row,
      editName: row.name,
      editQty: row.quantity || 1,
      editUnitIndex,
      editCategoryIndex,
      editLocations,
      editLocationIndex,
      editShelfLifeDays: shelfLife,
      editShelfLifeText: String(shelfLife),
    });
  },

  onCloseEditModal() {
    this.setData({ editingItem: null });
  },

  onDeleteEditingRow() {
    const editing = this.data.editingItem;
    if (!editing || !editing._id || this.data.busy) return;
    wx.showModal({
      title: `确认删除「${editing.name}」？`,
      content: '删除后将从待购清单移除',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm || !editing._id) return;
        this.setData({ busy: true });
        try {
          await deleteShoppingItem(editing._id);
          this.setData({ editingItem: null });
          wx.showToast({ title: '已删除待购项', icon: 'success' });
          this.loadList();
        } catch (err) {
          const message = err instanceof Error ? err.message : '删除失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onEditNameInput(e: WechatMiniprogram.Input) {
    this.setData({ editName: e.detail.value });
  },

  onDecEditQty() {
    this.setData({ editQty: Math.max(1, this.data.editQty - 1) });
  },

  onIncEditQty() {
    this.setData({ editQty: this.data.editQty + 1 });
  },

  onEditUnitChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ editUnitIndex: Number(e.detail.value) });
  },

  onEditCategoryChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ editCategoryIndex: Number(e.detail.value) });
  },

  onEditLocationChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ editLocationIndex: Number(e.detail.value) });
  },

  onEditShelfLifeInput(e: WechatMiniprogram.Input) {
    this.setData({ editShelfLifeText: e.detail.value });
  },

  onEditShelfLifeBlur() {
    const days = parsePositiveInt(this.data.editShelfLifeText, this.data.editShelfLifeDays);
    this.setData({
      editShelfLifeDays: days,
      editShelfLifeText: String(days),
    });
  },

  async onSaveEditRow() {
    const editing = this.data.editingItem;
    if (!editing || !editing._id || this.data.busy) return;
    const cleanName = this.data.editName.trim();
    if (!cleanName) {
      wx.showToast({ title: '物品名称不能为空', icon: 'none' });
      return;
    }

    const cat = this.data.categories[this.data.editCategoryIndex] || this.data.categories[0];
    const loc = this.data.editLocations[this.data.editLocationIndex] || this.data.editLocations[0];
    const unit = this.data.units[this.data.editUnitIndex] || '份';
    const shelfLifeDays = parsePositiveInt(
      this.data.editShelfLifeText,
      this.data.editShelfLifeDays
    );

    this.setData({ busy: true });
    try {
      await updateShoppingItem({
        shoppingId: editing._id,
        name: cleanName,
        quantity: this.data.editQty,
        unit,
        categoryId: cat.id,
        defaultLocationId: loc.id,
        shelfLifeDays,
      });
      this.setData({ editingItem: null });
      wx.showToast({ title: '已更新条目', icon: 'success' });
      this.loadList();
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onClearChecked() {
    if (this.data.checkedList.length === 0 || this.data.busy) return;
    wx.showModal({
      title: '清空已买齐',
      content: `确认删除 ${this.data.checkedList.length} 项已买齐记录（不入库）？`,
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          const querySpaceId = this.data.scope === 'all' ? 'all' : this.data.spaceId;
          const out = await clearCheckedShoppingItems(querySpaceId);
          wx.showToast({ title: `已清空 ${out.removedCount} 项`, icon: 'none' });
          this.loadList();
        } catch (err) {
          const message = err instanceof Error ? err.message : '清空失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  noop() {
    // prevent row toggle when clicking stepper/edit
  },

  async onRestockChecked() {
    if (this.data.busy) return;
    const ids = this.data.checkedList
      .map((item) => item._id || '')
      .filter((id) => Boolean(id));
    if (ids.length === 0) return;

    this.setData({ busy: true });
    try {
      await requestAndAccumulateSubscribeQuota(false);
      const res = await restockShoppingItems(this.data.spaceId, ids);
      wx.showToast({ title: `已入库 ${res.items.length} 件物品`, icon: 'none' });
      this.loadList();
    } catch (err) {
      const message = err instanceof Error ? err.message : '入库失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
