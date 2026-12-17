import { DEFAULT_REMIND_HOUR } from '../../constants/config';
import { getCategoryName, getSpaceTypeLabel, SUBSCRIBE_QUOTA_MAX } from '../../constants/presets';
import { FamilySpace, MonthlyStats, NotificationLog } from '../../models/types';
import { isCloudReady } from '../../services/cloud';
import { getMonthlyStats, importLocalBundle, listItems } from '../../services/item.service';
import { localDb, resetLocalStore } from '../../services/local-db';
import {
  initUserProfile,
  listMySpaces,
  listNotificationLogs,
  testWebhook,
  updateRemindConfig,
  updateUserProfile,
} from '../../services/space.service';
import { requestAndAccumulateSubscribeQuota } from '../../services/subscribe.service';
import { getCurrentYearMonth } from '../../utils/date';
import { deleteCloudFileSafe, persistLocalImage } from '../../utils/media';
import { invalidateProfileCache } from '../../services/profile-cache';

const HOURS = Array.from({ length: 15 }, (_, idx) => `${idx + 7 < 10 ? `0${idx + 7}` : idx + 7}:00`);

interface SpaceRemindRow {
  spaceId: string;
  name: string;
  ruleText: string;
  enabled: boolean;
}

interface TrendBarView {
  yearMonth: string;
  label: string;
  total: number;
  heightPct: number;
  barTone: 'normal' | 'low' | 'empty' | 'before';
  rateText: string;
}

interface WasteCategoryView {
  categoryId: string;
  name: string;
  consumedCount: number;
  discardedCount: number;
}

interface NotificationLogView extends NotificationLog {
  timeText: string;
  channelLabel: string;
}

function shiftYearMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  const yy = d.getFullYear();
  const mm = d.getMonth() + 1;
  return `${yy}-${mm < 10 ? `0${mm}` : mm}`;
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * 连续零浪费周数：从本周往前数，每周没有「过期丢弃」就 +1。
 * 只数到最早一条用完/丢弃记录所在的那周，避免新用户凭空显示「连续 12 周」。
 */
function countZeroWasteWeeks(discardedAt: number[], earliestResolvedAt: number | null, now = Date.now()): number {
  if (earliestResolvedAt === null) return 0;
  const d = new Date(now);
  const dayIdx = (d.getDay() + 6) % 7; // 周一为 0
  const weekStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayIdx).getTime();
  let weeks = 0;
  for (let k = 0; k < 52; k += 1) {
    const start = weekStart - k * WEEK_MS;
    const end = start + WEEK_MS;
    if (end <= earliestResolvedAt) break;
    if (discardedAt.some((t) => t >= start && t < end)) break;
    weeks += 1;
  }
  return weeks;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

