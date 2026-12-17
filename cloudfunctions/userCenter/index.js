const https = require('https');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const DEFAULT_LOCATIONS = [
  { id: 'fridge_chill', name: '冰箱冷藏', icon: '冷', sortOrder: 1, group: '冷鲜', trayTheme: 'cool', subtitle: '4°C 保鲜' },
  { id: 'fridge_freeze', name: '冰箱冷冻', icon: '冻', sortOrder: 2, group: '冷鲜', trayTheme: 'freeze', subtitle: '-18°C 深冻' },
  { id: 'pantry', name: '厨房储物柜', icon: '柜', sortOrder: 3, group: '橱柜', trayTheme: 'warm', subtitle: '常温避光' },
  { id: 'medicine_box', name: '家庭药箱', icon: '药', sortOrder: 4, group: '药妆', trayTheme: 'clean', subtitle: '常备药品' },
  { id: 'vanity', name: '洗漱化妆台', icon: '妆', sortOrder: 5, group: '药妆', trayTheme: 'clean', subtitle: '开封护肤' },
];

/** 微信提醒次数最多攒多少次（与小程序 presets.SUBSCRIBE_QUOTA_MAX 一致） */
const SUBSCRIBE_QUOTA_MAX = 30;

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

function generateInviteCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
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
          timeout: 4500,
        },
        (res) => {
          res.resume();
          const okStatus = res.statusCode >= 200 && res.statusCode < 300;
          resolve({
            sent: okStatus,
            statusCode: res.statusCode || null,
            errMsg: okStatus ? null : `HTTP ${res.statusCode}`,
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ sent: false, statusCode: null, errMsg: '请求超时' });
      });
      req.on('error', (err) => {
        resolve({ sent: false, statusCode: null, errMsg: err.message || '网络异常' });
      });
      req.write(payloadStr);
      req.end();
    } catch (err) {
      resolve({ sent: false, statusCode: null, errMsg: err.message || '请求异常' });
    }
  });
}

async function createDefaultSpace(openid) {
  const now = Date.now();
  const spaceData = {
    name: '我的小家',
    ownerOpenid: openid,
    memberOpenids: [openid],
    inviteCode: generateInviteCode(),
    spaceType: 'family',
    templateId: 'home',
    locations: DEFAULT_LOCATIONS,
    createdAt: now,
  };
  const spaceRes = await db.collection('spaces').add({ data: spaceData });
  return { _id: spaceRes._id, ...spaceData };
}

/** 旧品牌「鲜期管家」时期的默认昵称，视为没设置过 */
const LEGACY_DEFAULT_NICKNAME = '鲜期用户';
const DEFAULT_NICKNAME = '新鲜主理人';

function normalizeUser(user) {
  const remindConfig = user.remindConfig || {};
  const nick = String(user.nickName || '').trim();
  return {
    ...user,
    nickName: !nick || nick === LEGACY_DEFAULT_NICKNAME ? DEFAULT_NICKNAME : nick,
    remindConfig: {
      enabled: remindConfig.enabled !== false,
      remindHour: Number.isFinite(Number(remindConfig.remindHour)) ? Number(remindConfig.remindHour) : 8,
      webhookUrl: String(remindConfig.webhookUrl || ''),
      mutedSpaceIds: Array.isArray(remindConfig.mutedSpaceIds) ? remindConfig.mutedSpaceIds : [],
    },
  };
}

