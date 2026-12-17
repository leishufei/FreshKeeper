import { LOW_QUOTA_THRESHOLD, SUBSCRIBE_TEMPLATE_ID } from '../constants/config';
import { isCloudReady } from './cloud';
import { localDb } from './local-db';
import { callMutation } from './profile-cache';

/**
 * 发起一次性订阅消息授权并在允许后累加云端（或本地预览）配额
 * @returns 是否成功获得 1 次授权额度
 */
export async function requestAndAccumulateSubscribeQuota(
  allowLocalSimulation = false
): Promise<{ accepted: boolean; simulated: boolean; subscribeQuota?: number }> {
  if (!SUBSCRIBE_TEMPLATE_ID) {
    if (allowLocalSimulation && !isCloudReady()) {
      const res = localDb.addSubscribeQuota(1);
      return { accepted: true, simulated: true, subscribeQuota: res.subscribeQuota };
    }
    return { accepted: false, simulated: false };
  }

  return new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds: [SUBSCRIBE_TEMPLATE_ID],
      success: async (res) => {
        const statusMap = res as unknown as Record<string, string>;
        const accepted = statusMap[SUBSCRIBE_TEMPLATE_ID] === 'accept';
        let subscribeQuota: number | undefined;

        if (accepted) {
          if (isCloudReady()) {
            try {
              const cloudRes = await callMutation<{ subscribeQuota: number }>(
                'userCenter',
                'addSubscribeQuota',
                { delta: 1 }
              );
              subscribeQuota = cloudRes.subscribeQuota;
            } catch (err) {
              console.warn('累加云端订阅额度失败:', err);
            }
          } else {
            subscribeQuota = localDb.addSubscribeQuota(1).subscribeQuota;
          }
        }
        resolve({ accepted, simulated: false, subscribeQuota });
      },
      fail: () => {
        resolve({ accepted: false, simulated: false });
      },
    });
  });
}

/**
 * 当配额低于阈值且已配置模板 ID 时，在高频点击动作后尝试静默累加授权
 */
export async function maybeAutoTopUpQuota(currentQuota: number): Promise<number | null> {
  if (!SUBSCRIBE_TEMPLATE_ID || currentQuota >= LOW_QUOTA_THRESHOLD) {
    return null;
  }
  const res = await requestAndAccumulateSubscribeQuota(false);
  return res.accepted && typeof res.subscribeQuota === 'number' ? res.subscribeQuota : null;
}
