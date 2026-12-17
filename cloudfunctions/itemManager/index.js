const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_LIMIT = 100;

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
async function isTextSafe(openid, texts, scene = 4) {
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

/**
 * 物品照片只接受本空间目录下的云存储文件（小程序端上传路径为 items/<spaceId>/xxx.jpg）。
 * 防止有人把别人的 fileID 写进物品，再借删除物品时云函数的管理员权限删掉别人的文件。
 */
function sanitizeImageFileId(raw, spaceId) {
  const fileId = typeof raw === 'string' ? raw.trim() : '';
  if (!fileId || !spaceId) return null;
  const match = /^cloud:\/\/[^/]+\/items\/([^/]+)\/[^/]+$/.exec(fileId);
  return match && match[1] === String(spaceId) ? fileId : null;
}

/** 计算北京时区当前 YYYY-MM-DD */
function getBeijingTodayYMD(nowMs = Date.now()) {
  const nowBeijing = new Date(nowMs + 8 * 60 * 60 * 1000);
  return nowBeijing.toISOString().slice(0, 10);
}

/** 计算北京时区年月 YYYY-MM */
function getBeijingYearMonth(nowMs = Date.now()) {
  return getBeijingTodayYMD(nowMs).slice(0, 7);
}

/** 将 YYYY-MM-DD 转为北京时间 00:00:00 毫秒时间戳 */
function ymdToBeijingStartMs(ymd) {
  return new Date(`${ymd}T00:00:00+08:00`).getTime();
}

function addDaysYMD(ymd, days) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(ymd || '').trim());
  if (!match) return getBeijingTodayYMD();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day + days);
  return new Date(utc).toISOString().slice(0, 10);
}

function daysBetweenYMD(startYMD, endYMD) {
  const m1 = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(startYMD || '').trim());
  const m2 = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(endYMD || '').trim());
  if (!m1 || !m2) return 0;
  const u1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const u2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((u2 - u1) / MS_PER_DAY);
}

async function upsertShoppingRow(input) {
  const cleanName = String(input.name || '').trim();
  const addQty = Math.max(1, Number(input.quantity) || 1);
  const existingRes = await db
    .collection('shopping_list')
    .where({ spaceId: input.spaceId, name: cleanName, checked: false })
    .limit(1)
    .get();
  const existing = existingRes.data?.[0];
  if (existing) {
    const nextQty = Math.max(1, Number(existing.quantity) || 1) + addQty;
    await db.collection('shopping_list').doc(existing._id).update({
      data: { quantity: nextQty },
    });
    return { item: { ...existing, quantity: nextQty }, merged: true };
  }

  const doc = {
    spaceId: input.spaceId,
    name: cleanName,
    categoryId: input.categoryId || 'daily',
    defaultLocationId: input.defaultLocationId || 'fridge_chill',
    quantity: addQty,
    unit: String(input.unit || '份').trim() || '份',
    shelfLifeDays: Number(input.shelfLifeDays) || 7,
    checked: false,
    sourceItemId: input.sourceItemId || null,
    autoAdded: Boolean(input.autoAdded),
    createdAt: Date.now(),
  };
  const added = await db.collection('shopping_list').add({ data: doc });
  return { item: { _id: added._id, ...doc }, merged: false };
}

function normalizePrice(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function normalizeRestockAt(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 99) : 0;
}

/** 常备品：在库→用完/丢弃，或数量从阈值之上降到阈值（含）以下时，自动加入待购（与本地逻辑一致） */
function shouldStapleRestock(item, nextStatus, nextQuantity) {
  if (item.isStaple !== true || item.status !== 'active') return false;
  if (nextStatus === 'consumed' || nextStatus === 'discarded') return true;
  const threshold = normalizeRestockAt(item.restockAt);
  return nextStatus === 'active' && threshold > 0 && item.quantity > threshold && nextQuantity <= threshold;
}

function computeEffectiveExpireDate(expireDate, isOpened, openedDate, openedShelfLifeDays) {
  if (!isOpened || !openedDate || !openedShelfLifeDays || openedShelfLifeDays <= 0) {
    return expireDate;
  }
  const openedExpire = addDaysYMD(openedDate, openedShelfLifeDays);
  return openedExpire < expireDate ? openedExpire : expireDate;
}

/** 遵循 CloudBase 服务端单次 .limit(100) 上限的分页拉取 */
async function fetchAllByWhere(collectionName, whereObj, orderField, orderDir = 'asc', maxRecords = 500) {
  const rows = [];
  let skip = 0;
  while (rows.length < maxRecords) {
    const batchSize = Math.min(MAX_LIMIT, maxRecords - rows.length);
    let q = db.collection(collectionName).where(whereObj);
    if (orderField) {
      q = q.orderBy(orderField, orderDir);
    }
    const res = await q.skip(skip).limit(batchSize).get();
    const list = res.data || [];
    rows.push(...list);
    if (list.length < batchSize) {
      break;
    }
    skip += list.length;
  }
  return rows;
}

