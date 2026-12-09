const https = require('https');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const EXTERNAL_BARCODE_API_URL = process.env.BARCODE_API_URL || '';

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

function inferCategoryFromTags(tags = []) {
  const joined = Array.isArray(tags) ? tags.join(',').toLowerCase() : String(tags || '').toLowerCase();
  if (!joined) return 'snack_drink';
  if (joined.includes('milk') || joined.includes('dairy') || joined.includes('yogurt')) return 'meat_egg_dairy';
  if (joined.includes('sauce') || joined.includes('condiment') || joined.includes('oil')) return 'condiment';
  if (joined.includes('medicine') || joined.includes('health')) return 'medicine';
  if (joined.includes('cosmetic') || joined.includes('skin')) return 'skincare';
  return 'snack_drink';
}

function normalizeExternalProduct(barcode, parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const candidate = parsed.data || parsed.product || parsed;
  if (!candidate || typeof candidate !== 'object') return null;

  const rawName = candidate.name || candidate.product_name || candidate.goodsName || candidate.title || '';
  const name = String(rawName).trim().slice(0, 60);
  if (!name) return null;

  const categoryId =
    candidate.categoryId || inferCategoryFromTags(candidate.categories_tags || candidate.category);
  const defaultLocationId =
    candidate.defaultLocationId || (categoryId === 'meat_egg_dairy' ? 'fridge_chill' : 'pantry');
  const shelfLifeNum = Number(candidate.defaultShelfLifeDays || candidate.shelfLifeDays);

  return {
    barcode,
    name,
    categoryId,
    defaultLocationId,
    defaultShelfLifeDays: Number.isFinite(shelfLifeNum) && shelfLifeNum > 0 ? Math.floor(shelfLifeNum) : null,
    spec: String(candidate.spec || candidate.quantity || candidate.standard || '').trim().slice(0, 40),
    source: 'api',
    updatedAt: Date.now(),
  };
}

function fetchExternalBarcode(barcode) {
  if (!EXTERNAL_BARCODE_API_URL || !/^https:\/\//i.test(EXTERNAL_BARCODE_API_URL)) {
    return Promise.resolve(null);
  }
  const url = `${EXTERNAL_BARCODE_API_URL}${EXTERNAL_BARCODE_API_URL.includes('?') ? '&' : '?'}barcode=${encodeURIComponent(barcode)}`;
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: 3500 }, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          resolve(normalizeExternalProduct(barcode, parsed));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const { action, payload = {} } = event || {};

  try {
    switch (action) {
      case 'lookupBarcode': {
        const barcode = String(payload.barcode || '').trim();
        if (!barcode || barcode.length > 64) return fail('条形码格式无效');

        const cached = await db.collection('barcode_cache').where({ barcode }).limit(1).get();
        if (cached.data.length > 0) {
          return ok({ hit: true, product: cached.data[0] });
        }

        const externalProduct = await fetchExternalBarcode(barcode);
        if (externalProduct) {
          await db.collection('barcode_cache').add({ data: externalProduct });
          return ok({ hit: true, product: externalProduct });
        }

        return ok({ hit: false, product: null });
      }

      case 'saveBarcodeCache': {
        const barcode = String(payload.barcode || '').trim();
        const name = String(payload.name || '').trim().slice(0, 60);
        if (!barcode || barcode.length > 64 || !name) return fail('缺少必要商品信息');
        // 条码字典对所有用户共享，写入前必须过内容安全
        if (!(await isTextSafe(OPENID, [name, payload.spec]))) return fail(UNSAFE_TEXT_MESSAGE);

        const doc = {
          barcode,
          name,
          categoryId: payload.categoryId || 'daily',
          defaultLocationId: payload.defaultLocationId || 'pantry',
          defaultShelfLifeDays: payload.defaultShelfLifeDays || null,
          spec: String(payload.spec || '').trim().slice(0, 40),
          source: 'user_contributed',
          updatedAt: Date.now(),
        };

        const existing = await db.collection('barcode_cache').where({ barcode }).limit(1).get();
        if (existing.data.length > 0) {
          await db.collection('barcode_cache').doc(existing.data[0]._id).update({ data: doc });
        } else {
          await db.collection('barcode_cache').add({ data: doc });
        }

        return ok({ cached: true });
      }

      default:
        return fail(`未知 action: ${action}`);
    }
  } catch (err) {
    console.error('barcodeLookup error:', err);
    return fail(err.message || '服务异常');
  }
};

exports._helpers = { normalizeExternalProduct };