async function ensureUserAndSpace(openid, payload = {}) {
  const existing = await db.collection('users').where({ openid }).limit(1).get();
  let user = existing.data[0];
  let space = null;

  if (!user) {
    space = await createDefaultSpace(openid);
    const now = Date.now();
    const newUser = {
      openid,
      nickName: String(payload.nickName || '新鲜主理人').trim() || '新鲜主理人',
      avatarUrl: String(payload.avatarUrl || ''),
      currentSpaceId: space._id,
      subscribeQuota: 0,
      remindConfig: {
        enabled: true,
        remindHour: 8,
        webhookUrl: '',
        mutedSpaceIds: [],
      },
      lastNotifiedDate: '',
      createdAt: now,
      updatedAt: now,
    };
    const userRes = await db.collection('users').add({ data: newUser });
    user = { _id: userRes._id, ...newUser };
    return { user, space };
  }

  if (user.currentSpaceId) {
    try {
      const spaceDoc = await db.collection('spaces').doc(user.currentSpaceId).get();
      if (spaceDoc.data && Array.isArray(spaceDoc.data.memberOpenids) && spaceDoc.data.memberOpenids.includes(openid)) {
        space = spaceDoc.data;
      }
    } catch {
      space = null;
    }
  }

  if (user.nickName === LEGACY_DEFAULT_NICKNAME) {
    // 顺手把旧默认昵称写回成新的，成员列表、物品归属里也就跟着变了
    try {
      await db.collection('users').doc(user._id).update({ data: { nickName: DEFAULT_NICKNAME } });
      user = { ...user, nickName: DEFAULT_NICKNAME };
    } catch {
      // 写回失败不影响读取，normalizeUser 仍会显示新默认名
    }
  }

  if (!space) {
    const joined = await db.collection('spaces').where({ memberOpenids: openid }).limit(1).get();
    if (joined.data.length > 0) {
      space = joined.data[0];
    } else {
      space = await createDefaultSpace(openid);
    }
    await db.collection('users').doc(user._id).update({
      data: {
        currentSpaceId: space._id,
        updatedAt: Date.now(),
      },
    });
    user = { ...user, currentSpaceId: space._id };
  }

  return { user: normalizeUser(user), space };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const { action, payload = {} } = event || {};

  try {
    switch (action) {
      case 'initProfile':
      case 'getProfile': {
        const result = await ensureUserAndSpace(OPENID, payload);
        return ok(result);
      }

      case 'updateProfile': {
        const { user } = await ensureUserAndSpace(OPENID);
        const nickName = String(payload.nickName || user.nickName || '新鲜主理人').trim().slice(0, 24);
        if (nickName !== user.nickName && !(await isTextSafe(OPENID, nickName))) {
          return fail(UNSAFE_TEXT_MESSAGE);
        }
        const avatarUrl =
          typeof payload.avatarUrl === 'string' ? payload.avatarUrl : user.avatarUrl || '';
        const updatedAt = Date.now();

        await db.collection('users').doc(user._id).update({
          data: {
            nickName: nickName || '新鲜主理人',
            avatarUrl,
            updatedAt,
          },
        });

        return ok({
          user: { ...user, nickName: nickName || '新鲜主理人', avatarUrl, updatedAt },
        });
      }

      case 'updateRemindConfig': {
        const { user } = await ensureUserAndSpace(OPENID);
        const enabled = Boolean(payload.enabled);
        const rawHour = Number(payload.remindHour);
        const remindHour = Number.isFinite(rawHour) ? Math.min(23, Math.max(0, Math.floor(rawHour))) : 8;
        const webhookUrl = String(payload.webhookUrl || '').trim();
        const mutedSpaceIds = Array.isArray(payload.mutedSpaceIds)
          ? Array.from(new Set(payload.mutedSpaceIds.map((id) => String(id || '').trim()).filter(Boolean)))
          : user.remindConfig.mutedSpaceIds || [];

        if (webhookUrl && !isAllowedHttpsWebhook(webhookUrl)) {
          return fail('Webhook 地址必须为公网 https:// 地址');
        }

        const remindConfig = {
          enabled,
          remindHour,
          webhookUrl,
          mutedSpaceIds,
        };

        await db.collection('users').doc(user._id).update({
          data: {
            remindConfig: _.set(remindConfig),
            updatedAt: Date.now(),
          },
        });

        return ok({ remindConfig });
      }

      case 'addSubscribeQuota': {
        const { user } = await ensureUserAndSpace(OPENID);
        const rawDelta = Number(payload.delta);
        const wanted = Number.isFinite(rawDelta) ? Math.max(1, Math.min(20, Math.floor(rawDelta))) : 1;
        const current = Number(user.subscribeQuota) || 0;
        const delta = Math.min(wanted, SUBSCRIBE_QUOTA_MAX - current);
        if (delta <= 0) {
          return ok({ subscribeQuota: current, capped: true });
        }

        await db.collection('users').doc(user._id).update({
          data: {
            subscribeQuota: _.inc(delta),
            updatedAt: Date.now(),
          },
        });

        const updated = await db.collection('users').doc(user._id).get();
        return ok({ subscribeQuota: updated.data?.subscribeQuota ?? (user.subscribeQuota || 0) + delta });
      }

      case 'listNotificationLogs': {
        const rawLimit = Number(payload.limit);
        const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 20;
        const res = await db
          .collection('notification_logs')
          .where({ openid: OPENID })
          .orderBy('sentAt', 'desc')
          .limit(limit)
          .get();
        return ok({ logs: res.data || [] });
      }

      case 'testWebhook': {
        const { user } = await ensureUserAndSpace(OPENID);
        const webhookUrl = String(payload.webhookUrl || user.remindConfig?.webhookUrl || '').trim();
        if (!isAllowedHttpsWebhook(webhookUrl)) {
          return fail('请先填写有效的公网 https:// Webhook 地址');
        }

        const title = '还新鲜吗 Webhook 测试通知';
        const content = `${title}\n当前空间通知通道连接正常，临期汇总将按设定整点推送到此地址。`;
        const isWeCom = webhookUrl.includes('qyapi.weixin.qq.com');
        const body = isWeCom
          ? { msgtype: 'text', text: { content } }
          : { title, body: content, text: content };

        const result = await postJsonHttps(webhookUrl, body);
        await db.collection('notification_logs').add({
          data: {
            openid: OPENID,
            spaceId: user.currentSpaceId || '',
            channel: 'webhook',
            itemIds: [],
            summaryText: 'Webhook 连通性测试',
            status: result.sent ? 'success' : 'failed',
            errCode: result.sent ? 0 : result.statusCode || -1,
            errMsg: result.errMsg,
            sentAt: Date.now(),
          },
        });

        return ok({
          sent: result.sent,
          message: result.sent ? '测试通知已发送' : result.errMsg || '发送失败',
        });
      }

      default:
        return fail(`未知 action: ${action}`);
    }
  } catch (err) {
    console.error('userCenter error:', err);
    return fail(err.message || '服务异常');
  }
};

exports._helpers = { isAllowedHttpsWebhook };
