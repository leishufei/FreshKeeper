import { resolveItemIconPath } from '../../constants/presets';
import { ExpiryHealthStatus } from '../../models/types';
import { formatRemainingShort, getExpiryHealthStatus, getRemainingDays } from '../../utils/date';

Component({
  options: {
    // 让 app.less 中的通用类（is-pressed / num / btn-* 等）在组件内生效
    addGlobalClass: true,
  },

  properties: {
    item: {
      type: Object,
      value: {},
    },
    selected: {
      type: Boolean,
      value: false,
    },
    /** 已用完 / 丢弃时播放缩小淡出动效 */
    leaving: {
      type: Boolean,
      value: false,
    },
    showOwner: {
      type: Boolean,
      value: false,
    },
    currentOpenid: {
      type: String,
      value: '',
    },
    /** tile：方形贴纸（默认）；row：横向紧凑行（收纳区只有 1~2 件时用） */
    layout: {
      type: String,
      value: 'tile',
    },
  },

  data: {
    healthStatus: 'fresh' as ExpiryHealthStatus,
    badgeText: '新鲜',
    iconPath: '/assets/icons/box.svg',
    ownerTag: '',
  },

  observers: {
    'item, showOwner, currentOpenid': function (
      item: Record<string, unknown>,
      showOwner: boolean,
      currentOpenid: string
    ) {
      if (!item || !item.effectiveExpireDate) return;
      const effectiveExpireDate = String(item.effectiveExpireDate);
      const remindDays = Number(item.remindDaysBefore ?? 1);
      const remaining = getRemainingDays(effectiveExpireDate);
      const healthStatus = getExpiryHealthStatus(remaining, remindDays);
      const badgeText = formatRemainingShort(remaining);

      const iconPath = item.imageFileId
        ? String(item.imageFileId)
        : resolveItemIconPath({
            iconKey: item.iconKey ? String(item.iconKey) : undefined,
            iconPicked: !!item.iconPicked,
            name: String(item.name || ''),
            categoryId: String(item.categoryId || ''),
          });

      let ownerTag = '';
      if (showOwner) {
        if (item.ownership === 'public') {
          ownerTag = '公用';
        } else {
          const itemOwner = String(item.ownerOpenid || item.createdBy || '');
          if (!currentOpenid || itemOwner === currentOpenid) {
            ownerTag = '我';
          } else {
            ownerTag = `@${String(item.ownerName || '成员')}`;
          }
        }
      }

      this.setData({
        healthStatus,
        badgeText,
        iconPath,
        ownerTag,
      });
    },
  },

  methods: {
    onTapSticker() {
      this.triggerEvent('tapsticker', { item: this.properties.item });
    },
  },
});
