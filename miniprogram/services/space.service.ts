import {
  FamilySpace,
  NotificationLog,
  RemindConfig,
  SpaceMemberInfo,
  SpaceSummaryItem,
  SpaceTemplateId,
  SpaceType,
  StorageLocation,
  UserProfile,
} from '../models/types';
import { callCloud, isCloudReady } from './cloud';
import { localDb } from './local-db';
import { callMutation, getCachedProfile } from './profile-cache';

/**
 * 取用户资料与当前空间。云端模式下同一次启动内走内存缓存，force=true（下拉刷新）时强制重取。
 */
export async function initUserProfile(
  options: { force?: boolean } = {}
): Promise<{ user: UserProfile; space: FamilySpace }> {
  if (!isCloudReady()) {
    return localDb.initProfile();
  }
  return getCachedProfile(
    () => callCloud<{ user: UserProfile; space: FamilySpace }>('userCenter', 'initProfile', {}),
    Boolean(options.force)
  );
}

export async function updateUserProfile(
  input: string | { nickName?: string; avatarUrl?: string }
): Promise<{ user: UserProfile }> {
  const payload = typeof input === 'string' ? { nickName: input } : input;
  if (!isCloudReady()) {
    return localDb.updateProfile(payload);
  }
  return callMutation<{ user: UserProfile }>('userCenter', 'updateProfile', payload);
}

export async function updateRemindConfig(
  config: RemindConfig
): Promise<{ remindConfig: RemindConfig }> {
  if (!isCloudReady()) {
    return localDb.updateRemindConfig(config);
  }
  return callMutation<{ remindConfig: RemindConfig }>(
    'userCenter',
    'updateRemindConfig',
    config as unknown as Record<string, unknown>
  );
}

export async function listNotificationLogs(limit = 20): Promise<{ logs: NotificationLog[] }> {
  if (!isCloudReady()) {
    return localDb.listNotificationLogs(limit);
  }
  return callCloud<{ logs: NotificationLog[] }>('userCenter', 'listNotificationLogs', { limit });
}

export async function testWebhook(
  webhookUrl?: string
): Promise<{ sent: boolean; simulated?: boolean; message: string }> {
  if (!isCloudReady()) {
    return localDb.testWebhook(webhookUrl);
  }
  return callCloud<{ sent: boolean; message: string }>('userCenter', 'testWebhook', {
    webhookUrl,
  });
}

export async function listMySpaces(): Promise<{
  spaces: FamilySpace[];
  summaries: SpaceSummaryItem[];
  currentSpaceId: string;
}> {
  if (!isCloudReady()) {
    return localDb.listMySpaces();
  }
  return callCloud<{
    spaces: FamilySpace[];
    summaries: SpaceSummaryItem[];
    currentSpaceId: string;
  }>('spaceManager', 'listMySpaces', {});
}

export async function createSpace(params: {
  name: string;
  templateId?: SpaceTemplateId;
  spaceType?: SpaceType;
  locations?: StorageLocation[];
}): Promise<{ space: FamilySpace; members: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    return localDb.createSpace(params);
  }
  return callMutation<{ space: FamilySpace; members: SpaceMemberInfo[] }>(
    'spaceManager',
    'createSpace',
    params
  );
}

export async function switchSpace(
  spaceId: string
): Promise<{ space: FamilySpace; members: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    return localDb.switchSpace(spaceId);
  }
  return callMutation<{ space: FamilySpace; members: SpaceMemberInfo[] }>(
    'spaceManager',
    'switchSpace',
    { spaceId }
  );
}

export async function getCurrentSpace(
  spaceId?: string
): Promise<{ space: FamilySpace; members: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    return localDb.getCurrentSpace(spaceId);
  }
  return callCloud<{ space: FamilySpace; members: SpaceMemberInfo[] }>(
    'spaceManager',
    'getCurrentSpace',
    { spaceId }
  );
}

export async function createInviteCode(spaceId: string): Promise<{ inviteCode: string }> {
  if (!isCloudReady()) {
    return localDb.createInviteCode(spaceId);
  }
  return callMutation<{ inviteCode: string }>('spaceManager', 'createInviteCode', { spaceId });
}

export async function joinSpace(
  inviteCode: string
): Promise<{ space: FamilySpace; members?: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    throw new Error('加入他人共享空间需先配置云开发环境 ID');
  }
  return callMutation<{ space: FamilySpace; members?: SpaceMemberInfo[] }>(
    'spaceManager',
    'joinSpace',
    { inviteCode }
  );
}

export async function renameSpace(spaceId: string, name: string): Promise<{ name: string }> {
  if (!isCloudReady()) {
    return localDb.renameSpace(spaceId, name);
  }
  return callMutation<{ name: string }>('spaceManager', 'renameSpace', { spaceId, name });
}

export async function updateSpaceMeta(
  spaceId: string,
  patch: { name?: string; spaceType?: SpaceType }
): Promise<{ space: FamilySpace }> {
  if (!isCloudReady()) {
    return localDb.updateSpaceMeta(spaceId, patch);
  }
  return callMutation<{ space: FamilySpace }>('spaceManager', 'updateSpaceMeta', {
    spaceId,
    ...patch,
  });
}

export async function leaveSpace(spaceId: string): Promise<{ nextSpaceId: string }> {
  if (!isCloudReady()) {
    return localDb.leaveSpace(spaceId);
  }
  return callMutation<{ nextSpaceId: string }>('spaceManager', 'leaveSpace', { spaceId });
}

export async function removeSpaceMember(
  spaceId: string,
  targetOpenid: string
): Promise<{ space: FamilySpace; members: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    return localDb.removeMember(spaceId, targetOpenid);
  }
  return callMutation<{ space: FamilySpace; members: SpaceMemberInfo[] }>(
    'spaceManager',
    'removeMember',
    { spaceId, targetOpenid }
  );
}

export async function transferSpaceOwner(
  spaceId: string,
  targetOpenid: string
): Promise<{ space: FamilySpace; members: SpaceMemberInfo[] }> {
  if (!isCloudReady()) {
    return localDb.transferOwner(spaceId, targetOpenid);
  }
  return callMutation<{ space: FamilySpace; members: SpaceMemberInfo[] }>(
    'spaceManager',
    'transferOwner',
    { spaceId, targetOpenid }
  );
}

export async function updateLocations(
  spaceId: string,
  locations: StorageLocation[],
  fallbackLocationId?: string
): Promise<{ locations: StorageLocation[]; migratedCount?: number }> {
  if (!isCloudReady()) {
    return localDb.updateLocations(spaceId, locations, fallbackLocationId);
  }
  return callMutation<{ locations: StorageLocation[]; migratedCount?: number }>(
    'spaceManager',
    'updateLocations',
    {
      spaceId,
      locations,
      fallbackLocationId,
    }
  );
}
