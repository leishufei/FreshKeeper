const https = require('https');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const MAX_LIMIT = 100;

/** 与小程序端 constants/config.ts 保持一致的订阅消息模板 ID（通过云函数环境变量配置） */
const SUBSCRIBE_TEMPLATE_ID = process.env.SUBSCRIBE_TEMPLATE_ID || '';

/** 模板字段键名（按模板「详细内容」里的 {{xxx.DATA}}），可用环境变量覆盖 */
const KEY_ITEM = process.env.SUB_KEY_ITEM || 'thing5';
const KEY_DATE = process.env.SUB_KEY_DATE || 'time16';
const KEY_SUMMARY = process.env.SUB_KEY_SUMMARY || 'thing3';
const KEY_LOCATION = process.env.SUB_KEY_LOCATION || 'thing10';

/**
 * 点订阅消息打开哪个版本：formal 正式版（默认）/ trial 体验版 / developer 开发版。
 * 上线前用体验版测试提醒时，把环境变量 MINIPROGRAM_STATE 设为 trial，正式发布后删掉或改回 formal。
 */
const MINIPROGRAM_STATE = ['formal', 'trial', 'developer'].includes(process.env.MINIPROGRAM_STATE)
  ? process.env.MINIPROGRAM_STATE
  : 'formal';

const LOCATION_NAME_MAP = {
  fridge_chill: '冰箱冷藏',
  fridge_freeze: '冰箱冷冻',
  pantry: '厨房储物柜',
  medicine_box: '家庭药箱',
  vanity: '洗漱化妆台',
  office_chill: '公共冷藏层',
  desk_drawer: '工位零食抽屉',
};

function getBeijingTimeParts(nowMs = Date.now()) {
  const nowBeijing = new Date(nowMs + 8 * 60 * 60 * 1000);
  const currentHour = nowBeijing.getUTCHours();
  const todayYMD = nowBeijing.toISOString().slice(0, 10);
  const todayStartMs = new Date(`${todayYMD}T00:00:00+08:00`).getTime();
  const todayEndMs = todayStartMs + 24 * 60 * 60 * 1000 - 1;
  return { currentHour, todayYMD, todayStartMs, todayEndMs };
}

function truncateThing(text, maxLen = 20) {
  const str = String(text || '').trim();
  if (str.length <= maxLen) return str;
  if (maxLen <= 1) return str.slice(0, maxLen);
  return `${str.slice(0, maxLen - 1)}…`;
}

/** 订阅消息 time/date 字段统一用「2026年12月13日」格式，两种字段类型都接受 */
function formatSubscribeDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return String(ymd || '');
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
}

function isAllowedHttpsWebhook(rawUrl) {
  try {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed || trimmed.length > 512) return false;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
    if (!host) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    if (host.includes(':')) {
      if (
        host === '::1' ||
        host === '::' ||
        host.startsWith('fe80:') ||
        host.startsWith('fc') ||
        host.startsWith('fd') ||
        host.startsWith('::ffff:')
      ) {
        return false;
      }
      return true;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      return true;
    }
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host);
  } catch {
    return false;
  }
}

function postJsonHttps(targetUrl, bodyObj) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(targetUrl);
      const payloadStr = JSON.stringify(bodyObj);
      const req = https.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payloadStr),
          },
          timeout: 4000,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
      req.write(payloadStr);
      req.end();
    } catch {
      resolve(false);
    }
  });
}

async function sendOptionalWebhook(webhookUrl, title, lines) {
  if (!isAllowedHttpsWebhook(webhookUrl)) return false;
  const content = [title, ...lines].join('\n');
  const isWeCom = webhookUrl.includes('qyapi.weixin.qq.com');
  const body = isWeCom
    ? { msgtype: 'text', text: { content } }
    : { title, body: content, text: content };
  return postJsonHttps(webhookUrl, body);
}

