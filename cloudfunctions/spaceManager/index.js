const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const MAX_LIMIT = 100;
const VALID_THEMES = new Set(['cool', 'freeze', 'warm', 'clean', 'neutral']);
const VALID_SPACE_TYPES = new Set(['family', 'shared', 'personal']);

const DEFAULT_LOCATIONS = [
  { id: 'fridge_chill', name: '冰箱冷藏', icon: '冷', sortOrder: 1, group: '冷鲜', trayTheme: 'cool', subtitle: '4°C 保鲜' },
  { id: 'fridge_freeze', name: '冰箱冷冻', icon: '冻', sortOrder: 2, group: '冷鲜', trayTheme: 'freeze', subtitle: '-18°C 深冻' },
  { id: 'pantry', name: '厨房储物柜', icon: '柜', sortOrder: 3, group: '橱柜', trayTheme: 'warm', subtitle: '常温避光' },
  { id: 'medicine_box', name: '家庭药箱', icon: '药', sortOrder: 4, group: '药妆', trayTheme: 'clean', subtitle: '常备药品' },
  { id: 'vanity', name: '洗漱化妆台', icon: '妆', sortOrder: 5, group: '药妆', trayTheme: 'clean', subtitle: '开封护肤' },
];

const SPACE_TEMPLATES = {
  home: {
    defaultSpaceType: 'family',
    locations: DEFAULT_LOCATIONS,
  },
  office: {
    defaultSpaceType: 'shared',
    locations: [
      { id: 'office_chill', name: '公共冷藏层', icon: '冷', sortOrder: 1, group: '茶水间', trayTheme: 'cool', subtitle: '4°C 共享' },
      { id: 'fridge_freeze', name: '速冻冰格', icon: '冻', sortOrder: 2, group: '茶水间', trayTheme: 'freeze', subtitle: '速冻备餐' },
      { id: 'desk_drawer', name: '工位零食抽屉', icon: '抽', sortOrder: 3, group: '工位', trayTheme: 'warm', subtitle: '常温零食' },
      { id: 'desk_care', name: '桌面护理', icon: '护', sortOrder: 4, group: '工位', trayTheme: 'neutral', subtitle: '护眼 / 喷雾' },
    ],
  },
  dorm: {
    defaultSpaceType: 'shared',
    locations: [
      { id: 'dorm_chill', name: '公共冷藏', icon: '冷', sortOrder: 1, group: '冰箱', trayTheme: 'cool', subtitle: '分格保鲜' },
      { id: 'fridge_freeze', name: '公共冷冻', icon: '冻', sortOrder: 2, group: '冰箱', trayTheme: 'freeze', subtitle: '速冻区' },
      { id: 'dorm_desk', name: '个人书桌柜', icon: '桌', sortOrder: 3, group: '桌面', trayTheme: 'warm', subtitle: '泡面零食' },
      { id: 'dorm_bath', name: '洗漱收纳', icon: '洗', sortOrder: 4, group: '洗护', trayTheme: 'clean', subtitle: '护肤日用' },
    ],
  },
  car: {
    defaultSpaceType: 'personal',
    locations: [
      { id: 'car_cabin', name: '车内储物', icon: '车', sortOrder: 1, group: '车内', trayTheme: 'neutral', subtitle: '饮水 / 湿巾' },
      { id: 'car_trunk', name: '后备箱', icon: '箱', sortOrder: 2, group: '车内', trayTheme: 'neutral', subtitle: '玻璃水 / 备品' },
      { id: 'car_kit', name: '随身应急包', icon: '包', sortOrder: 3, group: '随身', trayTheme: 'clean', subtitle: '常备药' },
    ],
  },
  custom: {
    defaultSpaceType: 'personal',
    locations: [
      { id: 'custom_main', name: '常用收纳格', icon: '格', sortOrder: 1, group: '默认', trayTheme: 'neutral', subtitle: '常温存放' },
      { id: 'custom_cool', name: '冷鲜格', icon: '冷', sortOrder: 2, group: '冷鲜', trayTheme: 'cool', subtitle: '低温保鲜' },
    ],
  },
};

function ok(data) {
  return { code: 0, message: 'ok', data };
}

function fail(message) {
  return { code: -1, message, data: null };
}

/** 内容安全拦截时的统一提示（小程序端 services/cloud.ts 按同一文案识别） */
const UNSAFE_TEXT_MESSAGE = '内容可能含敏感信息，请修改后再试';

