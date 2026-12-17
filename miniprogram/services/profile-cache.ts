import { FamilySpace, UserProfile } from '../models/types';
import { callCloud } from './cloud';

export type ProfileResult = { user: UserProfile; space: FamilySpace };

/**
 * 云端用户资料（含当前空间）的内存缓存：每个页面 onShow 都要先取资料，
 * 缓存后同一次启动里切页面不再重复调 userCenter，省一次云函数往返。
 * 任何会改动用户或空间的调用都走 callMutation，前后各清一次缓存，避免拿到旧数据；
 * 另设 5 分钟有效期兜底（别的成员改了共享空间、定时任务扣了提醒次数等）。
 */
const PROFILE_TTL_MS = 5 * 60 * 1000;

let cached: { value: ProfileResult; at: number } | null = null;
let inflight: Promise<ProfileResult> | null = null;
let generation = 0;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function invalidateProfileCache(): void {
  generation += 1;
  cached = null;
  inflight = null;
}

export async function getCachedProfile(
  fetcher: () => Promise<ProfileResult>,
  force = false
): Promise<ProfileResult> {
  if (!force && cached && Date.now() - cached.at < PROFILE_TTL_MS) {
    return clone(cached.value);
  }
  if (!force && inflight) {
    return inflight.then(clone);
  }
  const gen = generation;
  const request = fetcher().then((value) => {
    // 请求期间若有改动（generation 变了），这份结果可能是旧的，不进缓存
    if (gen === generation) cached = { value: clone(value), at: Date.now() };
    return value;
  });
  inflight = request;
  try {
    return await request;
  } finally {
    if (inflight === request) inflight = null;
  }
}

/** 与 callCloud 相同，但会让资料缓存失效（用于改动用户或空间的接口） */
export async function callMutation<TRes>(
  fnName: string,
  action: string,
  payload: Record<string, unknown> = {}
): Promise<TRes> {
  invalidateProfileCache();
  try {
    return await callCloud<TRes>(fnName, action, payload);
  } finally {
    invalidateProfileCache();
  }
}
