import {
  DEFAULT_CATEGORIES,
  DEFAULT_LOCATIONS,
  getLocationName,
  resolveItemIconPath,
} from '../../constants/presets';
import { ExpiryHealthStatus, InventoryItem, ItemStatus, StorageLocation } from '../../models/types';
import {
  batchMoveItems,
  batchUpdateItemStatus,
  listItems,
  updateItemStatus,
} from '../../services/item.service';
import { shortName, UNDO_DURATION_MS } from '../../utils/undo';
import { tapFeedback } from '../../utils/feedback';
import { getCurrentSpace, initUserProfile, listMySpaces } from '../../services/space.service';
import {
  formatDateYMD,
  formatRemainingShort,
  getExpiryHealthStatus,
  getRemainingDays,
} from '../../utils/date';
import { invalidateProfileCache } from '../../services/profile-cache';
import { setItemPeek } from '../../utils/item-peek';

type GridBadgeHealth = ExpiryHealthStatus | 'archived-consumed' | 'archived-discarded';

interface GridItemView extends InventoryItem {
  iconPath: string;
  locationName: string;
  badgeText: string;
  healthStatus: GridBadgeHealth;
  resolvedMMDD: string;
  ownerTag: string;
}

interface FilterTag {
  key: 'scope' | 'onlyMine' | 'sort' | 'health' | 'location' | 'category';
  label: string;
}

const VIEW_MODE_STORAGE_KEY = 'fk_inventory_view_mode';