/**
 * 文本内容安全检测（security.msgSecCheck v2）。
 * 只拦截微信明确判定为 risky 的内容；接口未开通、超频或网络异常时放行并记日志，避免误伤正常录入。
 * scene：1 资料 2 评论 3 论坛 4 社交日志
 */
async function isTextSafe(openid, texts, scene = 1) {
  const content = (Array.isArray(texts) ? texts : [texts])
    .map((t) => String(t == null ? '' : t).trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 2000);
  if (!content) return true;
  const security = cloud.openapi && cloud.openapi.security;
  if (!security || typeof security.msgSecCheck !== 'function') return true;
  try {
    const res = await security.msgSecCheck({ openid, scene, version: 2, content });
    return !(res && res.result && res.result.suggest === 'risky');
  } catch (err) {
    if (err && Number(err.errCode) === 87014) return false;
    console.warn('msgSecCheck 调用失败，已放行:', (err && (err.errCode || err.message)) || err);
    return true;
  }
}

/** 清洗收纳格列表：限制长度、主题和图标 key，去掉无名称的项（新建空间和编辑收纳格共用） */
function cleanLocations(rawLocations) {
  return (Array.isArray(rawLocations) ? rawLocations : [])
    .slice(0, 30)
    .map((loc, index) => ({
      id: String(loc.id || `loc_${Date.now()}_${index}`).trim().slice(0, 40),
      name: String(loc.name || '').trim().slice(0, 16),
      icon: String(loc.icon || '').trim().slice(0, 2) || String(loc.name || '格').trim().slice(0, 1),
      sortOrder: Number.isFinite(Number(loc.sortOrder)) ? Number(loc.sortOrder) : index + 1,
      group: String(loc.group || '默认').trim().slice(0, 10) || '默认',
      trayTheme: VALID_THEMES.has(loc.trayTheme) ? loc.trayTheme : 'neutral',
      subtitle: String(loc.subtitle || '').trim().slice(0, 16),
      iconKey: /^[a-z_]{2,20}$/.test(String(loc.iconKey || '')) ? String(loc.iconKey) : '',
    }))
    .filter((loc) => loc.id && loc.name);
}

function locationTexts(locations) {
  const texts = [];
  (locations || []).forEach((loc) => texts.push(loc.name, loc.group, loc.subtitle));
  return texts;
}

function generateInviteCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function createUniqueInviteCode() {
  let inviteCode = generateInviteCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const dup = await db.collection('spaces').where({ inviteCode }).limit(1).get();
    if (dup.data.length === 0) break;
    inviteCode = generateInviteCode();
  }
  return inviteCode;
}

async function fetchAllByWhere(collectionName, whereObj, maxRecords = 500) {
  const rows = [];
  let skip = 0;
  while (rows.length < maxRecords) {
    const batchSize = Math.min(MAX_LIMIT, maxRecords - rows.length);
    const res = await db.collection(collectionName).where(whereObj).skip(skip).limit(batchSize).get();
    const list = res.data || [];
    rows.push(...list);
    if (list.length < batchSize) break;
    skip += list.length;
  }
  return rows;
}

async function assertSpaceMember(spaceId, openid) {
  if (!spaceId) {
    throw new Error('缺少 spaceId 参数');
  }
  const doc = await db.collection('spaces').doc(spaceId).get();
  const space = doc.data;
  if (!space) {
    throw new Error('空间不存在');
  }
  const members = Array.isArray(space.memberOpenids) ? space.memberOpenids : [];
  if (!members.includes(openid)) {
    throw new Error('无权访问该空间');
  }
  return space;
}

async function assertSpaceOwner(spaceId, openid) {
  const space = await assertSpaceMember(spaceId, openid);
  if (space.ownerOpenid !== openid) {
    throw new Error('仅空间创建者可执行此操作');
  }
  return space;
}

async function listSpaceMembers(space) {
  const memberOpenids = Array.isArray(space.memberOpenids) ? space.memberOpenids : [];
  if (memberOpenids.length === 0) return [];
  const res = await db
    .collection('users')
    .where({ openid: _.in(memberOpenids.slice(0, 100)) })
    .limit(100)
    .get();
  const userMap = new Map();
  for (const u of res.data) {
    userMap.set(u.openid, {
      nickName: u.nickName || '空间成员',
      avatarUrl: u.avatarUrl || '',
    });
  }
  return memberOpenids.map((oid, idx) => {
    const info = userMap.get(oid);
    return {
      openid: oid,
      nickName: info?.nickName || `成员 ${idx + 1}`,
      avatarUrl: info?.avatarUrl || '',
      role: oid === space.ownerOpenid ? 'owner' : 'member',
    };
  });
}