async function fetchUsersForHour(currentHour, todayYMD, maxUsers = 1000) {
  const users = [];
  let skip = 0;
  while (users.length < maxUsers) {
    const batchSize = Math.min(MAX_LIMIT, maxUsers - users.length);
    const res = await db
      .collection('users')
      .where({
        'remindConfig.enabled': true,
        'remindConfig.remindHour': currentHour,
        lastNotifiedDate: _.neq(todayYMD),
      })
      .skip(skip)
      .limit(batchSize)
      .get();
    const list = res.data || [];
    users.push(...list);
    if (list.length < batchSize) break;
    skip += list.length;
  }
  return users;
}

async function fetchUserSpaces(openid) {
  const spaces = [];
  let skip = 0;
  while (spaces.length < 100) {
    const res = await db
      .collection('spaces')
      .where({ memberOpenids: openid })
      .skip(skip)
      .limit(MAX_LIMIT)
      .get();
    const list = res.data || [];
    spaces.push(...list);
    if (list.length < MAX_LIMIT) break;
    skip += list.length;
  }
  return spaces;
}

async function fetchUrgentItemsForSpace(spaceId, todayEndMs, maxRecords = 500) {
  const rows = [];
  let skip = 0;
  while (rows.length < maxRecords) {
    const batchSize = Math.min(MAX_LIMIT, maxRecords - rows.length);
    const res = await db
      .collection('items')
      .where({
        spaceId,
        status: 'active',
        nextRemindTimestamp: _.lte(todayEndMs),
      })
      .orderBy('effectiveExpireTimestamp', 'asc')
      .skip(skip)
      .limit(batchSize)
      .get();
    const list = res.data || [];
    rows.push(...list);
    if (list.length < batchSize) break;
    skip += list.length;
  }
  return rows;
}

function isItemForUserInSpace(item, space, openid) {
  if (space.spaceType !== 'shared') return true;
  if (item.ownership === 'public') return true;
  const owner = item.ownerOpenid || item.createdBy;
  return owner === openid;
}

