import { CLOUD_ENV_ID } from '../constants/config';
import { CloudResult } from '../models/types';

/** 云函数内容安全拦截时返回的提示（与各云函数里的 UNSAFE_TEXT_MESSAGE 保持一致） */
export const UNSAFE_TEXT_MESSAGE = '内容可能含敏感信息，请修改后再试';

export function isUnsafeTextError(err: unknown): boolean {
  return err instanceof Error && err.message === UNSAFE_TEXT_MESSAGE;
}

export function isCloudReady(): boolean {
  return Boolean(CLOUD_ENV_ID && typeof wx !== 'undefined' && wx.cloud);
}

/**
 * 统一云函数调用封装
 * 约定所有云函数接收 { action, payload } 并返回 { code, message, data }
 */
export async function callCloud<TRes>(
  fnName: string,
  action: string,
  payload: Record<string, unknown> = {}
): Promise<TRes> {
  if (!isCloudReady()) {
    throw new Error('尚未配置云开发环境 ID（请在 constants/config.ts 填入 CLOUD_ENV_ID）');
  }

  const res = await wx.cloud.callFunction({
    name: fnName,
    data: {
      action,
      payload,
    },
  });

  const result = res.result as CloudResult<TRes> | undefined;
  if (!result || typeof result.code !== 'number') {
    throw new Error(`云函数 ${fnName} 返回格式异常`);
  }
  if (result.code !== 0) {
    throw new Error(result.message || `云函数 ${fnName}.${action} 执行失败`);
  }
  return result.data;
}
