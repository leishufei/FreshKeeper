import {
  DEFAULT_LOCATIONS,
  getZoneIconPath,
  inferZoneTone,
  getSpaceTemplate,
  getSpaceTypeLabel,
  SPACE_TEMPLATES,
  TRAY_THEME_OPTIONS,
} from '../../constants/presets';
import {
  SpaceMemberInfo,
  SpaceSummaryItem,
  SpaceTemplateId,
  SpaceType,
  StorageLocation,
  TrayTheme,
} from '../../models/types';
import {
  createInviteCode,
  createSpace,
  getCurrentSpace,
  initUserProfile,
  joinSpace,
  leaveSpace,
  listMySpaces,
  removeSpaceMember,
  switchSpace,
  transferSpaceOwner,
  updateLocations,
  updateSpaceMeta,
} from '../../services/space.service';

import { getZoneIconFile, isKnownZoneIcon, ZONE_ICONS } from '../../constants/icons';

const SPACE_TYPE_SEQUENCE: SpaceType[] = ['family', 'shared', 'personal'];

interface ZoneIconChoice {
  key: string;
  name: string;
  path: string;
}

/** 收纳格列表左侧的分区图标（颜色跟随色调） */
function buildLocIcons(locs: StorageLocation[]): Record<string, { tone: string; path: string }> {
  const map: Record<string, { tone: string; path: string }> = {};
  for (const loc of locs || []) {
    const tone = inferZoneTone(loc);
    map[loc.id] = { tone, path: getZoneIconPath(tone, loc) };
  }
  return map;
}