exports.main = async () => {
  const { currentHour, todayYMD, todayStartMs, todayEndMs } = getBeijingTimeParts();
  const candidateUsers = await fetchUsersForHour(currentHour, todayYMD);

  let sentCount = 0;
  let webhookSentCount = 0;

  for (const user of candidateUsers) {
    const hasWeChatQuota = Number(user.subscribeQuota) > 0 && Boolean(SUBSCRIBE_TEMPLATE_ID);
    const webhookUrl = String(user.remindConfig?.webhookUrl || '').trim();
    const hasWebhook = isAllowedHttpsWebhook(webhookUrl);

    if (!hasWeChatQuota && !hasWebhook) continue;

    const mutedIds = new Set(
      Array.isArray(user.remindConfig?.mutedSpaceIds) ? user.remindConfig.mutedSpaceIds : []
    );

    const joinedSpaces = await fetchUserSpaces(user.openid);
    const activeSpaces = joinedSpaces.filter((sp) => !mutedIds.has(sp._id));
    if (activeSpaces.length === 0) continue;

    const mergedItems = [];
    const hitSpaceMap = new Map();

    for (const space of activeSpaces) {
      const spaceUrgentItems = await fetchUrgentItemsForSpace(space._id, todayEndMs, 500);

      const locMap = { ...LOCATION_NAME_MAP };
      for (const loc of space.locations || []) {
        if (loc.id && loc.name) locMap[loc.id] = loc.name;
      }

      for (const item of spaceUrgentItems) {
        if (!isItemForUserInSpace(item, space, user.openid)) continue;
        const locName = locMap[item.locationId] || '收纳格';
        mergedItems.push({
          ...item,
          _spaceName: space.name || '我的空间',
          _locName: locName,
        });
        hitSpaceMap.set(space._id, space.name || '我的空间');
      }
    }

    if (!mergedItems.length) continue;

    mergedItems.sort(
      (a, b) => Number(a.effectiveExpireTimestamp || 0) - Number(b.effectiveExpireTimestamp || 0)
    );

    let expiredCount = 0;
    let expiringCount = 0;
    for (const item of mergedItems) {
      if (item.effectiveExpireTimestamp < todayStartMs) {
        expiredCount += 1;
      } else {
        expiringCount += 1;
      }
    }

    const first = mergedItems[0];
    const itemNames =
      mergedItems.length > 1 ? `${first.name}等${mergedItems.length}件` : first.name;
    const summaryText =
      expiredCount > 0
        ? `${expiredCount}件已过期，${expiringCount}件临期`
        : `${expiringCount}件物品即将到期`;

    const hitSpaceNames = Array.from(hitSpaceMap.values());
    const locationText =
      hitSpaceNames.length > 1
        ? `${hitSpaceNames[0]}等${hitSpaceNames.length}个空间`
        : `${first._spaceName}·${first._locName}`;

    let wechatSuccess = false;
    if (hasWeChatQuota) {
      try {
        await cloud.openapi.subscribeMessage.send({
          touser: user.openid,
          templateId: SUBSCRIBE_TEMPLATE_ID,
          page: 'pages/dashboard/index?from=remind',
          miniprogramState: MINIPROGRAM_STATE,
          lang: 'zh_CN',
          data: {
            [KEY_ITEM]: { value: truncateThing(itemNames, 20) },
            [KEY_DATE]: { value: formatSubscribeDate(first.effectiveExpireDate) },
            [KEY_SUMMARY]: { value: truncateThing(summaryText, 20) },
            [KEY_LOCATION]: { value: truncateThing(locationText, 20) },
          },
        });

        await db
          .collection('users')
          .doc(user._id)
          .update({
            data: {
              subscribeQuota: _.inc(-1),
              lastNotifiedDate: todayYMD,
              updatedAt: Date.now(),
            },
          });

        await db.collection('notification_logs').add({
          data: {
            openid: user.openid,
            spaceId: first.spaceId,
            channel: 'wechat',
            itemIds: mergedItems.map((i) => i._id),
            summaryText,
            status: 'success',
            errCode: 0,
            errMsg: null,
            sentAt: Date.now(),
          },
        });
        wechatSuccess = true;
        sentCount += 1;
      } catch (err) {
        const errCode = err.errCode || err.code || -1;
        if (errCode === 43101) {
          await db.collection('users').doc(user._id).update({
            data: { subscribeQuota: 0, updatedAt: Date.now() },
          });
        }

        await db.collection('notification_logs').add({
          data: {
            openid: user.openid,
            spaceId: first.spaceId,
            channel: 'wechat',
            itemIds: mergedItems.map((i) => i._id),
            summaryText,
            status: 'failed',
            errCode,
            errMsg: err.message || String(err),
            sentAt: Date.now(),
          },
        });
      }
    }

    if (hasWebhook) {
      const detailLines = mergedItems
        .slice(0, 10)
        .map((it) => `- [${it._spaceName}] ${it.name}（到期 ${it.effectiveExpireDate}）`);
      const okHook = await sendOptionalWebhook(
        webhookUrl,
        `鲜期管家每日提醒：${summaryText}`,
        detailLines
      );
      await db.collection('notification_logs').add({
        data: {
          openid: user.openid,
          spaceId: first.spaceId,
          channel: 'webhook',
          itemIds: mergedItems.map((i) => i._id),
          summaryText,
          status: okHook ? 'success' : 'failed',
          errCode: okHook ? 0 : -1,
          errMsg: okHook ? null : 'Webhook 推送失败',
          sentAt: Date.now(),
        },
      });
      if (okHook) {
        webhookSentCount += 1;
        if (!wechatSuccess) {
          await db.collection('users').doc(user._id).update({
            data: { lastNotifiedDate: todayYMD, updatedAt: Date.now() },
          });
        }
      }
    }
  }

  return {
    currentHour,
    todayYMD,
    checkedUsers: candidateUsers.length,
    sentCount,
    webhookSentCount,
    missingTemplateId: !SUBSCRIBE_TEMPLATE_ID,
  };
};

exports._helpers = {
  getBeijingTimeParts,
  truncateThing,
  formatSubscribeDate,
  isAllowedHttpsWebhook,
};