Page({
  data: {
    loaded: false,
    /** 换范围/状态/只看我的时重新拉数据，期间显示骨架，不显示「共 0 项」或旧数据 */
    loading: true,
    /** 2 个以上空间才在搜索框下面显示「当前空间 / 全部空间」 */
    spaceCount: 1,
    searchFocus: false,
    currentOpenid: '',
    spaceId: '',
    spaceName: '',
    spaceType: 'family' as 'family' | 'shared' | 'personal',
    scope: 'current' as 'current' | 'all',
    // 查找页以「找东西、看到期」为主，默认列表视图（按临期优先排序）
    viewMode: 'list' as 'grid' | 'list',
    undoBar: null as { text: string } | null,
    onlyMine: false,
    locations: [{ id: 'all', name: '全部格子', icon: '', sortOrder: 0 }, ...DEFAULT_LOCATIONS],
    spaceLocations: DEFAULT_LOCATIONS as StorageLocation[],
    allLocations: DEFAULT_LOCATIONS as StorageLocation[],
    spaceLocationMap: {} as Record<string, StorageLocation[]>,
    categories: [{ id: 'all', name: '全部分类', icon: '' }, ...DEFAULT_CATEGORIES],
    statusOptions: [
      { id: 'active', label: '在库' },
      { id: 'consumed', label: '已用完' },
      { id: 'discarded', label: '已丢弃' },
    ],
    healthOptions: [
      { id: 'all', label: '全部状态' },
      { id: 'expired', label: '已过期' },
      { id: 'expiring', label: '临期' },
      { id: 'fresh', label: '新鲜' },
    ],
    sortOptions: ['临期优先', '最新录入', '名称排序'],
    /** 列表模式顶部提示跟着排序方式走 */
    sortHints: ['按到期先后排列', '按录入时间排列', '按名称排列'],
    sortIndex: 0,
    activeHealth: 'all' as 'all' | ExpiryHealthStatus,
    activeStatus: 'active' as ItemStatus,
    activeLocationId: 'all',
    activeCategoryId: 'all',
    keyword: '',
    showFilterModal: false,
    activeFilterCount: 0,
    activeFilterTags: [] as FilterTag[],
    items: [] as InventoryItem[],
    filteredItems: [] as GridItemView[],

    // 多选批量处理
    selectMode: false,
    selectedMap: {} as Record<string, boolean>,
    selectedCount: 0,
    showMoveSheet: false,
    batchBusy: false,
  },

  _searchTimer: null as ReturnType<typeof setTimeout> | null,
  _undoItems: [] as InventoryItem[],
  _undoTimer: null as ReturnType<typeof setTimeout> | null,

  onLoad(query: Record<string, string | undefined>) {
    const patch: Record<string, unknown> = {};
    try {
      const saved = wx.getStorageSync(VIEW_MODE_STORAGE_KEY);
      if (saved === 'grid' || saved === 'list') patch.viewMode = saved;
    } catch (err) {
      console.warn('读取查找页视图失败', err);
    }
    if (query.status === 'consumed' || query.status === 'discarded' || query.status === 'active') {
      patch.activeStatus = query.status;
    }
    if (query.focus === '1') {
      patch.searchFocus = true;
    }
    if (query.scope === 'all') {
      patch.scope = 'all';
    }
    // 标题跟着入口走：从「历史记录」进来叫记录，从搜索进来叫查找
    let title = '查找物品';
    if (query.status === 'consumed' || query.status === 'discarded') title = '用完与丢弃记录';
    else if (query.scope === 'all') title = '在全部空间查找';
    wx.setNavigationBarTitle({ title });
    if (Object.keys(patch).length > 0) {
      this.setData(patch);
    }
  },

  onShow() {
    // 已经加载过就静默刷新，不闪骨架
    this.loadInventory(this.data.loaded);
  },

  onHide() {
    this.clearUndo();
  },

  onUnload() {
    this.clearUndo();
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
  },

  async onPullDownRefresh() {
    // 下拉刷新时强制重新取用户资料，不用内存缓存
    invalidateProfileCache();
    try {
      await this.loadInventory();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadInventory(silent = false) {
    if (!silent) this.setData({ loading: true });
    try {
      const app = getApp<IAppOption>();
      const profile = await initUserProfile();
      const spaceId = profile.space._id || app.globalData.currentSpaceId || '';
      const openid = profile.user.openid;
      app.globalData.currentSpaceId = spaceId;
      app.globalData.openid = openid;

      const querySpaceId = this.data.scope === 'all' ? 'all' : spaceId;
      const [spaceRes, itemRes, spacesRes] = await Promise.all([
        getCurrentSpace(spaceId),
        listItems({
          spaceId: querySpaceId,
          status: this.data.activeStatus,
          onlyMine: this.data.onlyMine,
        }),
        // 也用来判断要不要显示范围切换，和另外两个请求并行，不加等待时间
        listMySpaces().catch(() => null),
      ]);
      const spaceLocations = spaceRes.space.locations || DEFAULT_LOCATIONS;
      const locations = [{ id: 'all', name: '全部格子', icon: '', sortOrder: 0 }, ...spaceLocations];
      const spaceLocationMap: Record<string, StorageLocation[]> = {};
      const mergedLocs: StorageLocation[] = [...spaceLocations];
      const seenLocIds = new Set<string>(spaceLocations.map((l) => l.id));
      if (this.data.scope === 'all' && spacesRes && Array.isArray(spacesRes.spaces)) {
        for (const sp of spacesRes.spaces) {
          const spLocs = sp.locations || DEFAULT_LOCATIONS;
          if (sp._id) spaceLocationMap[sp._id] = spLocs;
          for (const loc of spLocs) {
            if (!seenLocIds.has(loc.id)) {
              seenLocIds.add(loc.id);
              mergedLocs.push(loc);
            }
          }
        }
      }

      this.setData(
        {
          loaded: true,
          loading: false,
          spaceCount: spacesRes && Array.isArray(spacesRes.spaces) ? spacesRes.spaces.length : this.data.spaceCount,
          currentOpenid: openid,
          spaceId,
          spaceName: spaceRes.space.name,
          spaceType: spaceRes.space.spaceType || 'family',
          spaceLocations,
          allLocations: mergedLocs,
          spaceLocationMap,
          locations,
          items: itemRes.items,
        },
        () => this.applyFilter()
      );
    } catch (err) {
      this.setData({ loading: false, loaded: true });
      const message = err instanceof Error ? err.message : '加载物品库失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onOpenFilterModal() {
    this.setData({ showFilterModal: true });
  },

  onCloseFilterModal() {
    this.setData({ showFilterModal: false });
  },

  onScopeChange(e: WechatMiniprogram.BaseEvent) {
    const scope = String(e.currentTarget.dataset.scope || 'current') as 'current' | 'all';
    if (scope === this.data.scope) return;
    this.setData({ scope, activeLocationId: 'all' }, () => this.loadInventory());
  },

  onViewModeChange(e: WechatMiniprogram.BaseEvent) {
    const mode = String(e.currentTarget.dataset.mode || 'grid') as 'grid' | 'list';
    this.setData({ viewMode: mode });
    try {
      wx.setStorageSync(VIEW_MODE_STORAGE_KEY, mode);
    } catch (err) {
      console.warn('保存查找页视图失败', err);
    }
  },

  onToggleOnlyMine() {
    this.setData({ onlyMine: !this.data.onlyMine }, () => this.loadInventory());
  },

  onStatusChange(e: WechatMiniprogram.BaseEvent) {
    const status = String(e.currentTarget.dataset.id || 'active') as ItemStatus;
    if (status === this.data.activeStatus) return;
    this.setData(
      { activeStatus: status, activeHealth: 'all', selectMode: false, selectedMap: {}, selectedCount: 0 },
      () => this.loadInventory()
    );
  },

  onHealthChange(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || 'all') as 'all' | ExpiryHealthStatus;
    this.setData({ activeHealth: id }, () => this.applyFilter());
  },

  onSelectSortChip(e: WechatMiniprogram.BaseEvent) {
    const idx = Number(e.currentTarget.dataset.index || 0);
    this.setData({ sortIndex: idx }, () => this.applyFilter());
  },

  onSelectLocation(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || 'all');
    this.setData({ activeLocationId: id }, () => this.applyFilter());
  },

  onSelectCategory(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || 'all');
    this.setData({ activeCategoryId: id }, () => this.applyFilter());
  },

  onResetFilters() {
    // 查找范围在搜索框下面单独切换，不算筛选条件，重置时保留
    const needReload = this.data.onlyMine;
    this.setData(
      {
        onlyMine: false,
        sortIndex: 0,
        activeHealth: 'all',
        activeLocationId: 'all',
        activeCategoryId: 'all',
      },
      () => {
        if (needReload) this.loadInventory();
        else this.applyFilter();
      }
    );
  },

  onClearAllFilters() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    // 查找范围在搜索框下面单独切换，不算筛选条件，重置时保留
    const needReload = this.data.onlyMine;
    this.setData(
      {
        keyword: '',
        onlyMine: false,
        sortIndex: 0,
        activeHealth: 'all',
        activeLocationId: 'all',
        activeCategoryId: 'all',
      },
      () => {
        if (needReload) this.loadInventory();
        else this.applyFilter();
      }
    );
  },

  onRemoveFilterTag(e: WechatMiniprogram.BaseEvent) {
    const key = String(e.currentTarget.dataset.key || '');
    if (key === 'onlyMine') {
      this.setData({ onlyMine: false }, () => this.loadInventory());
    } else if (key === 'sort') {
      this.setData({ sortIndex: 0 }, () => this.applyFilter());
    } else if (key === 'health') {
      this.setData({ activeHealth: 'all' }, () => this.applyFilter());
    } else if (key === 'location') {
      this.setData({ activeLocationId: 'all' }, () => this.applyFilter());
    } else if (key === 'category') {
      this.setData({ activeCategoryId: 'all' }, () => this.applyFilter());
    }
  },

  onKeywordInput(e: WechatMiniprogram.Input) {
    const keyword = e.detail.value;
    this.setData({ keyword });
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
    }
    this._searchTimer = setTimeout(() => {
      this._searchTimer = null;
      this.applyFilter();
    }, 180);
  },

  onClearKeyword() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    this.setData({ keyword: '' }, () => this.applyFilter());
  },

  applyFilter() {
    const {
      items,
      activeStatus,
      activeHealth,
      sortIndex,
      sortOptions,
      onlyMine,
      activeLocationId,
      activeCategoryId,
      keyword,
      scope,
      locations,
      categories,
      healthOptions,
      spaceLocations,
      spaceLocationMap,
      currentOpenid,
    } = this.data;

    const kw = keyword.trim().toLowerCase();
    // 关键词同时匹配名称、备注、存放位置名（搜「冷冻」能找出冷冻室里的东西）
    const matchKeyword = (item: InventoryItem): boolean => {
      if (!kw) return true;
      if (item.name.toLowerCase().includes(kw)) return true;
      if ((item.notes || '').toLowerCase().includes(kw)) return true;
      const locs = (scope === 'all' && spaceLocationMap[item.spaceId]) || spaceLocations;
      return getLocationName(item.locationId, locs).toLowerCase().includes(kw);
    };
    const mapped: GridItemView[] = items
      .filter((item) => {
        const matchLoc =
          scope === 'all' || activeLocationId === 'all' || item.locationId === activeLocationId;
        const matchCat = activeCategoryId === 'all' || item.categoryId === activeCategoryId;
        return matchLoc && matchCat && matchKeyword(item);
      })
      .map((item) => {
        const remaining = getRemainingDays(item.effectiveExpireDate);
        let healthStatus: GridBadgeHealth;
        let badgeText: string;

        if (item.status === 'active') {
          healthStatus = getExpiryHealthStatus(remaining, item.remindDaysBefore);
          badgeText = formatRemainingShort(remaining);
        } else if (item.status === 'discarded') {
          healthStatus = 'archived-discarded';
          badgeText = '已丢弃';
        } else {
          healthStatus = 'archived-consumed';
          badgeText = '已用完';
        }

        const rawTs = Number(item.resolvedAt || item.updatedAt || 0);
        const resolvedMMDD = rawTs > 0 ? formatDateYMD(new Date(rawTs)).slice(5) : '';

        const ownerTag =
          item.ownership === 'public'
            ? ''
            : !currentOpenid || (item.ownerOpenid || item.createdBy) === currentOpenid
            ? '我的'
            : `@${item.ownerName || '成员'}`;

        return {
          ...item,
          iconPath: item.imageFileId
            ? item.imageFileId
            : resolveItemIconPath({
                iconKey: item.iconKey,
                iconPicked: item.iconPicked,
                name: item.name,
                categoryId: item.categoryId,
              }),
          locationName: getLocationName(
            item.locationId,
            (scope === 'all' && spaceLocationMap[item.spaceId]) || spaceLocations
          ),
          badgeText,
          healthStatus,
          resolvedMMDD,
          ownerTag,
        };
      })
      .filter((item) => activeStatus !== 'active' || activeHealth === 'all' || item.healthStatus === activeHealth);

    if (sortIndex === 1) {
      mapped.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    } else if (sortIndex === 2) {
      mapped.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    } else {
      mapped.sort((a, b) => Number(a.effectiveExpireTimestamp || 0) - Number(b.effectiveExpireTimestamp || 0));
    }

    const activeFilterTags: FilterTag[] = [];
    if (onlyMine) {
      activeFilterTags.push({ key: 'onlyMine', label: '只看我的' });
    }
    if (sortIndex > 0) {
      activeFilterTags.push({ key: 'sort', label: sortOptions[sortIndex] || '默认排序' });
    }
    if (activeStatus === 'active' && activeHealth !== 'all') {
      const h = healthOptions.find((opt) => opt.id === activeHealth);
      if (h) activeFilterTags.push({ key: 'health', label: h.label });
    }
    if (scope === 'current' && activeLocationId !== 'all') {
      const loc = locations.find((l) => l.id === activeLocationId);
      if (loc) activeFilterTags.push({ key: 'location', label: loc.name });
    }
    if (activeCategoryId !== 'all') {
      const cat = categories.find((c) => c.id === activeCategoryId);
      if (cat) activeFilterTags.push({ key: 'category', label: cat.name });
    }

    this.setData({
      filteredItems: mapped,
      activeFilterTags,
      activeFilterCount: activeFilterTags.length,
    });
  },

  onTapGridCard(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    if (this.data.selectMode) {
      this.toggleSelect(id);
      return;
    }
    this.peekItem(id);
    wx.navigateTo({ url: `/pages/item-detail/index?id=${id}` });
  },

  /** 把列表里已有的物品数据交给详情页先显示 */
  peekItem(id: string) {
    const item = this.data.items.find((i) => i._id === id);
    if (!item) return;
    const locations = this.data.spaceLocationMap[item.spaceId] || this.data.spaceLocations;
    setItemPeek({ item, locations, spaceType: this.data.scope === 'all' ? undefined : this.data.spaceType });
  },

  onTapItemCard(e: WechatMiniprogram.CustomEvent) {
    const item = e.detail.item as InventoryItem;
    if (!item || !item._id) return;
    this.peekItem(item._id);
    wx.navigateTo({
      url: `/pages/item-detail/index?id=${item._id}`,
    });
  },

  onGoAdd() {
    wx.navigateTo({ url: '/pages/item-editor/index' });
  },

  clearUndo() {
    if (this._undoTimer) {
      clearTimeout(this._undoTimer);
      this._undoTimer = null;
    }
    this._undoItems = [];
    if (this.data.undoBar) this.setData({ undoBar: null });
  },

  /** 撤销条 8 秒；手指按住暂停 */
  showUndo(items: InventoryItem[], text: string) {
    this.clearUndo();
    this._undoItems = items;
    this.setData({ undoBar: { text } });
    this.startUndoTimer();
  },

  startUndoTimer() {
    if (this._undoTimer) clearTimeout(this._undoTimer);
    this._undoTimer = setTimeout(() => {
      this._undoTimer = null;
      this._undoItems = [];
      this.setData({ undoBar: null });
    }, UNDO_DURATION_MS);
  },

  onUndoTouchStart() {
    if (this._undoTimer) {
      clearTimeout(this._undoTimer);
      this._undoTimer = null;
    }
  },

  onUndoTouchEnd() {
    if (this.data.undoBar) this.startUndoTimer();
  },

  async onUndo() {
    const items = this._undoItems;
    this.clearUndo();
    if (!items.length) return;
    try {
      for (const item of items) {
        if (item._id) await updateItemStatus({ itemId: item._id, status: 'active' });
      }
      wx.showToast({ title: '已恢复', icon: 'success' });
      this.loadInventory();
    } catch (err) {
      const message = err instanceof Error ? err.message : '恢复失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  /** 列表左滑：用完 / 丢弃（丢弃需确认，计入浪费统计） */
  onSwipeAction(e: WechatMiniprogram.CustomEvent) {
    const id = String(e.detail.rowId || '');
    const item = this.data.items.find((it) => it._id === id);
    if (!item || !item._id) return;
    const itemId = item._id;
    const name = shortName(item.name);
    const run = async (status: 'consumed' | 'discarded', text: string) => {
      try {
        await updateItemStatus({ itemId, status });
        if (status === 'consumed') tapFeedback();
        this.showUndo([item], text);
        this.loadInventory();
      } catch (err) {
        const message = err instanceof Error ? err.message : '操作失败';
        wx.showToast({ title: message, icon: 'none' });
      }
    };
    if (e.detail.action === 'consume') {
      run('consumed', `已用完「${name}」· 又少浪费 1 件`);
      return;
    }
    wx.showModal({
      title: `确认丢弃「${item.name}」？`,
      content: '将计入本月浪费统计',
      confirmText: '丢弃',
      confirmColor: '#dc2626',
      success: (res) => {
        if (res.confirm) run('discarded', `已丢弃「${name}」`);
      },
    });
  },

  // ---------- 多选批量：用完 / 丢弃 / 移动 ----------
  onToggleSelectMode() {
    const next = !this.data.selectMode;
    this.setData({ selectMode: next, selectedMap: {}, selectedCount: 0 });
  },

  onTapSelectOverlay(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (id) this.toggleSelect(id);
  },

  toggleSelect(id: string) {
    const map = { ...this.data.selectedMap, [id]: !this.data.selectedMap[id] };
    this.setData({ selectedMap: map, selectedCount: Object.keys(map).filter((k) => map[k]).length });
  },

  onSelectAll() {
    const allOn = this.data.selectedCount === this.data.filteredItems.length;
    const map: Record<string, boolean> = {};
    if (!allOn) {
      this.data.filteredItems.forEach((it) => {
        if (it._id) map[it._id] = true;
      });
    }
    this.setData({ selectedMap: map, selectedCount: allOn ? 0 : Object.keys(map).length });
  },

  selectedIds(): string[] {
    const map = this.data.selectedMap;
    return Object.keys(map).filter((k) => map[k]);
  },

  async onBatchStatus(e: WechatMiniprogram.BaseEvent) {
    const status = String(e.currentTarget.dataset.status || '') as 'consumed' | 'discarded';
    const ids = this.selectedIds();
    if (ids.length === 0 || this.data.batchBusy) return;
    if (status === 'discarded') {
      const res = await wx.showModal({
        title: `丢弃 ${ids.length} 件？`,
        content: '会计入本月浪费统计，8 秒内可撤销',
        confirmText: '丢弃',
        confirmColor: '#dc2626',
      });
      if (!res.confirm) return;
    }
    const snapshot = this.data.items.filter((it) => it._id && ids.includes(it._id));
    this.setData({ batchBusy: true });
    try {
      const out = await batchUpdateItemStatus(ids, status);
      tapFeedback();
      const verb = status === 'consumed' ? '已用完' : '已丢弃';
      const extra = out.autoRestockedCount > 0 ? ` · ${out.autoRestockedCount} 件常备品已加入待购` : '';
      this.setData({ selectMode: false, selectedMap: {}, selectedCount: 0 });
      this.showUndo(snapshot, `${verb} ${out.okCount} 件${extra}`);
      this.loadInventory();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ batchBusy: false });
    }
  },

  onOpenMoveSheet() {
    if (this.data.selectedCount === 0) return;
    this.setData({ showMoveSheet: true });
  },

  onCloseMoveSheet() {
    this.setData({ showMoveSheet: false });
  },

  async onBatchMove(e: WechatMiniprogram.BaseEvent) {
    const locId = String(e.currentTarget.dataset.id || '');
    const ids = this.selectedIds();
    if (!locId || ids.length === 0 || this.data.batchBusy) return;
    this.setData({ batchBusy: true });
    try {
      const out = await batchMoveItems(ids, locId);
      wx.showToast({
        title: `已移动 ${out.okCount} 件到「${getLocationName(locId, this.data.spaceLocations)}」`,
        icon: 'none',
      });
      this.setData({ showMoveSheet: false, selectMode: false, selectedMap: {}, selectedCount: 0 });
      this.loadInventory();
    } catch (err) {
      const message = err instanceof Error ? err.message : '移动失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ batchBusy: false });
    }
  },
});