Page({
  data: {
    currentOpenid: '',
    isOwner: true,
    busy: false,
    spaceId: '',
    spaceName: '我的小家',
    editSpaceName: '',
    spaceType: 'family' as SpaceType,
    spaceTypeLabel: getSpaceTypeLabel('family'),
    spaceSummaries: [] as SpaceSummaryItem[],
    members: [] as SpaceMemberInfo[],
    locations: DEFAULT_LOCATIONS as StorageLocation[],
    inviteCode: '',
    inputCode: '',

    // 弹窗开关
    showRenameModal: false,
    showInviteModal: false,
    showCreateSpaceModal: false,
    showJoinModal: false,
    showAddLocModal: false,

    // 新建空间
    newSpaceName: '',
    spaceTemplates: SPACE_TEMPLATES,
    newSpaceTemplateId: 'office' as SpaceTemplateId,

    // 新增收纳格
    themeOptions: TRAY_THEME_OPTIONS,
    newLocName: '',
    newLocGroup: '',
    newLocSubtitle: '',
    newLocTheme: 'neutral' as TrayTheme,

    // 编辑收纳格弹窗
    editingLocIndex: -1,
    editLocName: '',
    editLocGroup: '',
    editLocSubtitle: '',
    editLocTheme: 'neutral' as TrayTheme,

    // 分区图标
    locIcons: {} as Record<string, { tone: string; path: string }>,
    newLocIconKey: '',
    editLocIconKey: '',
    iconChoices: [] as ZoneIconChoice[],
    autoIconPath: '',
  },

  onLoad(query: Record<string, string | undefined>) {
    if (query.inviteCode) {
      const code = String(query.inviteCode).slice(0, 6);
      this.setData({ inputCode: code, showJoinModal: true });
      wx.showToast({ title: '已填入邀请码，请点击确认加入', icon: 'none' });
    }
  },

  onShow() {
    this.loadSpace();
  },

  async loadSpace() {
    try {
      const app = getApp<IAppOption>();
      let spaceId = app.globalData.currentSpaceId;
      let openid = app.globalData.openid;
      if (!spaceId || !openid) {
        const profile = await initUserProfile();
        spaceId = spaceId || profile.space._id || '';
        openid = profile.user.openid;
        app.globalData.currentSpaceId = spaceId;
        app.globalData.openid = openid;
      }

      const [res, spacesRes] = await Promise.all([getCurrentSpace(spaceId), listMySpaces()]);
      const isOwner = res.space.ownerOpenid === openid;
      const spaceType = (res.space.spaceType || 'family') as SpaceType;

      this.setData({
        currentOpenid: openid,
        isOwner,
        spaceId: res.space._id || spaceId,
        spaceName: res.space.name,
        editSpaceName: res.space.name,
        spaceType,
        spaceTypeLabel: getSpaceTypeLabel(spaceType),
        spaceSummaries: spacesRes.summaries.map((s) => ({ ...s, spaceId: s.space._id || '' })),
        members: res.members || [],
        locations: res.space.locations || DEFAULT_LOCATIONS,
        locIcons: buildLocIcons(res.space.locations || DEFAULT_LOCATIONS),
        inviteCode: res.space.inviteCode || '',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载空间失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  async onSwitchSpace(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id || id === this.data.spaceId || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await switchSpace(id);
      const app = getApp<IAppOption>();
      app.globalData.currentSpaceId = id;
      await this.loadSpace();
      wx.showToast({ title: '已切换空间', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '切换空间失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onOpenRenameModal() {
    if (!this.data.isOwner) return;
    this.setData({
      showRenameModal: true,
      editSpaceName: this.data.spaceName,
    });
  },

  onCloseRenameModal() {
    this.setData({ showRenameModal: false });
  },

  onOpenInviteModal() {
    this.setData({ showInviteModal: true });
  },

  onCloseInviteModal() {
    this.setData({ showInviteModal: false });
  },

  onOpenCreateSpaceModal() {
    this.setData({ showCreateSpaceModal: true, newSpaceName: '' });
  },

  onCloseCreateSpaceModal() {
    this.setData({ showCreateSpaceModal: false });
  },

  onOpenJoinModal() {
    this.setData({ showJoinModal: true });
  },

  onCloseJoinModal() {
    this.setData({ showJoinModal: false });
  },

  onOpenAddLocModal() {
    if (!this.data.isOwner) return;
    this.setData({
      showAddLocModal: true,
      newLocName: '',
      newLocGroup: '',
      newLocSubtitle: '',
      newLocTheme: 'neutral',
      newLocIconKey: '',
    }, () => this.refreshIconChoices('new'));
  },

  onCloseAddLocModal() {
    this.setData({ showAddLocModal: false });
  },

  onNewSpaceNameInput(e: WechatMiniprogram.Input) {
    this.setData({ newSpaceName: e.detail.value });
  },

  onSelectTemplate(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || 'office') as SpaceTemplateId;
    this.setData({ newSpaceTemplateId: id });
  },

  async onCreateSpace() {
    if (this.data.busy) return;
    const name = this.data.newSpaceName.trim();
    if (!name) {
      wx.showToast({ title: '请输入空间名称', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    try {
      const tpl = getSpaceTemplate(this.data.newSpaceTemplateId);
      const res = await createSpace({
        name,
        templateId: tpl.id,
        spaceType: tpl.defaultSpaceType,
      });
      const app = getApp<IAppOption>();
      app.globalData.currentSpaceId = res.space._id || '';
      this.setData({ newSpaceName: '', showCreateSpaceModal: false });
      await this.loadSpace();
      wx.showToast({ title: `已创建「${name}」`, icon: 'none' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '创建失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onSpaceNameInput(e: WechatMiniprogram.Input) {
    this.setData({ editSpaceName: e.detail.value });
  },

  async onSaveSpaceName() {
    if (!this.data.isOwner || this.data.busy) return;
    const name = this.data.editSpaceName.trim();
    if (!name) {
      wx.showToast({ title: '空间名称不能为空', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    try {
      await updateSpaceMeta(this.data.spaceId, { name });
      this.setData({ showRenameModal: false });
      await this.loadSpace();
      wx.showToast({ title: '空间名称已更新', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '更新失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onTapSpaceTypeRow() {
    if (!this.data.isOwner || this.data.busy) return;
    wx.showActionSheet({
      itemList: ['家庭共享', '合租/同事', '个人私密'],
      success: async (res) => {
        const nextType = SPACE_TYPE_SEQUENCE[res.tapIndex];
        if (!nextType || nextType === this.data.spaceType) return;
        this.setData({ busy: true });
        try {
          await updateSpaceMeta(this.data.spaceId, { spaceType: nextType });
          await this.loadSpace();
          wx.showToast({ title: '协作模式已切换', icon: 'success' });
        } catch (err) {
          const message = err instanceof Error ? err.message : '切换失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onTapMember(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.isOwner || this.data.busy) return;
    const targetOpenid = String(e.currentTarget.dataset.openid || '');
    const nickName = String(e.currentTarget.dataset.name || '该成员');
    if (!targetOpenid || targetOpenid === this.data.currentOpenid) return;

    wx.showActionSheet({
      itemList: [`移交创建者给「${nickName}」`, `将「${nickName}」移出空间`],
      success: async (res) => {
        if (res.tapIndex === 0) {
          this.setData({ busy: true });
          try {
            await transferSpaceOwner(this.data.spaceId, targetOpenid);
            await this.loadSpace();
            wx.showToast({ title: '已移交创建者权限', icon: 'none' });
          } catch (err) {
            const message = err instanceof Error ? err.message : '操作失败';
            wx.showToast({ title: message, icon: 'none' });
          } finally {
            this.setData({ busy: false });
          }
        } else if (res.tapIndex === 1) {
          wx.showModal({
            title: '移出成员',
            content: `确认将「${nickName}」移出当前空间？`,
            confirmColor: '#dc2626',
            success: async (confirmRes) => {
              if (!confirmRes.confirm) return;
              this.setData({ busy: true });
              try {
                await removeSpaceMember(this.data.spaceId, targetOpenid);
                await this.loadSpace();
                wx.showToast({ title: '已移出该成员', icon: 'success' });
              } catch (err) {
                const message = err instanceof Error ? err.message : '移出失败';
                wx.showToast({ title: message, icon: 'none' });
              } finally {
                this.setData({ busy: false });
              }
            },
          });
        }
      },
    });
  },

  onCodeInput(e: WechatMiniprogram.Input) {
    this.setData({ inputCode: e.detail.value });
  },

  async onGenerateInvite() {
    if (!this.data.isOwner || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await createInviteCode(this.data.spaceId);
      this.setData({ inviteCode: res.inviteCode });
      wx.showToast({ title: '已生成新邀请码', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '刷新失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onCopyInviteCode() {
    if (!this.data.inviteCode) {
      wx.showToast({ title: '暂无邀请码', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: this.data.inviteCode,
      success: () => {
        wx.showToast({ title: '邀请码已复制', icon: 'success' });
      },
    });
  },

  async onJoinSpace() {
    if (this.data.busy) return;
    const code = this.data.inputCode.trim();
    if (!/^\d{6}$/.test(code)) {
      wx.showToast({ title: '请输入 6 位数字邀请码', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    try {
      const res = await joinSpace(code);
      const app = getApp<IAppOption>();
      app.globalData.currentSpaceId = res.space._id || '';
      this.setData({ inputCode: '', showJoinModal: false });
      await this.loadSpace();
      wx.showToast({ title: '已加入共享空间', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加入失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onLeaveSpace() {
    if (this.data.busy) return;
    if (this.data.spaceSummaries.length <= 1) {
      wx.showToast({ title: '至少需要保留 1 个空间', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '退出 / 删除空间',
      content: `确认退出「${this.data.spaceName}」？若你是唯一成员，该空间及内部记录将被移除。`,
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          const out = await leaveSpace(this.data.spaceId);
          const app = getApp<IAppOption>();
          app.globalData.currentSpaceId = out.nextSpaceId;
          await this.loadSpace();
          wx.showToast({ title: '已切换至其他空间', icon: 'none' });
        } catch (err) {
          const message = err instanceof Error ? err.message : '退出失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onNewLocNameInput(e: WechatMiniprogram.Input) {
    this.setData({ newLocName: e.detail.value }, () => this.refreshIconChoices('new'));
  },

  onNewLocGroupInput(e: WechatMiniprogram.Input) {
    this.setData({ newLocGroup: e.detail.value });
  },

  onNewLocSubtitleInput(e: WechatMiniprogram.Input) {
    this.setData({ newLocSubtitle: e.detail.value });
  },

  onSelectTheme(e: WechatMiniprogram.BaseEvent) {
    const theme = String(e.currentTarget.dataset.id || 'neutral') as TrayTheme;
    this.setData({ newLocTheme: theme }, () => this.refreshIconChoices('new'));
  },

  async onAddLocation() {
    if (!this.data.isOwner) {
      wx.showToast({ title: '仅空间创建者可管理收纳格', icon: 'none' });
      return;
    }
    if (this.data.busy) return;
    const name = this.data.newLocName.trim();
    if (!name) {
      wx.showToast({ title: '请输入收纳格名称', icon: 'none' });
      return;
    }
    const nextLocations: StorageLocation[] = [
      ...this.data.locations,
      {
        id: `loc_${Date.now()}`,
        name: name.slice(0, 14),
        icon: name.slice(0, 1),
        sortOrder: this.data.locations.length + 1,
        group: this.data.newLocGroup.trim().slice(0, 8) || '自定义',
        trayTheme: this.data.newLocTheme,
        subtitle: this.data.newLocSubtitle.trim().slice(0, 12),
        iconKey: this.data.newLocIconKey || undefined,
      },
    ];
    this.setData({ busy: true });
    try {
      const res = await updateLocations(this.data.spaceId, nextLocations);
      this.setData({
        locations: res.locations,
        locIcons: buildLocIcons(res.locations),
        showAddLocModal: false,
        newLocName: '',
        newLocGroup: '',
        newLocSubtitle: '',
      });
      wx.showToast({ title: '已添加收纳格', icon: 'success' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '添加失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onMoveLocationOrder(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.isOwner || this.data.busy) return;
    const index = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const target = index + delta;
    if (target < 0 || target >= this.data.locations.length) return;

    const copy = this.data.locations.map((l) => ({ ...l }));
    const [picked] = copy.splice(index, 1);
    copy.splice(target, 0, picked);
    const reindexed = copy.map((l, idx) => ({ ...l, sortOrder: idx + 1 }));

    this.setData({ busy: true });
    try {
      const res = await updateLocations(this.data.spaceId, reindexed);
      this.setData({ locations: res.locations, locIcons: buildLocIcons(res.locations) });
    } catch (err) {
      const message = err instanceof Error ? err.message : '排序失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onOpenEditLocation(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.isOwner) return;
    const idx = Number(e.currentTarget.dataset.index);
    const loc = this.data.locations[idx];
    if (!loc) return;
    this.setData({
      editingLocIndex: idx,
      editLocName: loc.name,
      editLocGroup: loc.group || '默认',
      editLocSubtitle: loc.subtitle || '',
      editLocTheme: loc.trayTheme || 'neutral',
      editLocIconKey: isKnownZoneIcon(loc.iconKey) ? String(loc.iconKey) : '',
    }, () => this.refreshIconChoices('edit'));
  },

  /** 图标候选：用当前色调渲染，所见即所得；「自动」按名称匹配 */
  refreshIconChoices(mode: 'new' | 'edit') {
    const name = mode === 'new' ? this.data.newLocName : this.data.editLocName;
    const theme = mode === 'new' ? this.data.newLocTheme : this.data.editLocTheme;
    const id = mode === 'new' ? 'loc_new' : this.data.locations[this.data.editingLocIndex]?.id || 'loc_edit';
    const tone = inferZoneTone({ id, name, trayTheme: theme });
    this.setData({
      iconChoices: ZONE_ICONS.map((z) => ({ key: z.key, name: z.name, path: getZoneIconFile(z.key, tone) })),
      autoIconPath: getZoneIconPath(tone, { name }),
    });
  },

  onPickNewLocIcon(e: WechatMiniprogram.BaseEvent) {
    this.setData({ newLocIconKey: String(e.currentTarget.dataset.key || '') });
  },

  onPickEditLocIcon(e: WechatMiniprogram.BaseEvent) {
    this.setData({ editLocIconKey: String(e.currentTarget.dataset.key || '') });
  },

  onCloseEditLocation() {
    this.setData({ editingLocIndex: -1 });
  },

  onEditLocNameInput(e: WechatMiniprogram.Input) {
    this.setData({ editLocName: e.detail.value }, () => this.refreshIconChoices('edit'));
  },

  onEditLocGroupInput(e: WechatMiniprogram.Input) {
    this.setData({ editLocGroup: e.detail.value });
  },

  onEditLocSubtitleInput(e: WechatMiniprogram.Input) {
    this.setData({ editLocSubtitle: e.detail.value });
  },

  onSelectEditTheme(e: WechatMiniprogram.BaseEvent) {
    const theme = String(e.currentTarget.dataset.id || 'neutral') as TrayTheme;
    this.setData({ editLocTheme: theme }, () => this.refreshIconChoices('edit'));
  },

  async onSaveEditLocation() {
    if (!this.data.isOwner || this.data.busy) return;
    const idx = this.data.editingLocIndex;
    const current = this.data.locations[idx];
    if (!current) return;
    const cleanName = this.data.editLocName.trim().slice(0, 14);
    if (!cleanName) {
      wx.showToast({ title: '收纳格名称不能为空', icon: 'none' });
      return;
    }

    const updated = this.data.locations.map((loc, i) =>
      i === idx
        ? {
            ...loc,
            name: cleanName,
            icon: cleanName.slice(0, 1),
            group: this.data.editLocGroup.trim().slice(0, 8) || '默认',
            subtitle: this.data.editLocSubtitle.trim().slice(0, 12),
            trayTheme: this.data.editLocTheme,
            iconKey: this.data.editLocIconKey || undefined,
          }
        : loc
    );

    this.setData({ busy: true });
    try {
      const res = await updateLocations(this.data.spaceId, updated);
      this.setData({ locations: res.locations, locIcons: buildLocIcons(res.locations), editingLocIndex: -1 });
      wx.showToast({ title: '已保存收纳格设置', icon: 'none' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onRemoveEditingLocation() {
    const loc = this.data.locations[this.data.editingLocIndex];
    if (!loc) return;
    this.confirmRemoveLocationById(loc.id, true);
  },

  confirmRemoveLocationById(id: string, closeEditModal: boolean) {
    if (!this.data.isOwner) {
      wx.showToast({ title: '仅空间创建者可移除收纳格', icon: 'none' });
      return;
    }
    if (this.data.busy) return;
    if (this.data.locations.length <= 1) {
      wx.showToast({ title: '至少保留 1 个收纳格', icon: 'none' });
      return;
    }
    const targetLoc = this.data.locations.find((loc) => loc.id === id);
    const nextLocations = this.data.locations.filter((loc) => loc.id !== id);
    const fallbackLoc = nextLocations[0];
    if (!fallbackLoc) return;

    wx.showModal({
      title: '移除收纳格',
      content: `移除「${targetLoc?.name || '该收纳格'}」后，其中已录入的物品将自动迁移到「${fallbackLoc.name}」。确认继续？`,
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true });
        try {
          const out = await updateLocations(this.data.spaceId, nextLocations, fallbackLoc.id);
          this.setData({
            locations: out.locations,
            locIcons: buildLocIcons(out.locations),
            editingLocIndex: closeEditModal ? -1 : this.data.editingLocIndex,
          });
          const tip =
            out.migratedCount && out.migratedCount > 0
              ? `已移除并迁移 ${out.migratedCount} 件物品`
              : '已移除收纳格';
          wx.showToast({ title: tip, icon: 'none' });
        } catch (err) {
          const message = err instanceof Error ? err.message : '移除失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onShareAppMessage() {
    return {
      title: `邀请你加入「${this.data.spaceName}」共享食材与物品效期`,
      path: `/pages/family/index?inviteCode=${this.data.inviteCode}`,
    };
  },
});
