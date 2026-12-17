import {
  buildUniqueSpaceName,
  getSpaceTemplate,
  SPACE_NAME_MAX,
  SPACE_TEMPLATES,
} from '../../constants/presets';
import { FamilySpace, SpaceTemplateId, StorageLocation } from '../../models/types';
import { createSpace } from '../../services/space.service';

interface ZoneOption {
  id: string;
  name: string;
  subtitle: string;
  picked: boolean;
}

const DEFAULT_TEMPLATE_ID: SpaceTemplateId = 'home';

function buildZoneOptions(templateId: SpaceTemplateId): ZoneOption[] {
  return getSpaceTemplate(templateId).locations.map((loc) => ({
    id: loc.id,
    name: loc.name,
    subtitle: loc.subtitle || '',
    picked: true,
  }));
}

/**
 * 新建空间抽屉（首页「切换空间」与「空间与收纳格」页共用）。
 * 点模板会自动填好名字，一步就能建；模板自带的收纳格默认全选，可取消不需要的。
 */
Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    show: {
      type: Boolean,
      value: false,
    },
    /** 已有空间名，用来避免自动起名重名 */
    existingNames: {
      type: Array,
      value: [] as string[],
    },
  },

  data: {
    nameMax: SPACE_NAME_MAX,
    templates: SPACE_TEMPLATES.map((t) => ({ id: t.id, name: t.name, desc: t.desc })),
    templateId: DEFAULT_TEMPLATE_ID as SpaceTemplateId,
    templateDesc: getSpaceTemplate(DEFAULT_TEMPLATE_ID).desc,
    name: '',
    /** 最近一次自动填入的名字；用户改过名字后切模板就不再覆盖 */
    autoName: '',
    zones: buildZoneOptions(DEFAULT_TEMPLATE_ID),
    pickedCount: 0,
    busy: false,
  },

  observers: {
    show(next: boolean) {
      if (next) this.reset();
    },
  },

  methods: {
    reset() {
      const tpl = getSpaceTemplate(DEFAULT_TEMPLATE_ID);
      const autoName = buildUniqueSpaceName(tpl.defaultName, this.data.existingNames as string[]);
      const zones = buildZoneOptions(tpl.id);
      this.setData({
        templateId: tpl.id,
        templateDesc: tpl.desc,
        name: autoName,
        autoName,
        zones,
        pickedCount: zones.length,
        busy: false,
      });
    },

    onClose() {
      this.triggerEvent('close');
    },

    onNameInput(e: WechatMiniprogram.Input) {
      this.setData({ name: e.detail.value });
    },

    onSelectTemplate(e: WechatMiniprogram.BaseEvent) {
      const id = String(e.currentTarget.dataset.id || DEFAULT_TEMPLATE_ID) as SpaceTemplateId;
      if (id === this.data.templateId) return;
      const tpl = getSpaceTemplate(id);
      const zones = buildZoneOptions(tpl.id);
      const patch: Record<string, unknown> = {
        templateId: tpl.id,
        templateDesc: tpl.desc,
        zones,
        pickedCount: zones.length,
      };
      const currentName = this.data.name.trim();
      if (!currentName || currentName === this.data.autoName) {
        const autoName = buildUniqueSpaceName(tpl.defaultName, this.data.existingNames as string[]);
        patch.name = autoName;
        patch.autoName = autoName;
      }
      this.setData(patch);
    },

    onToggleZone(e: WechatMiniprogram.BaseEvent) {
      const index = Number(e.currentTarget.dataset.index);
      const zone = this.data.zones[index];
      if (!zone) return;
      if (zone.picked && this.data.pickedCount <= 1) {
        wx.showToast({ title: '至少保留 1 个收纳格', icon: 'none' });
        return;
      }
      const picked = !zone.picked;
      this.setData({
        [`zones[${index}].picked`]: picked,
        pickedCount: this.data.pickedCount + (picked ? 1 : -1),
      });
    },

    async onCreate() {
      if (this.data.busy) return;
      const tpl = getSpaceTemplate(this.data.templateId);
      const name =
        this.data.name.trim() || buildUniqueSpaceName(tpl.defaultName, this.data.existingNames as string[]);

      // 全选时不传 locations，云端直接用模板，省一次收纳格文字送检
      const pickedIds = new Set(this.data.zones.filter((z) => z.picked).map((z) => z.id));
      let locations: StorageLocation[] | undefined;
      if (pickedIds.size < tpl.locations.length) {
        locations = tpl.locations
          .filter((loc) => pickedIds.has(loc.id))
          .map((loc, idx) => ({ ...loc, sortOrder: idx + 1 }));
      }

      this.setData({ busy: true });
      try {
        const res = await createSpace({
          name,
          templateId: tpl.id,
          spaceType: tpl.defaultSpaceType,
          locations,
        });
        const space: FamilySpace = res.space;
        this.triggerEvent('created', { space });
      } catch (err) {
        const message = err instanceof Error ? err.message : '创建空间失败';
        wx.showToast({ title: message, icon: 'none' });
      } finally {
        this.setData({ busy: false });
      }
    },
  },
});