async function ensureUserRecord(openid, spaceId) {
  const userRes = await db.collection('users').where({ openid }).limit(1).get();
  if (userRes.data.length > 0) {
    await db.collection('users').doc(userRes.data[0]._id).update({
      data: {
        currentSpaceId: spaceId,
        updatedAt: Date.now(),
      },
    });
    return userRes.data[0];
  }
  const now = Date.now();
  const newUser = {
    openid,
    nickName: '新鲜主理人',
    avatarUrl: '',
    currentSpaceId: spaceId,
    subscribeQuota: 0,
    remindConfig: { enabled: true, remindHour: 8, webhookUrl: '', mutedSpaceIds: [] },
    lastNotifiedDate: '',
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('users').add({ data: newUser });
  return newUser;
}

function getBeijingTodayEndMs() {
  const nowBeijing = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const todayYMD = nowBeijing.toISOString().slice(0, 10);
  const todayStartMs = new Date(`${todayYMD}T00:00:00+08:00`).getTime();
  return todayStartMs + 24 * 60 * 60 * 1000 - 1;
}

function isItemVisibleToUserInSpace(item, space, openid) {
  if (space.spaceType !== 'shared') return true;
  if (item.ownership === 'public') return true;
  const owner = item.ownerOpenid || item.createdBy;
  return owner === openid;
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const { action, payload = {} } = event || {};

  try {
    switch (action) {
      case 'getCurrentSpace': {
        let spaceId = payload.spaceId;
        if (!spaceId) {
          const userRes = await db.collection('users').where({ openid: OPENID }).limit(1).get();
          spaceId = userRes.data[0]?.currentSpaceId;
        }
        if (!spaceId) return fail('未找到关联空间');
        const space = await assertSpaceMember(spaceId, OPENID);
        const members = await listSpaceMembers(space);
        return ok({ space, members });
      }

      case 'listMySpaces': {
        const [spaces, userRes] = await Promise.all([
          fetchAllByWhere('spaces', { memberOpenids: OPENID }, 100),
          db.collection('users').where({ openid: OPENID }).limit(1).get(),
        ]);
        const currentSpaceId = userRes.data[0]?.currentSpaceId || spaces[0]?._id || '';
        const todayEndMs = getBeijingTodayEndMs();

        const summaries = [];
        for (const space of spaces) {
          const activeItems = await fetchAllByWhere('items', { spaceId: space._id, status: 'active' }, 500);
          const scoped = activeItems.filter((it) => isItemVisibleToUserInSpace(it, space, OPENID));
          const urgentCount = scoped.filter((it) => Number(it.nextRemindTimestamp || 0) <= todayEndMs).length;
          summaries.push({
            space,
            itemCount: scoped.length,
            urgentCount,
          });
        }

        return ok({ spaces, summaries, currentSpaceId });
      }

      case 'createSpace': {
        const name = String(payload.name || '').trim();
        if (!name || name.length > 20) return fail('空间名称需在 1~20 个字以内');

        const templateId = SPACE_TEMPLATES[payload.templateId] ? payload.templateId : 'custom';
        const tpl = SPACE_TEMPLATES[templateId];
        const spaceType = VALID_SPACE_TYPES.has(payload.spaceType) ? payload.spaceType : tpl.defaultSpaceType;
        const customLocations = cleanLocations(payload.locations);
        const locations =
          customLocations.length > 0 ? customLocations : tpl.locations.map((loc) => ({ ...loc }));
        if (!(await isTextSafe(OPENID, [name, ...locationTexts(customLocations)]))) {
          return fail(UNSAFE_TEXT_MESSAGE);
        }

        const inviteCode = await createUniqueInviteCode();
        const now = Date.now();
        const spaceData = {
          name,
          ownerOpenid: OPENID,
          memberOpenids: [OPENID],
          inviteCode,
          spaceType,
          templateId,
          locations,
          createdAt: now,
        };
        const added = await db.collection('spaces').add({ data: spaceData });
        const space = { _id: added._id, ...spaceData };
        await ensureUserRecord(OPENID, space._id);
        const members = await listSpaceMembers(space);
        return ok({ space, members });
      }

      case 'switchSpace': {
        const space = await assertSpaceMember(payload.spaceId, OPENID);
        await ensureUserRecord(OPENID, space._id);
        const members = await listSpaceMembers(space);
        return ok({ space, members });
      }

      case 'createInviteCode': {
        await assertSpaceOwner(payload.spaceId, OPENID);
        const inviteCode = await createUniqueInviteCode();
        await db.collection('spaces').doc(payload.spaceId).update({
          data: { inviteCode },
        });
        return ok({ inviteCode });
      }

      case 'joinSpace': {
        const inviteCode = String(payload.inviteCode || '').trim();
        if (!/^\d{6}$/.test(inviteCode)) return fail('请输入 6 位数字邀请码');

        const matched = await db.collection('spaces').where({ inviteCode }).limit(1).get();
        const targetSpace = matched.data[0];
        if (!targetSpace) return fail('邀请码无效或已过期');

        await db
          .collection('spaces')
          .doc(targetSpace._id)
          .update({
            data: {
              memberOpenids: _.addToSet(OPENID),
            },
          });

        await ensureUserRecord(OPENID, targetSpace._id);

        const updated = await db.collection('spaces').doc(targetSpace._id).get();
        const space = updated.data;
        const members = await listSpaceMembers(space);
        return ok({ space, members });
      }

      case 'renameSpace': {
        const space = await assertSpaceOwner(payload.spaceId, OPENID);
        const name = String(payload.name || '').trim();
        if (!name || name.length > 20) return fail('空间名称需在 1~20 个字以内');
        if (name !== space.name && !(await isTextSafe(OPENID, name))) return fail(UNSAFE_TEXT_MESSAGE);

        await db.collection('spaces').doc(space._id).update({
          data: { name },
        });
        return ok({ name });
      }

      case 'updateSpaceMeta': {
        const space = await assertSpaceOwner(payload.spaceId, OPENID);
        const patch = {};
        if (payload.name !== undefined) {
          const name = String(payload.name || '').trim();
          if (!name || name.length > 20) return fail('空间名称需在 1~20 个字以内');
          if (name !== space.name && !(await isTextSafe(OPENID, name))) return fail(UNSAFE_TEXT_MESSAGE);
          patch.name = name;
        }
        if (payload.spaceType !== undefined) {
          if (!VALID_SPACE_TYPES.has(payload.spaceType)) return fail('空间协作类型无效');
          patch.spaceType = payload.spaceType;
        }
        if (Object.keys(patch).length > 0) {
          await db.collection('spaces').doc(space._id).update({ data: patch });
        }
        return ok({ space: { ...space, ...patch } });
      }

      case 'leaveSpace': {
        const space = await assertSpaceMember(payload.spaceId, OPENID);
        const mySpaces = await fetchAllByWhere('spaces', { memberOpenids: OPENID }, 100);
        if (mySpaces.length <= 1) {
          return fail('至少需要保留 1 个空间');
        }

        const remainingMembers = (space.memberOpenids || []).filter((id) => id !== OPENID);
        if (remainingMembers.length === 0) {
          await db.collection('spaces').doc(space._id).remove();
          const [orphanItems, orphanShop] = await Promise.all([
            fetchAllByWhere('items', { spaceId: space._id }, 500),
            fetchAllByWhere('shopping_list', { spaceId: space._id }, 300),
          ]);
          for (const it of orphanItems) {
            await db.collection('items').doc(it._id).remove();
          }
          for (const sh of orphanShop) {
            await db.collection('shopping_list').doc(sh._id).remove();
          }
        } else {
          const patch = { memberOpenids: _.set(remainingMembers) };
          if (space.ownerOpenid === OPENID) {
            patch.ownerOpenid = remainingMembers[0];
          }
          await db.collection('spaces').doc(space._id).update({ data: patch });
        }

        const nextSpace = mySpaces.find((s) => s._id !== space._id);
        const nextSpaceId = nextSpace ? nextSpace._id : '';
        if (nextSpaceId) {
          await ensureUserRecord(OPENID, nextSpaceId);
        }
        return ok({ nextSpaceId });
      }

      case 'removeMember': {
        const space = await assertSpaceOwner(payload.spaceId, OPENID);
        const targetOpenid = String(payload.targetOpenid || '').trim();
        if (!targetOpenid) return fail('缺少目标成员标识');
        if (targetOpenid === OPENID) return fail('不能移出自己，如需退出请使用退出空间');

        const existingMembers = Array.isArray(space.memberOpenids) ? space.memberOpenids : [];
        if (!existingMembers.includes(targetOpenid)) {
          return fail('该成员不在此空间中');
        }

        const remaining = existingMembers.filter((id) => id !== targetOpenid);
        await db.collection('spaces').doc(space._id).update({
          data: { memberOpenids: _.set(remaining) },
        });

        const targetUserRes = await db.collection('users').where({ openid: targetOpenid }).limit(1).get();
        const targetUser = targetUserRes.data[0];
        if (targetUser && targetUser.currentSpaceId === space._id) {
          const otherSpaces = await fetchAllByWhere('spaces', { memberOpenids: targetOpenid }, 20);
          const nextSpace = otherSpaces.find((s) => s._id !== space._id);
          await db.collection('users').doc(targetUser._id).update({
            data: {
              currentSpaceId: nextSpace ? nextSpace._id : '',
              updatedAt: Date.now(),
            },
          });
        }

        const updatedSpace = { ...space, memberOpenids: remaining };
        const members = await listSpaceMembers(updatedSpace);
        return ok({ space: updatedSpace, members });
      }

      case 'transferOwner': {
        const space = await assertSpaceOwner(payload.spaceId, OPENID);
        const targetOpenid = String(payload.targetOpenid || '').trim();
        if (!targetOpenid) return fail('缺少目标成员标识');

        const existingMembers = Array.isArray(space.memberOpenids) ? space.memberOpenids : [];
        if (!existingMembers.includes(targetOpenid)) {
          return fail('目标用户不是当前空间成员');
        }

        if (targetOpenid !== space.ownerOpenid) {
          await db.collection('spaces').doc(space._id).update({
            data: { ownerOpenid: targetOpenid },
          });
        }
        const updatedSpace = { ...space, ownerOpenid: targetOpenid };
        const members = await listSpaceMembers(updatedSpace);
        return ok({ space: updatedSpace, members });
      }

      case 'updateLocations': {
        const space = await assertSpaceOwner(payload.spaceId, OPENID);
        if (!Array.isArray(payload.locations) || payload.locations.length === 0) {
          return fail('储物位置至少保留 1 项');
        }
        const cleaned = cleanLocations(payload.locations);

        if (cleaned.length === 0) return fail('locations 参数无效');

        const oldLocs = Array.isArray(space.locations) ? space.locations : [];
        // 只检测新增或改过的文字，没改的收纳格不重复送检
        const oldTexts = new Set(locationTexts(oldLocs).map((t) => String(t || '').trim()));
        const changedLocTexts = locationTexts(cleaned).filter((t) => t && !oldTexts.has(t));
        if (changedLocTexts.length > 0 && !(await isTextSafe(OPENID, changedLocTexts))) {
          return fail(UNSAFE_TEXT_MESSAGE);
        }
        const nextIds = new Set(cleaned.map((loc) => loc.id));
        const removedIds = new Set(oldLocs.map((loc) => loc.id).filter((id) => !nextIds.has(id)));
        const fallbackLocationId = nextIds.has(payload.fallbackLocationId)
          ? payload.fallbackLocationId
          : cleaned[0].id;

        await db.collection('spaces').doc(space._id).update({
          data: { locations: _.set(cleaned) },
        });

        let migratedCount = 0;
        if (removedIds.size > 0) {
          const [spaceItems, spaceShopping] = await Promise.all([
            fetchAllByWhere('items', { spaceId: space._id }, 500),
            fetchAllByWhere('shopping_list', { spaceId: space._id }, 300),
          ]);
          const now = Date.now();
          for (const it of spaceItems) {
            if (removedIds.has(it.locationId)) {
              await db.collection('items').doc(it._id).update({
                data: { locationId: fallbackLocationId, updatedAt: now },
              });
              migratedCount += 1;
            }
          }
          for (const sh of spaceShopping) {
            if (removedIds.has(sh.defaultLocationId)) {
              await db.collection('shopping_list').doc(sh._id).update({
                data: { defaultLocationId: fallbackLocationId },
              });
            }
          }
        }

        return ok({ locations: cleaned, migratedCount });
      }

      default:
        return fail(`未知 action: ${action}`);
    }
  } catch (err) {
    console.error('spaceManager error:', err);
    return fail(err.message || '服务异常');
  }
};

exports._helpers = { DEFAULT_LOCATIONS, SPACE_TEMPLATES };