async function assertSpaceMember(spaceId, openid) {
  if (!spaceId) throw new Error('缺少 spaceId 参数');
  const spaceDoc = await db.collection('spaces').doc(spaceId).get();
  const space = spaceDoc.data;
  if (!space) throw new Error('空间不存在');
  const members = Array.isArray(space.memberOpenids) ? space.memberOpenids : [];
  if (!members.includes(openid)) {
    throw new Error('无权操作该空间数据');
  }
  return space;
}

async function getAuthorizedItem(itemId, openid) {
  if (!itemId) throw new Error('缺少 itemId 参数');
  const existing = await db.collection('items').doc(itemId).get();
  const item = existing.data;
  if (!item) throw new Error('物品不存在');
  const space = await assertSpaceMember(item.spaceId, openid);
  return { item, space };
}

function findFreezerLocation(locations = []) {
  return locations.find(
    (loc) =>
      loc.id === 'fridge_freeze' ||
      loc.trayTheme === 'freeze' ||
      String(loc.name || '').includes('冷冻') ||
      String(loc.name || '').includes('冰格')
  );
}

function matchesOnlyMine(item, openid) {
  if (item.ownership === 'public') return true;
  const owner = item.ownerOpenid || item.createdBy;
  return owner === openid;
}

async function resolveOwnerName(openid) {
  try {
    const userRes = await db.collection('users').where({ openid }).limit(1).get();
    const nick = String(userRes.data?.[0]?.nickName || '').trim();
    if (nick === '鲜期用户') return '新鲜主理人'; // 改名前的默认昵称
    return nick || '成员';
  } catch {
    return '成员';
  }
}

async function deleteCloudFileSafe(fileId) {
  // 只清理物品照片目录下的文件，其他路径一律不动
  if (!fileId || !/^cloud:\/\/[^/]+\/items\//.test(String(fileId))) return;
  if (!cloud.deleteFile) return;
  try {
    await cloud.deleteFile({ fileList: [fileId] });
  } catch (err) {
    console.warn('清理云存储文件失败:', err);
  }
}

function getMonthRangeMs(yearMonth) {
  const [y, m] = yearMonth.split('-').map(Number);
  const monthStartMs = ymdToBeijingStartMs(`${yearMonth}-01`);
  const nextMonthYMD = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const monthEndMs = ymdToBeijingStartMs(nextMonthYMD);
  return { monthStartMs, monthEndMs };
}

function getRecentYearMonths(targetYearMonth, count = 6) {
  const [y, m] = targetYearMonth.split('-').map(Number);
  const list = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = d.getUTCFullYear();
    const mm = d.getUTCMonth() + 1;
    list.push({
      yearMonth: `${yy}-${String(mm).padStart(2, '0')}`,
      label: `${mm}月`,
    });
  }
  return list;
}