Page({
  data: {
    loaded: false,
    isCloud: false,
    openid: '',
    nickName: '新鲜主理人',
    nickDraft: '',
    showNickModal: false,
    avatarUrl: '',
    spaceId: '',
    spaceName: '我的小家',
    spaceCount: 1,
    statsScope: 'current' as 'current' | 'all',
    statsMonth: getCurrentYearMonth(),
    canNextMonth: false,
    remindEnabled: true,
    hours: HOURS,
    hourIndex: DEFAULT_REMIND_HOUR - 7,
    subscribeQuota: 0,
    quotaMax: SUBSCRIBE_QUOTA_MAX,
    webhookUrl: '',
    mutedSpaceIds: [] as string[],
    spaceRemindRows: [] as SpaceRemindRow[],
    stats: {
      yearMonth: '',
      consumedCount: 0,
      discardedCount: 0,
      activeCount: 0,
      timelyRate: null,
    } as MonthlyStats,
    timelyRateText: '—',
    ringDeg: 0,
    ringTone: 'empty' as 'good' | 'mid' | 'low' | 'empty',
    zeroWasteWeeks: 0,
    remindExpanded: false,
    trendBars: [] as TrendBarView[],
    trendCaption: '柱高 = 及时消耗率',
    valueText: '',
    wasteCategoryRows: [] as WasteCategoryView[],
    showStatsDetail: false,
    showAdvancedModal: false,
    showLogsModal: false,
    notificationLogs: [] as NotificationLogView[],
    hasLocalData: false,
    busy: false,
  },

  onLoad() {
    // Cloud mode is known before the profile loads; set it now so cloud-only labels never flash.
    this.setData({ isCloud: isCloudReady() });
  },

  onShow() {
    this.loadProfile();
  },

  async onPullDownRefresh() {
    // 下拉刷新时强制重新取用户资料，不用内存缓存
    invalidateProfileCache();
    try {
      await this.loadProfile();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  formatStatsView(stats: MonthlyStats): {
    timelyRateText: string;
    ringDeg: number;
    ringTone: 'good' | 'mid' | 'low' | 'empty';
    trendBars: TrendBarView[];
    wasteCategoryRows: WasteCategoryView[];
    trendCaption: string;
    valueText: string;
  } {
    const timelyRateText = stats.timelyRate === null ? '—' : `${stats.timelyRate}%`;
    const ringDeg = stats.timelyRate === null ? 0 : Math.round(stats.timelyRate * 3.6);
    const ringTone: 'good' | 'mid' | 'low' | 'empty' =
      stats.timelyRate === null ? 'empty' : stats.timelyRate >= 80 ? 'good' : stats.timelyRate >= 50 ? 'mid' : 'low';
    const trend = stats.trend || [];
    // 开始记录之前的月份画成虚线占位，不让「没数据」看起来像「0%」
    const firstYm = stats.firstDataYearMonth || '';
    const trendBars: TrendBarView[] = trend.map((t) => {
      const total = t.consumedCount + t.discardedCount;
      const before = !firstYm || t.yearMonth < firstYm;
      const heightPct = before ? 100 : t.timelyRate === null ? 6 : Math.max(6, t.timelyRate);
      const barTone: TrendBarView['barTone'] = before
        ? 'before'
        : t.timelyRate === null
        ? 'empty'
        : t.timelyRate < 50
        ? 'low'
        : 'normal';
      return {
        yearMonth: t.yearMonth,
        label: t.label,
        total,
        heightPct,
        barTone,
        rateText: before ? '' : t.timelyRate === null ? '-' : `${t.timelyRate}%`,
      };
    });
    let trendCaption = '柱高 = 及时消耗率';
    if (firstYm && trend.length > 0 && firstYm > trend[0].yearMonth) {
      trendCaption = `从 ${Number(firstYm.slice(5))} 月开始记录 · 柱高 = 及时消耗率`;
    } else if (!firstYm) {
      trendCaption = '还没有用完或丢弃记录，标记后这里会出现趋势';
    }
    const cv = stats.consumedValue || 0;
    const dv = stats.discardedValue || 0;
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
    // 只显示有金额的那一半：丢弃的东西没填价格时，不写「浪费 ¥0」误导人
    const valueParts: string[] = [];
    if (cv > 0) valueParts.push(`本月及时用完 ¥${fmt(cv)}`);
    if (dv > 0) valueParts.push(`浪费 ¥${fmt(dv)}`);
    const valueText = valueParts.join(' · ');
    const wasteCategoryRows: WasteCategoryView[] = (stats.wasteByCategory || [])
      .slice(0, 4)
      .map((c) => ({
        categoryId: c.categoryId,
        name: getCategoryName(c.categoryId),
        consumedCount: c.consumedCount,
        discardedCount: c.discardedCount,
      }));
    // 有记录的月份不到 2 个时，趋势图只有一根柱子加一排空柱，没意义，先不显示
    const dataMonths = trendBars.filter((b) => b.barTone !== 'before').length;
    const visibleTrendBars = firstYm && dataMonths >= 2 ? trendBars : [];
    return { timelyRateText, ringDeg, ringTone, trendBars: visibleTrendBars, wasteCategoryRows, trendCaption, valueText };
  },

  async loadProfile() {
    try {
      const app = getApp<IAppOption>();
      const [{ user, space }, spacesRes] = await Promise.all([initUserProfile(), listMySpaces()]);
      const spaceId = space._id || '';
      app.globalData.openid = user.openid;
      app.globalData.currentSpaceId = spaceId;

      const currentMonth = getCurrentYearMonth();
      const statsMonth = this.data.statsMonth || currentMonth;
      const effectiveScope = spacesRes.spaces.length > 1 ? this.data.statsScope : 'current';
      const stats = await getMonthlyStats(
        effectiveScope === 'all' ? 'all' : spaceId,
        statsMonth
      );
      const remindHour = user.remindConfig?.remindHour ?? DEFAULT_REMIND_HOUR;
      const clampedIndex = Math.max(0, Math.min(HOURS.length - 1, remindHour - 7));
      const mutedIds = user.remindConfig?.mutedSpaceIds || [];

      const spaceRemindRows: SpaceRemindRow[] = spacesRes.spaces.map((sp: FamilySpace) => {
        const sid = sp._id || '';
        const ruleText =
          sp.spaceType === 'shared'
            ? `${getSpaceTypeLabel(sp.spaceType)} · 仅推我的与公用`
            : `${getSpaceTypeLabel(sp.spaceType)} · 推送全部物品`;
        return {
          spaceId: sid,
          name: sp.name,
          ruleText,
          enabled: !mutedIds.includes(sid),
        };
      });

      const statsView = this.formatStatsView(stats);

      // 勋章：连续零浪费周数（只统计当前统计范围）
      const scopeSpaceId = effectiveScope === 'all' ? 'all' : spaceId;
      let zeroWasteWeeks = 0;
      try {
        const [consumedRes, discardedRes] = await Promise.all([
          listItems({ spaceId: scopeSpaceId, status: 'consumed', onlyMine: false }),
          listItems({ spaceId: scopeSpaceId, status: 'discarded', onlyMine: false }),
        ]);
        const resolvedTimes = [...consumedRes.items, ...discardedRes.items]
          .map((it) => Number(it.resolvedAt || 0))
          .filter((t) => t > 0);
        const discardedAt = discardedRes.items.map((it) => Number(it.resolvedAt || 0)).filter((t) => t > 0);
        zeroWasteWeeks = countZeroWasteWeeks(
          discardedAt,
          resolvedTimes.length > 0 ? Math.min(...resolvedTimes) : null
        );
      } catch (err) {
        console.warn('统计零浪费周数失败', err);
      }

      this.setData({
        loaded: true,
        isCloud: isCloudReady(),
        openid: user.openid,
        nickName: user.nickName || '新鲜主理人',
        avatarUrl: user.avatarUrl || '',
        spaceId,
        spaceName: space.name,
        spaceCount: spacesRes.spaces.length,
        statsScope: effectiveScope,
        statsMonth,
        canNextMonth: statsMonth < currentMonth,
        remindEnabled: user.remindConfig?.enabled ?? true,
        hourIndex: clampedIndex,
        subscribeQuota: user.subscribeQuota,
        webhookUrl: user.remindConfig?.webhookUrl || '',
        mutedSpaceIds: mutedIds,
        spaceRemindRows,
        stats,
        ...statsView,
        zeroWasteWeeks,
        hasLocalData: localDb.hasLocalExportData(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载个人中心失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  async onChooseAvatar(e: WechatMiniprogram.CustomEvent) {
    const tempPath = e.detail?.avatarUrl;
    if (!tempPath || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const prevAvatar = this.data.avatarUrl;
      let nextAvatarUrl = tempPath;
      if (isCloudReady()) {
        const cloudPath = `avatars/${this.data.openid || 'user'}_${Date.now()}.jpg`;
        const uploaded = await wx.cloud.uploadFile({ cloudPath, filePath: tempPath });
        nextAvatarUrl = uploaded.fileID;
      } else {
        nextAvatarUrl = await persistLocalImage(tempPath);
      }

      await updateUserProfile({ avatarUrl: nextAvatarUrl });
      if (prevAvatar && prevAvatar !== nextAvatarUrl) {
        await deleteCloudFileSafe(prevAvatar);
      }
      this.setData({ avatarUrl: nextAvatarUrl });
      wx.showToast({ title: '头像已更新', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '更新头像失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onOpenNickModal() {
    this.setData({
      showNickModal: true,
      nickDraft: this.data.nickName,
    });
  },

  onCloseNickModal() {
    this.setData({ showNickModal: false });
  },

  onNickDraftInput(e: WechatMiniprogram.Input) {
    this.setData({ nickDraft: e.detail.value });
  },

  async onSaveNickName() {
    const name = this.data.nickDraft.trim();
    if (!name) {
      wx.showToast({ title: '昵称不能为空', icon: 'none' });
      return;
    }
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await updateUserProfile({ nickName: name });
      this.setData({ nickName: name, showNickModal: false });
      wx.showToast({ title: '昵称已更新', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '更新失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async refreshMonthlyStats(scope: 'current' | 'all', yearMonth: string) {
    try {
      const stats = await getMonthlyStats(scope === 'all' ? 'all' : this.data.spaceId, yearMonth);
      const statsView = this.formatStatsView(stats);

      // 勋章：连续零浪费周数（只统计当前统计范围）
      const scopeSpaceId = scope === 'all' ? 'all' : this.data.spaceId;
      let zeroWasteWeeks = 0;
      try {
        const [consumedRes, discardedRes] = await Promise.all([
          listItems({ spaceId: scopeSpaceId, status: 'consumed', onlyMine: false }),
          listItems({ spaceId: scopeSpaceId, status: 'discarded', onlyMine: false }),
        ]);
        const resolvedTimes = [...consumedRes.items, ...discardedRes.items]
          .map((it) => Number(it.resolvedAt || 0))
          .filter((t) => t > 0);
        const discardedAt = discardedRes.items.map((it) => Number(it.resolvedAt || 0)).filter((t) => t > 0);
        zeroWasteWeeks = countZeroWasteWeeks(
          discardedAt,
          resolvedTimes.length > 0 ? Math.min(...resolvedTimes) : null
        );
      } catch (err) {
        console.warn('统计零浪费周数失败', err);
      }
      this.setData({
        statsScope: scope,
        statsMonth: yearMonth,
        canNextMonth: yearMonth < getCurrentYearMonth(),
        stats,
        ...statsView,
        zeroWasteWeeks,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载统计失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onToggleRemindExpanded() {
    this.setData({ remindExpanded: !this.data.remindExpanded });
  },

  onToggleStatsDetail() {
    this.setData({ showStatsDetail: !this.data.showStatsDetail });
  },

  onOpenAdvancedModal() {
    this.setData({ showAdvancedModal: true });
  },

  onCloseAdvancedModal() {
    this.setData({ showAdvancedModal: false });
  },

  async onStatsScopeChange(e: WechatMiniprogram.BaseEvent) {
    const scope = String(e.currentTarget.dataset.scope || 'current') as 'current' | 'all';
    if (scope === this.data.statsScope) return;
    await this.refreshMonthlyStats(scope, this.data.statsMonth);
  },

  async onPrevMonth() {
    const nextYm = shiftYearMonth(this.data.statsMonth, -1);
    await this.refreshMonthlyStats(this.data.statsScope, nextYm);
  },

  async onNextMonth() {
    if (!this.data.canNextMonth) return;
    const currentMonth = getCurrentYearMonth();
    const nextYm = shiftYearMonth(this.data.statsMonth, 1);
    if (nextYm > currentMonth) return;
    await this.refreshMonthlyStats(this.data.statsScope, nextYm);
  },

  onToggleRemind(e: WechatMiniprogram.SwitchChange) {
    this.setData({ remindEnabled: Boolean(e.detail.value) }, () => this.syncRemindConfig());
  },

  onHourChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ hourIndex: Number(e.detail.value) }, () => this.syncRemindConfig());
  },

  onToggleSpaceMute(e: WechatMiniprogram.SwitchChange) {
    const sid = String(e.currentTarget.dataset.id || '');
    const enabled = Boolean(e.detail.value);
    const mutedSet = new Set(this.data.mutedSpaceIds);
    if (enabled) mutedSet.delete(sid);
    else mutedSet.add(sid);

    const mutedSpaceIds = Array.from(mutedSet);
    const spaceRemindRows = this.data.spaceRemindRows.map((row) =>
      row.spaceId === sid ? { ...row, enabled } : row
    );
    this.setData({ mutedSpaceIds, spaceRemindRows }, () => this.syncRemindConfig());
  },

  onWebhookInput(e: WechatMiniprogram.Input) {
    this.setData({ webhookUrl: e.detail.value });
  },

  async onSaveWebhook() {
    await this.syncRemindConfig();
  },

  async onTestWebhook() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await testWebhook(this.data.webhookUrl.trim());
      wx.showToast({
        title: res.message || (res.sent ? '测试通知已发送' : '发送失败'),
        icon: res.sent ? 'success' : 'none',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '测试推送失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async syncRemindConfig() {
    try {
      await updateRemindConfig({
        enabled: this.data.remindEnabled,
        remindHour: this.data.hourIndex + 7,
        webhookUrl: this.data.webhookUrl.trim(),
        mutedSpaceIds: this.data.mutedSpaceIds,
      });
      wx.showToast({ title: '提醒设置已保存', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  async onOpenLogsModal() {
    try {
      const res = await listNotificationLogs(20);
      const notificationLogs: NotificationLogView[] = res.logs.map((log) => ({
        ...log,
        timeText: formatTimeShort(log.sentAt),
        channelLabel: log.channel === 'webhook' ? '群机器人' : '微信订阅',
      }));
      this.setData({ showAdvancedModal: false, showLogsModal: true, notificationLogs });
    } catch (err) {
      const message = err instanceof Error ? err.message : '读取推送记录失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onCloseLogsModal() {
    this.setData({ showLogsModal: false });
  },

  async onAddQuota() {
    if (this.data.subscribeQuota >= SUBSCRIBE_QUOTA_MAX) {
      wx.showToast({ title: `已攒满 ${SUBSCRIBE_QUOTA_MAX} 次，够用约一个月`, icon: 'none' });
      return;
    }
    const res = await requestAndAccumulateSubscribeQuota(true);
    if (res.accepted) {
      const nextQuota =
        typeof res.subscribeQuota === 'number' ? res.subscribeQuota : this.data.subscribeQuota + 1;
      this.setData({ subscribeQuota: nextQuota });
      wx.showToast({ title: '提醒次数 +1', icon: 'none' });
      return;
    }
    wx.showToast({ title: '未获得授权，可稍后再试', icon: 'none' });
  },

  onExportLocalJson() {
    const payload = localDb.exportLocalBundle();
    wx.setClipboardData({
      data: JSON.stringify(payload, null, 2),
      success: () => {
        // 首页「备份提醒」据此判断多久没备份了
        try {
          wx.setStorageSync('fk_last_backup_at', Date.now());
        } catch (err) {
          console.warn('记录备份时间失败', err);
        }
        wx.showToast({ title: '备份已复制，可粘贴到备忘录保存', icon: 'none' });
      },
    });
  },

  onMigrateLocalToCloud() {
    if (!this.data.isCloud || this.data.busy) return;
    const bundle = localDb.exportLocalBundle({ excludeSamples: true });
    wx.showModal({
      title: '迁移本机数据到云端',
      content: `将本机 ${bundle.spaces.length} 个空间、${bundle.items.length} 条物品与 ${bundle.shoppingList.length} 条待购记录导入云端（自动去重），确认继续？`,
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          const out = await importLocalBundle(bundle);
          localDb.markLocalMigrated();
          this.setData({ hasLocalData: false });
          wx.showToast({
            title: `导入 ${out.importedItems} 物品/${out.importedShopping} 待购`,
            icon: 'none',
          });
          this.loadProfile();
        } catch (err) {
          const message = err instanceof Error ? err.message : '迁移失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onGoHistory() {
    wx.navigateTo({ url: '/pages/inventory/index?status=consumed' });
  },

  onGoFamily() {
    wx.navigateTo({ url: '/pages/family/index' });
  },

  onResetDemo() {
    wx.showModal({
      title: '恢复示例数据',
      content: '将本机「我的小家」与「公司茶水间」恢复为初始示例记录，确认继续？',
      success: (res) => {
        if (!res.confirm) return;
        resetLocalStore();
        this.setData({ showAdvancedModal: false });
        this.loadProfile();
        wx.showToast({ title: '已恢复示例数据', icon: 'success' });
      },
    });
  },
});
