import { ExpiryHealthStatus } from '../../models/types';
import { formatRemainingLong } from '../../utils/date';

Component({
  options: {
    // 让 app.less 中的通用类（is-pressed / num / btn-* 等）在组件内生效
    addGlobalClass: true,
  },

  properties: {
    remainingDays: {
      type: Number,
      value: 0,
    },
    remindDaysBefore: {
      type: Number,
      value: 2,
    },
  },

  data: {
    status: 'fresh' as ExpiryHealthStatus,
    label: '新鲜',
  },

  observers: {
    'remainingDays, remindDaysBefore': function (remainingDays: number, remindDaysBefore: number) {
      const { status, label } = formatRemainingLong(remainingDays, remindDaysBefore);
      this.setData({ status, label });
    },
  },
});