function buildItemDocument(payload, openid, space, now = Date.now()) {
  const purchaseDate = payload.purchaseDate || getBeijingTodayYMD(now);
  const shelfLifeDays = Math.max(1, Number(payload.shelfLifeDays) || 1);
  const expireDate = payload.expireDate || addDaysYMD(purchaseDate, shelfLifeDays);
  const isOpened = Boolean(payload.isOpened);
  const openedDate = isOpened ? payload.openedDate || getBeijingTodayYMD(now) : null;
  const openedShelfLifeDays = isOpened ? Math.max(1, Number(payload.openedShelfLifeDays) || 1) : null;
  const effectiveExpireDate = computeEffectiveExpireDate(
    expireDate,
    isOpened,
    openedDate,
    openedShelfLifeDays
  );
  const rawRemind = Number(payload.remindDaysBefore);
  const remindDaysBefore = Number.isFinite(rawRemind) ? Math.max(0, Math.floor(rawRemind)) : 1;
  const remindStartYMD = addDaysYMD(effectiveExpireDate, -remindDaysBefore);
  const defaultOwnership = space?.spaceType === 'shared' ? 'personal' : 'public';
  const ownership = payload.ownership === 'personal' || payload.ownership === 'public' ? payload.ownership : defaultOwnership;

  return {
    spaceId: payload.spaceId,
    name: String(payload.name || '').trim(),
    categoryId: payload.categoryId || 'daily',
    locationId: payload.locationId || space?.locations?.[0]?.id || 'fridge_chill',
    quantity: Math.max(1, Number(payload.quantity) || 1),
    unit: String(payload.unit || '份').trim() || '份',
    purchaseDate,
    shelfLifeDays,
    expireDate,
    isOpened,
    openedDate,
    openedShelfLifeDays,
    effectiveExpireDate,
    effectiveExpireTimestamp: ymdToBeijingStartMs(effectiveExpireDate) + MS_PER_DAY - 1,
    remindDaysBefore,
    nextRemindTimestamp: ymdToBeijingStartMs(remindStartYMD),
    status: 'active',
    barcode: payload.barcode || null,
    imageFileId: sanitizeImageFileId(payload.imageFileId, payload.spaceId),
    iconKey: payload.iconKey || undefined,
    iconPicked: Boolean(payload.iconPicked),
    price: normalizePrice(payload.price),
    isStaple: Boolean(payload.isStaple),
    restockAt: payload.isStaple ? normalizeRestockAt(payload.restockAt) : null,
    ownership,
    ownerOpenid: payload.ownerOpenid || openid,
    ownerName: String(payload.ownerName || '').trim(),
    notes: String(payload.notes || '').trim(),
    resolvedAt: null,
    createdBy: openid,
    createdAt: now,
    updatedAt: now,
  };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const { action, payload = {} } = event || {};

  try {
    switch (action) {
      case 'createItem': {
        const space = await assertSpaceMember(payload.spaceId, OPENID);
        const doc = buildItemDocument(payload, OPENID, space);
        if (!doc.name) return fail('物品名称不能为空');
        if (!(await isTextSafe(OPENID, [doc.name, doc.unit, doc.notes]))) {
          return fail(UNSAFE_TEXT_MESSAGE);
        }
        if (!doc.ownerName) {
          doc.ownerName = doc.ownership === 'public' ? '公用' : await resolveOwnerName(OPENID);
        }
        const added = await db.collection('items').add({ data: doc });
        return ok({ item: { _id: added._id, ...doc } });
      }

      case 'batchCreateItems': {
        const space = await assertSpaceMember(payload.spaceId, OPENID);
        if (!Array.isArray(payload.items) || payload.items.length === 0) {
          return fail('批量入库列表不能为空');
        }
        const now = Date.now();
        const fallbackOwnerName = await resolveOwnerName(OPENID);
        const docs = payload.items
          .slice(0, 30)
          .map((raw) => buildItemDocument({ ...raw, spaceId: payload.spaceId }, OPENID, space, now))
          .filter((doc) => doc.name);
        const batchTexts = [];
        docs.forEach((doc) => batchTexts.push(doc.name, doc.unit, doc.notes));
        if (!(await isTextSafe(OPENID, batchTexts))) return fail(UNSAFE_TEXT_MESSAGE);

        const created = [];
        for (const doc of docs) {
          if (!doc.ownerName) {
            doc.ownerName = doc.ownership === 'public' ? '公用' : fallbackOwnerName;
          }
          const added = await db.collection('items').add({ data: doc });
          created.push({ _id: added._id, ...doc });
        }
        return ok({ items: created });
      }

      case 'getItemDetail': {
        const { item } = await getAuthorizedItem(payload.itemId, OPENID);
        return ok({ item });
      }

      case 'updateItem': {
        const { item: existing, space } = await getAuthorizedItem(payload.itemId, OPENID);
        const merged = { ...existing, ...(payload.patch || {}), spaceId: existing.spaceId };
        const rebuilt = buildItemDocument(merged, existing.createdBy || OPENID, space, Date.now());
        if (!rebuilt.name) return fail('物品名称不能为空');
        const changedTexts = ['name', 'unit', 'notes']
          .filter((key) => rebuilt[key] !== String(existing[key] || '').trim())
          .map((key) => rebuilt[key]);
        if (changedTexts.length > 0 && !(await isTextSafe(OPENID, changedTexts))) {
          return fail(UNSAFE_TEXT_MESSAGE);
        }

        const patch = {
          name: rebuilt.name,
          categoryId: rebuilt.categoryId,
          locationId: rebuilt.locationId,
          quantity: rebuilt.quantity,
          unit: rebuilt.unit,
          purchaseDate: rebuilt.purchaseDate,
          shelfLifeDays: rebuilt.shelfLifeDays,
          expireDate: rebuilt.expireDate,
          isOpened: rebuilt.isOpened,
          openedDate: rebuilt.openedDate,
          openedShelfLifeDays: rebuilt.openedShelfLifeDays,
          effectiveExpireDate: rebuilt.effectiveExpireDate,
          effectiveExpireTimestamp: rebuilt.effectiveExpireTimestamp,
          remindDaysBefore: rebuilt.remindDaysBefore,
          nextRemindTimestamp: rebuilt.nextRemindTimestamp,
          barcode: rebuilt.barcode,
          imageFileId: rebuilt.imageFileId,
          iconKey: rebuilt.iconKey,
          iconPicked: rebuilt.iconPicked,
          price: rebuilt.price,
          isStaple: rebuilt.isStaple,
          restockAt: rebuilt.restockAt,
          ownership: rebuilt.ownership,
          ownerName: rebuilt.ownerName,
          notes: rebuilt.notes,
          updatedAt: Date.now(),
        };

        await db.collection('items').doc(existing._id).update({ data: patch });
        if (existing.imageFileId && existing.imageFileId !== patch.imageFileId) {
          await deleteCloudFileSafe(existing.imageFileId);
        }
        return ok({ item: { ...existing, ...patch } });
      }

      case 'moveItemLocation': {
        const { item: existing } = await getAuthorizedItem(payload.itemId, OPENID);
        const locationId = String(payload.locationId || '').trim();
        if (!locationId) return fail('目标位置不能为空');
        const updatedAt = Date.now();
        await db.collection('items').doc(existing._id).update({
          data: { locationId, updatedAt },
        });
        return ok({ item: { ...existing, locationId, updatedAt } });
      }

      case 'deleteItem': {
        const { item: existing } = await getAuthorizedItem(payload.itemId, OPENID);
        await db.collection('items').doc(existing._id).remove();
        await deleteCloudFileSafe(existing.imageFileId);
        return ok({ deleted: true });
      }

      case 'listItems': {
        const targetSpaces =
          payload.spaceId === 'all'
            ? await fetchAllByWhere('spaces', { memberOpenids: OPENID }, null, 'asc', 100)
            : [await assertSpaceMember(payload.spaceId, OPENID)];

        let items = [];
        for (const sp of targetSpaces) {
          const query = {
            spaceId: sp._id,
            status: payload.status || 'active',
          };
          if (payload.spaceId !== 'all' && payload.locationId && payload.locationId !== 'all') {
            query.locationId = payload.locationId;
          }
          if (payload.categoryId && payload.categoryId !== 'all') {
            query.categoryId = payload.categoryId;
          }
          const rows = await fetchAllByWhere('items', query, 'effectiveExpireTimestamp', 'asc', 500);
          for (const row of rows) {
            items.push({ ...row, spaceName: sp.name });
          }
        }

        if (payload.onlyMine) {
          items = items.filter((item) => matchesOnlyMine(item, OPENID));
        }

        if (payload.keyword && String(payload.keyword).trim()) {
          const kw = String(payload.keyword).trim().toLowerCase();
          items = items.filter((item) => String(item.name || '').toLowerCase().includes(kw));
        }

        items.sort((a, b) => Number(a.effectiveExpireTimestamp || 0) - Number(b.effectiveExpireTimestamp || 0));
        return ok({ items });
      }

      case 'updateItemStatus': {
        const { item } = await getAuthorizedItem(payload.itemId, OPENID);
        const { status, deltaQuantity, addToShoppingList } = payload;

        if (typeof deltaQuantity === 'number' && item.status !== 'active' && status !== 'active') {
          return fail('已归档物品请先恢复在库后再调整数量');
        }

        let nextQuantity = item.quantity;
        let nextStatus = status || item.status;

        if (status === 'active') {
          nextQuantity = Math.max(1, Number(item.quantity) || 1);
        } else if (typeof deltaQuantity === 'number') {
          nextQuantity = Math.max(0, item.quantity + deltaQuantity);
          if (nextQuantity === 0 && !status) {
            nextStatus = 'consumed';
          }
        }

        const now = Date.now();
        const resolvedAt =
          nextStatus === 'consumed' || nextStatus === 'discarded'
            ? item.resolvedAt || now
            : null;

        await db.collection('items').doc(item._id).update({
          data: {
            quantity: nextQuantity,
            status: nextStatus,
            resolvedAt,
            updatedAt: now,
          },
        });

        let shoppingItem = null;
        let autoRestocked = false;
        if (!addToShoppingList && shouldStapleRestock(item, nextStatus, nextQuantity)) {
          const dupRes = await db
            .collection('shopping_list')
            .where({ spaceId: item.spaceId, name: String(item.name || '').trim(), checked: false })
            .limit(1)
            .get();
          if (!dupRes.data || dupRes.data.length === 0) {
            const autoRes = await upsertShoppingRow({
              spaceId: item.spaceId,
              name: item.name,
              categoryId: item.categoryId,
              defaultLocationId: item.locationId,
              quantity: 1,
              unit: item.unit || '份',
              shelfLifeDays: item.shelfLifeDays || 7,
              sourceItemId: item._id,
              autoAdded: true,
            });
            shoppingItem = autoRes.item;
            autoRestocked = true;
          }
        }
        if (addToShoppingList) {
          const shopRes = await upsertShoppingRow({
            spaceId: item.spaceId,
            name: item.name,
            categoryId: item.categoryId,
            defaultLocationId: item.locationId,
            quantity: Math.max(1, item.quantity || 1),
            unit: item.unit || '份',
            shelfLifeDays: item.shelfLifeDays || 7,
            sourceItemId: item._id,
          });
          shoppingItem = shopRes.item;
        }

        return ok({
          item: { ...item, quantity: nextQuantity, status: nextStatus, resolvedAt, updatedAt: now },
          shoppingItem,
          autoRestocked,
        });
      }

      case 'markOpened': {
        const { item } = await getAuthorizedItem(payload.itemId, OPENID);
        const isOpened = payload.isOpened !== undefined ? Boolean(payload.isOpened) : true;
        const openedDate = isOpened ? payload.openedDate || getBeijingTodayYMD() : null;
        const openedShelfLifeDays = isOpened
          ? Math.max(1, Number(payload.openedShelfLifeDays) || item.openedShelfLifeDays || 3)
          : null;

        const effectiveExpireDate = computeEffectiveExpireDate(
          item.expireDate,
          isOpened,
          openedDate,
          openedShelfLifeDays
        );
        const remindDaysBefore = Number.isFinite(Number(item.remindDaysBefore))
          ? Number(item.remindDaysBefore)
          : 1;
        const remindStartYMD = addDaysYMD(effectiveExpireDate, -remindDaysBefore);

        const patch = {
          isOpened,
          openedDate,
          openedShelfLifeDays,
          effectiveExpireDate,
          effectiveExpireTimestamp: ymdToBeijingStartMs(effectiveExpireDate) + MS_PER_DAY - 1,
          nextRemindTimestamp: ymdToBeijingStartMs(remindStartYMD),
          updatedAt: Date.now(),
        };
        await db.collection('items').doc(item._id).update({ data: patch });
        return ok({ item: { ...item, ...patch } });
      }

      case 'transferToFreezer': {
        const { item, space } = await getAuthorizedItem(payload.itemId, OPENID);
        const targetFreezer = findFreezerLocation(space.locations || []);
        if (!targetFreezer) {
          return fail('当前空间未配置冷冻收纳格');
        }
        const extendDays = Math.max(1, Number(payload.extendDays) || 60);
        const todayYMD = getBeijingTodayYMD();
        const newExpireDate = addDaysYMD(todayYMD, extendDays);
        // 转冷冻后重置开封 PAO，使实际有效到期日按冷冻延长天数生效
        const effectiveExpireDate = newExpireDate;
        const remindDaysBefore = Math.max(1, Number(item.remindDaysBefore) || 3);
        const remindStartYMD = addDaysYMD(effectiveExpireDate, -remindDaysBefore);

        const patch = {
          locationId: targetFreezer.id,
          shelfLifeDays: Math.max(1, daysBetweenYMD(item.purchaseDate || todayYMD, newExpireDate)),
          expireDate: newExpireDate,
          isOpened: false,
          openedDate: null,
          openedShelfLifeDays: null,
          effectiveExpireDate,
          effectiveExpireTimestamp: ymdToBeijingStartMs(effectiveExpireDate) + MS_PER_DAY - 1,
          nextRemindTimestamp: ymdToBeijingStartMs(remindStartYMD),
          updatedAt: Date.now(),
        };
        await db.collection('items').doc(item._id).update({ data: patch });
        return ok({ item: { ...item, ...patch } });
      }

      case 'getDashboardSummary': {
        await assertSpaceMember(payload.spaceId, OPENID);
        let allActive = await fetchAllByWhere(
          'items',
          { spaceId: payload.spaceId, status: 'active' },
          'effectiveExpireTimestamp',
          'asc',
          500
        );
        if (payload.onlyMine) {
          allActive = allActive.filter((item) => matchesOnlyMine(item, OPENID));
        }

        const todayYMD = getBeijingTodayYMD();
        const todayStartMs = ymdToBeijingStartMs(todayYMD);

        let expiredCount = 0;
        let expiringCount = 0;
        let freshCount = 0;
        const urgentItems = [];
        const freshItems = [];

        for (const item of allActive) {
          const expireStartMs = ymdToBeijingStartMs(item.effectiveExpireDate);
          const diffDays = Math.round((expireStartMs - todayStartMs) / MS_PER_DAY);
          const remindDays = Number.isFinite(Number(item.remindDaysBefore))
            ? Number(item.remindDaysBefore)
            : 1;
          if (diffDays < 0) {
            expiredCount += 1;
            urgentItems.push(item);
          } else if (diffDays <= remindDays) {
            expiringCount += 1;
            urgentItems.push(item);
          } else {
            freshCount += 1;
            freshItems.push(item);
          }
        }

        return ok({
          expiredCount,
          expiringCount,
          freshCount,
          urgentItems,
          freshItems,
          allActiveItems: allActive,
        });
      }

      case 'getMonthlyStats': {
        const targetSpaces =
          payload.spaceId === 'all'
            ? await fetchAllByWhere('spaces', { memberOpenids: OPENID }, null, 'asc', 100)
            : [await assertSpaceMember(payload.spaceId, OPENID)];

        const yearMonth = /^\d{4}-\d{2}$/.test(String(payload.yearMonth || ''))
          ? String(payload.yearMonth)
          : getBeijingYearMonth();
        const { monthStartMs, monthEndMs } = getMonthRangeMs(yearMonth);
        const trendBuckets = getRecentYearMonths(yearMonth, 6).map((b) => ({
          ...b,
          ...getMonthRangeMs(b.yearMonth),
          consumedCount: 0,
          discardedCount: 0,
        }));

        let consumedCount = 0;
        let discardedCount = 0;
        let activeCount = 0;
        let consumedValue = 0;
        let discardedValue = 0;
        let firstDataTs = 0;
        const catMap = new Map();

        for (const sp of targetSpaces) {
          const [consumedRows, discardedRows, activeRows] = await Promise.all([
            fetchAllByWhere('items', { spaceId: sp._id, status: 'consumed' }, 'updatedAt', 'desc', 500),
            fetchAllByWhere('items', { spaceId: sp._id, status: 'discarded' }, 'updatedAt', 'desc', 500),
            fetchAllByWhere('items', { spaceId: sp._id, status: 'active' }, 'effectiveExpireTimestamp', 'asc', 500),
          ]);
          activeCount += activeRows.length;

          for (const row of consumedRows) {
            const ts = row.resolvedAt || row.updatedAt || row.createdAt || 0;
            if (ts > 0 && (firstDataTs === 0 || ts < firstDataTs)) firstDataTs = ts;
            if (ts >= monthStartMs && ts < monthEndMs) {
              consumedCount += 1;
              consumedValue += normalizePrice(row.price) || 0;
              const cid = row.categoryId || 'daily';
              const entry = catMap.get(cid) || { categoryId: cid, consumedCount: 0, discardedCount: 0 };
              entry.consumedCount += 1;
              catMap.set(cid, entry);
            }
            for (const b of trendBuckets) {
              if (ts >= b.monthStartMs && ts < b.monthEndMs) {
                b.consumedCount += 1;
              }
            }
          }

          for (const row of discardedRows) {
            const ts = row.resolvedAt || row.updatedAt || row.createdAt || 0;
            if (ts > 0 && (firstDataTs === 0 || ts < firstDataTs)) firstDataTs = ts;
            if (ts >= monthStartMs && ts < monthEndMs) {
              discardedCount += 1;
              discardedValue += normalizePrice(row.price) || 0;
              const cid = row.categoryId || 'daily';
              const entry = catMap.get(cid) || { categoryId: cid, consumedCount: 0, discardedCount: 0 };
              entry.discardedCount += 1;
              catMap.set(cid, entry);
            }
            for (const b of trendBuckets) {
              if (ts >= b.monthStartMs && ts < b.monthEndMs) {
                b.discardedCount += 1;
              }
            }
          }
        }

        const totalResolved = consumedCount + discardedCount;
        const timelyRate =
          totalResolved > 0 ? Math.round((consumedCount / totalResolved) * 100) : null;

        const trend = trendBuckets.map((b) => {
          const tot = b.consumedCount + b.discardedCount;
          return {
            yearMonth: b.yearMonth,
            label: b.label,
            consumedCount: b.consumedCount,
            discardedCount: b.discardedCount,
            timelyRate: tot > 0 ? Math.round((b.consumedCount / tot) * 100) : null,
          };
        });

        const wasteByCategory = Array.from(catMap.values()).sort(
          (a, b) => b.discardedCount - a.discardedCount || b.consumedCount - a.consumedCount
        );

        return ok({
          yearMonth,
          consumedCount,
          discardedCount,
          activeCount,
          timelyRate,
          consumedValue: Math.round(consumedValue * 100) / 100,
          discardedValue: Math.round(discardedValue * 100) / 100,
          trend,
          wasteByCategory,
          firstDataYearMonth: firstDataTs > 0 ? getBeijingYearMonth(firstDataTs) : null,
        });
      }

      case 'listShoppingItems': {
        const targetSpaces =
          payload.spaceId === 'all'
            ? await fetchAllByWhere('spaces', { memberOpenids: OPENID }, null, 'asc', 100)
            : [await assertSpaceMember(payload.spaceId, OPENID)];

        const rows = [];
        for (const sp of targetSpaces) {
          const list = await fetchAllByWhere('shopping_list', { spaceId: sp._id }, 'createdAt', 'desc', 300);
          for (const item of list) {
            rows.push({ ...item, spaceName: sp.name });
          }
        }
        rows.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
        return ok({ items: rows });
      }

      case 'addShoppingItem': {
        await assertSpaceMember(payload.spaceId, OPENID);
        const name = String(payload.name || '').trim();
        if (!name) return fail('待购物品名称不能为空');
        if (!(await isTextSafe(OPENID, [name, payload.unit]))) return fail(UNSAFE_TEXT_MESSAGE);

        const res = await upsertShoppingRow({
          spaceId: payload.spaceId,
          name,
          categoryId: payload.categoryId,
          defaultLocationId: payload.defaultLocationId,
          quantity: payload.quantity,
          unit: payload.unit,
          shelfLifeDays: payload.shelfLifeDays,
          sourceItemId: payload.sourceItemId,
        });
        return ok(res);
      }

      case 'updateShoppingItem': {
        if (!payload.shoppingId) return fail('缺少 shoppingId');
        const existing = await db.collection('shopping_list').doc(payload.shoppingId).get();
        const row = existing.data;
        if (!row) return fail('待购条目不存在');
        await assertSpaceMember(row.spaceId, OPENID);

        const patch = {};
        if (typeof payload.checked === 'boolean') patch.checked = payload.checked;
        if (typeof payload.quantity === 'number') patch.quantity = Math.max(1, payload.quantity);
        if (typeof payload.name === 'string') {
          const cleanName = payload.name.trim();
          if (!cleanName) return fail('待购物品名称不能为空');
          if (cleanName !== row.name && !(await isTextSafe(OPENID, cleanName))) {
            return fail(UNSAFE_TEXT_MESSAGE);
          }
          patch.name = cleanName;
        }
        if (typeof payload.categoryId === 'string' && payload.categoryId) {
          patch.categoryId = payload.categoryId;
        }
        if (typeof payload.defaultLocationId === 'string' && payload.defaultLocationId) {
          patch.defaultLocationId = payload.defaultLocationId;
        }
        if (typeof payload.unit === 'string' && payload.unit.trim()) {
          patch.unit = payload.unit.trim();
        }
        if (typeof payload.shelfLifeDays === 'number' && payload.shelfLifeDays > 0) {
          patch.shelfLifeDays = Math.max(1, Math.floor(payload.shelfLifeDays));
        }

        if (Object.keys(patch).length > 0) {
          await db.collection('shopping_list').doc(row._id).update({ data: patch });
        }
        return ok({ item: { ...row, ...patch } });
      }

      case 'clearCheckedShoppingItems': {
        const targetSpaces =
          payload.spaceId === 'all'
            ? await fetchAllByWhere('spaces', { memberOpenids: OPENID }, null, 'asc', 100)
            : [await assertSpaceMember(payload.spaceId, OPENID)];

        let removedCount = 0;
        for (const sp of targetSpaces) {
          const checkedRows = await fetchAllByWhere(
            'shopping_list',
            { spaceId: sp._id, checked: true },
            'createdAt',
            'desc',
            300
          );
          for (const row of checkedRows) {
            await db.collection('shopping_list').doc(row._id).remove();
            removedCount += 1;
          }
        }
        return ok({ removedCount });
      }

      case 'importLocalBundle': {
        const rawSpaces = Array.isArray(payload.spaces) ? payload.spaces.slice(0, 10) : [];
        const rawItems = Array.isArray(payload.items) ? payload.items.slice(0, 200) : [];
        const rawShopping = Array.isArray(payload.shoppingList) ? payload.shoppingList.slice(0, 100) : [];

        const existingSpaces = await fetchAllByWhere('spaces', { memberOpenids: OPENID }, null, 'asc', 100);
        const spaceByName = new Map(existingSpaces.map((sp) => [String(sp.name || '').trim(), sp]));
        const spaceMap = new Map();
        let importedSpaces = 0;

        for (const sp of rawSpaces) {
          const spName = String(sp?.name || '').trim().slice(0, 20);
          if (!spName) continue;
          const matched = spaceByName.get(spName);
          if (matched) {
            spaceMap.set(sp._id, matched);
            continue;
          }
          const newSpaceData = {
            name: spName,
            ownerOpenid: OPENID,
            memberOpenids: [OPENID],
            inviteCode: String(Math.floor(100000 + Math.random() * 900000)),
            spaceType: sp.spaceType === 'shared' || sp.spaceType === 'personal' ? sp.spaceType : 'family',
            templateId: sp.templateId || 'custom',
            locations: Array.isArray(sp.locations) && sp.locations.length > 0 ? sp.locations : [],
            createdAt: Date.now(),
          };
          const addedSpace = await db.collection('spaces').add({ data: newSpaceData });
          const createdSpace = { _id: addedSpace._id, ...newSpaceData };
          spaceMap.set(sp._id, createdSpace);
          spaceByName.set(spName, createdSpace);
          importedSpaces += 1;
        }

        const fallbackSpace = existingSpaces[0] || Array.from(spaceMap.values())[0];
        if (!fallbackSpace) {
          return fail('未找到可导入的目标云端空间');
        }

        const existingKeysBySpace = new Map();
        const existingShopKeysBySpace = new Map();

        const getItemKeys = async (spaceId) => {
          if (existingKeysBySpace.has(spaceId)) return existingKeysBySpace.get(spaceId);
          const rows = await fetchAllByWhere('items', { spaceId }, null, 'asc', 500);
          const keys = new Set(
            rows.map((r) => `${r.name}|${r.effectiveExpireDate}|${r.locationId}|${r.status}`)
          );
          existingKeysBySpace.set(spaceId, keys);
          return keys;
        };

        const getShopKeys = async (spaceId) => {
          if (existingShopKeysBySpace.has(spaceId)) return existingShopKeysBySpace.get(spaceId);
          const rows = await fetchAllByWhere('shopping_list', { spaceId }, null, 'asc', 300);
          const keys = new Set(rows.map((r) => `${r.name}|${Boolean(r.checked)}`));
          existingShopKeysBySpace.set(spaceId, keys);
          return keys;
        };

        const ownerName = await resolveOwnerName(OPENID);
        let importedItems = 0;
        const now = Date.now();
        for (const raw of rawItems) {
          const targetSpace = spaceMap.get(raw.spaceId) || fallbackSpace;
          const doc = buildItemDocument(
            {
              ...raw,
              expireDate: raw.expireDate || raw.effectiveExpireDate,
              spaceId: targetSpace._id,
              imageFileId:
                typeof raw.imageFileId === 'string' && raw.imageFileId.startsWith('cloud://')
                  ? raw.imageFileId
                  : null,
            },
            OPENID,
            targetSpace,
            now
          );
          if (!doc.name) continue;
          doc.status = raw.status === 'consumed' || raw.status === 'discarded' ? raw.status : 'active';
          doc.resolvedAt = doc.status === 'active' ? null : raw.resolvedAt || now;
          doc.ownerName = doc.ownership === 'public' ? '公用' : ownerName;

          const dedupKey = `${doc.name}|${doc.effectiveExpireDate}|${doc.locationId}|${doc.status}`;
          const keys = await getItemKeys(targetSpace._id);
          if (keys.has(dedupKey)) continue;
          keys.add(dedupKey);
          await db.collection('items').add({ data: doc });
          importedItems += 1;
        }

        let importedShopping = 0;
        for (const raw of rawShopping) {
          const targetSpace = spaceMap.get(raw.spaceId) || fallbackSpace;
          const name = String(raw?.name || '').trim();
          if (!name) continue;
          const checked = Boolean(raw.checked);
          const dedupKey = `${name}|${checked}`;
          const keys = await getShopKeys(targetSpace._id);
          if (keys.has(dedupKey)) continue;
          keys.add(dedupKey);

          await db.collection('shopping_list').add({
            data: {
              spaceId: targetSpace._id,
              name,
              categoryId: raw.categoryId || 'daily',
              defaultLocationId: raw.defaultLocationId || targetSpace.locations?.[0]?.id || 'fridge_chill',
              quantity: Math.max(1, Number(raw.quantity) || 1),
              unit: String(raw.unit || '份').trim() || '份',
              shelfLifeDays: Number(raw.shelfLifeDays) || 7,
              checked,
              sourceItemId: null,
              createdAt: raw.createdAt || now,
            },
          });
          importedShopping += 1;
        }

        return ok({ importedSpaces, importedItems, importedShopping });
      }

      case 'deleteShoppingItem': {
        if (!payload.shoppingId) return fail('缺少 shoppingId');
        const existing = await db.collection('shopping_list').doc(payload.shoppingId).get();
        const row = existing.data;
        if (!row) return fail('待购条目不存在');
        await assertSpaceMember(row.spaceId, OPENID);

        await db.collection('shopping_list').doc(row._id).remove();
        return ok({ deleted: true });
      }

      case 'restockShoppingItems': {
        const shoppingIds = Array.isArray(payload.shoppingIds) ? payload.shoppingIds : [];
        if (shoppingIds.length === 0) return fail('请先勾选已采购的物品');

        const spaceCache = new Map();
        const now = Date.now();
        const todayYMD = getBeijingTodayYMD(now);
        const createdItems = [];

        for (const sid of shoppingIds.slice(0, 30)) {
          const shopDoc = await db.collection('shopping_list').doc(sid).get();
          const row = shopDoc.data;
          if (!row) continue;

          let space = spaceCache.get(row.spaceId);
          if (!space) {
            space = await assertSpaceMember(row.spaceId, OPENID);
            spaceCache.set(row.spaceId, space);
          }

          const shelfLifeDays = Math.max(1, Number(row.shelfLifeDays) || 7);
          const doc = buildItemDocument(
            {
              spaceId: row.spaceId,
              name: row.name,
              categoryId: row.categoryId,
              locationId: row.defaultLocationId || space.locations?.[0]?.id || 'fridge_chill',
              quantity: row.quantity || 1,
              unit: row.unit || '份',
              purchaseDate: todayYMD,
              shelfLifeDays,
              expireDate: addDaysYMD(todayYMD, shelfLifeDays),
              remindDaysBefore: shelfLifeDays <= 3 ? 1 : 2,
              ownership: space.spaceType === 'shared' ? 'personal' : 'public',
            },
            OPENID,
            space,
            now
          );
          const added = await db.collection('items').add({ data: doc });
          createdItems.push({ _id: added._id, ...doc, spaceName: space.name });
          await db.collection('shopping_list').doc(row._id).remove();
        }

        return ok({ items: createdItems });
      }

      default:
        return fail(`未知 action: ${action}`);
    }
  } catch (err) {
    console.error('itemManager error:', err);
    return fail(err.message || '服务异常');
  }
};

exports._helpers = {
  sanitizeImageFileId,
  addDaysYMD,
  computeEffectiveExpireDate,
  fetchAllByWhere,
  getBeijingTodayYMD,
  getBeijingYearMonth,
};
