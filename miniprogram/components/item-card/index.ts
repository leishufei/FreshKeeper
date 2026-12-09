import {
  DEFAULT_LOCATIONS,
  getLocationName,
  resolveItemIconPath,
} from '../../constants/presets';
import { ExpiryHealthStatus, StorageLocation } from '../../models/types';
import { formatDateYMD, getExpiryHealthStatus, getRemainingDays } from '../../utils/date';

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
    locations: {
      type: Array,
      value: DEFAULT_LOCATIONS,
    },
    showOwner: {
      type: Boolean,
      value: false,
    },
    showSpace: {
      type: Boolean,
      value: false,
    },
    currentOpenid: {
      type: String,
      value: '',
    },
    /** 放进左滑行时去掉外边距和描边 */
    flat: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    remainingDays: 0,
    locationName: '',
    iconPath: '/assets/icons/daily.png',
    ownerTag: '',
    archiveText: '',
    healthStatus: 'fresh' as ExpiryHealthStatus | 'archived',
  },

  observers: {
    'item, locations, showOwner, currentOpenid': function (
      item: Record<string, unknown>,
      locations: StorageLocation[],
      showOwner: boolean,
      currentOpenid: string
    ) {
      if (!item || !item.effectiveExpireDate) {
        return;
      }
      const effectiveExpireDate = String(item.effectiveExpireDate);
      const remainingDays = getRemainingDays(effectiveExpireDate);
      const locList = Array.isArray(locations) && locations.length > 0 ? locations : DEFAULT_LOCATIONS;
      const locationName = getLocationName(String(item.locationId || ''), locList);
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
        if (item.ownership === 'public') ownerTag = '公用';
        else {
          const itemOwner = String(item.ownerOpenid || item.createdBy || '');
          ownerTag = !currentOpenid || itemOwner === currentOpenid ? '我的' : `@${String(item.ownerName || '成员')}`;
        }
      }

      let archiveText = '';
      const status = String(item.status || 'active');
      if (status !== 'active') {
        const rawTs = Number(item.resolvedAt || item.updatedAt || 0);
        const mmdd = rawTs > 0 ? formatDateYMD(new Date(rawTs)).slice(5) : '';
        const prefix = status === 'discarded' ? '已丢弃' : '已用完';
        archiveText = mmdd ? `${prefix} ${mmdd}` : prefix;
      }

      const healthStatus: ExpiryHealthStatus | 'archived' =
        status !== 'active'
          ? 'archived'
          : getExpiryHealthStatus(remainingDays, Number(item.remindDaysBefore ?? 1));

      this.setData({
        remainingDays,
        healthStatus,
        locationName,
        iconPath,
        ownerTag,
        archiveText,
      });
    },
  },

  methods: {
    onCardTap() {
      this.triggerEvent('tapcard', { item: this.properties.item });
    },
  },
});
