const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { after, before, describe, it } = require('node:test');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
let tmpOutDir = '';
let dateUtil;
let presetsMod;
let localDbMod;
let validatorMod;
let parseMod;

function compileMiniprogramToTmp(outDir) {
  const configPath = path.join(ROOT, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT);
  const program = ts.createProgram(parsed.fileNames, {
    ...parsed.options,
    noEmit: false,
    outDir,
    rootDir: path.join(ROOT, 'miniprogram'),
    module: ts.ModuleKind.CommonJS,
  });
  const emitResult = program.emit();
  const diagnostics = ts.getPreEmitDiagnostics(program).concat(emitResult.diagnostics);
  const errors = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
  assert.equal(errors.length, 0, 'TypeScript compilation for tests should have zero errors');
}

function loadCloudFunctionWithMockSdk(relPath, mockDb, openid = 'user_owner') {
  const fullPath = path.join(ROOT, relPath);
  const originalLoad = Module._load;
  const sentMessages = [];
  const deletedFiles = [];
  const secChecks = [];

  const mockSdk = {
    DYNAMIC_CURRENT_ENV: 'test-env',
    init: () => {},
    getWXContext: () => ({ OPENID: openid }),
    database: () => mockDb,
    deleteFile: async ({ fileList }) => {
      deletedFiles.push(...(fileList || []));
      return { fileList: [] };
    },
    openapi: {
      security: {
        msgSecCheck: async (args) => {
          secChecks.push(args);
          if (mockDb._nextSecCheckError) {
            const err = mockDb._nextSecCheckError;
            mockDb._nextSecCheckError = null;
            throw err;
          }
          const risky = (mockDb._riskyWords || []).some((w) => String(args.content).includes(w));
          return { errcode: 0, result: { suggest: risky ? 'risky' : 'pass', label: risky ? 20001 : 100 } };
        },
      },
      subscribeMessage: {
        send: async (args) => {
          sentMessages.push(args);
          if (mockDb._nextSendError) {
            const err = mockDb._nextSendError;
            mockDb._nextSendError = null;
            throw err;
          }
          return { errCode: 0 };
        },
      },
    },
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'wx-server-sdk') return mockSdk;
    return originalLoad.call(this, request, parent, isMain);
  };

  delete require.cache[require.resolve(fullPath)];
  try {
    const fnModule = require(fullPath);
    return { fnModule, sentMessages, deletedFiles, secChecks };
  } finally {
    Module._load = originalLoad;
  }
}

function createMockCloudDb(seedCollections) {
  const store = JSON.parse(JSON.stringify(seedCollections));
  let seq = 1;

  const command = {
    inc: (n) => ({ __op: 'inc', val: n }),
    set: (v) => ({ __op: 'set', val: v }),
    addToSet: (v) => ({ __op: 'addToSet', val: v }),
    gt: (v) => ({ __cmp: 'gt', val: v }),
    lte: (v) => ({ __cmp: 'lte', val: v }),
    neq: (v) => ({ __cmp: 'neq', val: v }),
    in: (arr) => ({ __cmp: 'in', val: arr }),
  };

  function getNested(obj, keyPath) {
    return keyPath.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
  }

  function matchesWhere(doc, whereObj) {
    return Object.entries(whereObj || {}).every(([k, expected]) => {
      const actual = getNested(doc, k);
      if (expected && typeof expected === 'object' && expected.__cmp) {
        if (expected.__cmp === 'gt') return actual > expected.val;
        if (expected.__cmp === 'lte') return actual <= expected.val;
        if (expected.__cmp === 'neq') return actual !== expected.val;
        if (expected.__cmp === 'in') return expected.val.includes(actual);
      }
      if (Array.isArray(actual) && !Array.isArray(expected)) {
        return actual.includes(expected);
      }
      return actual === expected;
    });
  }

  function applyPatch(doc, data) {
    for (const [k, v] of Object.entries(data || {})) {
      if (v && typeof v === 'object' && v.__op === 'inc') {
        doc[k] = (Number(doc[k]) || 0) + v.val;
      } else if (v && typeof v === 'object' && v.__op === 'set') {
        doc[k] = v.val;
      } else if (v && typeof v === 'object' && v.__op === 'addToSet') {
        if (!Array.isArray(doc[k])) doc[k] = [];
        if (!doc[k].includes(v.val)) doc[k].push(v.val);
      } else {
        doc[k] = v;
      }
    }
  }

  function buildQuery(colName, whereObj = {}, orderField = null, orderDir = 'asc', skipCount = 0, limitCount = 100) {
    return {
      orderBy(field, dir = 'asc') {
        return buildQuery(colName, whereObj, field, dir, skipCount, limitCount);
      },
      skip(n) {
        return buildQuery(colName, whereObj, orderField, orderDir, n, limitCount);
      },
      limit(n) {
        return buildQuery(colName, whereObj, orderField, orderDir, skipCount, Math.min(100, n));
      },
      async get() {
        let rows = (store[colName] || []).filter((d) => matchesWhere(d, whereObj));
        if (orderField) {
          rows = rows.slice().sort((a, b) => {
            const av = a[orderField] ?? 0;
            const bv = b[orderField] ?? 0;
            return orderDir === 'desc' ? bv - av : av - bv;
          });
        }
        return { data: rows.slice(skipCount, skipCount + limitCount).map((r) => ({ ...r })) };
      },
      async update({ data }) {
        let updated = 0;
        for (const doc of store[colName] || []) {
          if (matchesWhere(doc, whereObj)) {
            applyPatch(doc, data);
            updated += 1;
          }
        }
        return { stats: { updated } };
      },
      async count() {
        return { total: (store[colName] || []).filter((d) => matchesWhere(d, whereObj)).length };
      },
      async remove() {
        const before = (store[colName] || []).length;
        store[colName] = (store[colName] || []).filter((d) => !matchesWhere(d, whereObj));
        return { stats: { removed: before - store[colName].length } };
      },
    };
  }

  return {
    command,
    _store: store,
    _nextSendError: null,
    collection(colName) {
      if (!store[colName]) store[colName] = [];
      return {
        where(whereObj) {
          return buildQuery(colName, whereObj);
        },
        doc(id) {
          return {
            async get() {
              const found = store[colName].find((d) => d._id === id);
              return { data: found ? { ...found } : null };
            },
            async update({ data }) {
              const found = store[colName].find((d) => d._id === id);
              if (found) applyPatch(found, data);
              return { stats: { updated: found ? 1 : 0 } };
            },
            async remove() {
              store[colName] = store[colName].filter((d) => d._id !== id);
              return { stats: { removed: 1 } };
            },
          };
        },
        async add({ data }) {
          const id = `${colName}_${seq++}`;
          store[colName].push({ _id: id, ...data });
          return { _id: id };
        },
      };
    },
  };
}

before(() => {
  tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freshkeeper-test-'));
  compileMiniprogramToTmp(tmpOutDir);
  dateUtil = require(path.join(tmpOutDir, 'utils', 'date.js'));
  presetsMod = require(path.join(tmpOutDir, 'constants', 'presets.js'));
  localDbMod = require(path.join(tmpOutDir, 'services', 'local-db.js'));
  validatorMod = require(path.join(tmpOutDir, 'utils', 'validator.js'));
  parseMod = require(path.join(tmpOutDir, 'utils', 'parse.js'));
});

after(() => {
  if (tmpOutDir && fs.existsSync(tmpOutDir)) {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }
});

describe('FreshKeeper date, PAO, and icon/freezer rules', () => {
  it('computes DST-safe calendar additions and day differences', () => {
    assert.equal(dateUtil.addDaysToYMD('2026-03-07', 3), '2026-03-10');
    assert.equal(dateUtil.daysBetweenYMD('2026-03-07', '2026-03-10'), 3);
    assert.equal(dateUtil.getRemainingDays('2026-12-04', '2026-12-05'), -1);
  });

  it('computes PAO effectiveExpireDate as min(expireDate, openedDate + openedShelfLifeDays)', () => {
    const earlier = dateUtil.computeEffectiveExpireDate({
      expireDate: '2026-12-30',
      isOpened: true,
      openedDate: '2026-12-05',
      openedShelfLifeDays: 3,
    });
    assert.equal(earlier, '2026-12-08');

    const original = dateUtil.computeEffectiveExpireDate({
      expireDate: '2026-12-06',
      isOpened: true,
      openedDate: '2026-12-05',
      openedShelfLifeDays: 7,
    });
    assert.equal(original, '2026-12-06');
  });

  it('resolves item icons and restricts transferToFreezer to freezable categories outside freeze trays', () => {
    assert.equal(presetsMod.resolveItemIconKey({ name: '冰美式冷萃液', categoryId: 'snack_drink' }), 'coffee');
    assert.equal(presetsMod.resolveItemIconKey({ name: '玻璃水', categoryId: 'auto_supply' }), 'fluid');
    // 旧数据里按分类兜底存下的 iconKey（如肉类存成 milk）会被新的分类兜底替换
    assert.equal(presetsMod.resolveItemIconKey({ name: '神秘食材', categoryId: 'meat_egg_dairy', iconKey: 'milk' }), 'chicken');
    // 用户手动挑选的图标优先
    assert.equal(presetsMod.resolveItemIconKey({ name: '牛奶', categoryId: 'meat_egg_dairy', iconKey: 'cheese', iconPicked: true }), 'cheese');
    assert.equal(presetsMod.resolveItemIconKey({ name: '不认识的东西', categoryId: 'seafood' }), 'fish');
    assert.equal(presetsMod.resolveItemIconKey({ name: '不认识的东西', categoryId: 'unknown_cat' }), 'box');
    assert.match(presetsMod.getZoneIconPath('cool', { name: '药箱' }), /\/assets\/zones\/medkit-cool\.svg$/);
    assert.match(presetsMod.getZoneIconPath('warm', { name: '随便', iconKey: 'car' }), /\/assets\/zones\/car-warm\.svg$/);

    const homeLocs = presetsMod.DEFAULT_LOCATIONS;
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { categoryId: 'meat_egg_dairy', locationId: 'fridge_chill', status: 'active' },
        homeLocs
      ),
      true
    );
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { categoryId: 'medicine', locationId: 'medicine_box', status: 'active' },
        homeLocs
      ),
      false
    );
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { categoryId: 'meat_egg_dairy', locationId: 'fridge_freeze', status: 'active' },
        homeLocs
      ),
      false
    );

    const carLocs = presetsMod.getSpaceTemplate('car').locations;
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { categoryId: 'ready_meal', locationId: 'car_cabin', status: 'active' },
        carLocs
      ),
      false
    );
  });

  it('truncates WeChat thing* strings strictly to <= 20 characters', () => {
    const longText = '有机巴氏杀菌全脂鲜牛奶家庭装950毫升特惠装';
    const truncated = dateUtil.truncateThingText(longText, 20);
    assert.equal(truncated.length, 20);
    assert.ok(truncated.endsWith('…'));
  });

  it('validates public HTTPS webhook URLs and rejects SSRF targets', () => {
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'), true);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://api.day.app/mykey/hello'), true);
    assert.equal(validatorMod.isAllowedHttpsWebhook('http://qyapi.weixin.qq.com/webhook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://localhost/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://127.0.0.1:8443/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://169.254.169.254/latest/meta-data/'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://10.0.0.1/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://172.16.5.4/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://192.168.1.10/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://user:pass@example.com/hook'), false);
    assert.equal(validatorMod.isAllowedHttpsWebhook('https://[::1]/hook'), false);
  });

  it('aligns preset units, remind days, and freezer extension recommendations', () => {
    assert.ok(presetsMod.UNIT_OPTIONS.includes('个'));
    assert.ok(presetsMod.REMIND_DAY_OPTIONS.includes(15));
    assert.equal(presetsMod.resolveRemindOptionIndex(0), 0);
    assert.equal(presetsMod.REMIND_DAY_OPTIONS[presetsMod.resolveRemindOptionIndex(15)], 15);
    assert.equal(presetsMod.getRecommendedFreezerExtendDays({ name: '冷鲜猪里脊', categoryId: 'meat_egg_dairy' }), 90);
    assert.equal(presetsMod.getRecommendedFreezerExtendDays({ name: '豆腐', categoryId: 'veggie_fruit' }), 30);
    assert.equal(presetsMod.getRecommendedFreezerExtendDays({ name: '未知海鲜', categoryId: 'seafood' }), 60);
  });

  it('excludes non-freezable presets, resolves opened days/preset locations, formats durations, and parses ints', () => {
    const homeLocs = presetsMod.DEFAULT_LOCATIONS;
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { name: '巴氏鲜牛奶', categoryId: 'meat_egg_dairy', locationId: 'fridge_chill', status: 'active' },
        homeLocs
      ),
      false
    );
    assert.equal(
      presetsMod.canItemTransferToFreezer(
        { name: '冷鲜猪里脊', categoryId: 'meat_egg_dairy', locationId: 'fridge_chill', status: 'active' },
        homeLocs
      ),
      true
    );

    assert.equal(presetsMod.resolveOpenedDays({ name: '防晒乳', categoryId: 'skincare', openedShelfLifeDays: null }), 180);
    assert.equal(presetsMod.resolveOpenedDays({ name: '零添加生抽' }), 90);
    assert.equal(presetsMod.resolveOpenedDays({ name: '零添加生抽', openedShelfLifeDays: 5 }), 5);

    const officeLocs = presetsMod.getSpaceTemplate('office').locations;
    const milkPreset = presetsMod.FRESH_FOOD_PRESETS.find((p) => p.id === 'fresh_milk');
    const frozenPreset = presetsMod.FRESH_FOOD_PRESETS.find((p) => p.id === 'frozen_meat');
    assert.equal(presetsMod.resolvePresetLocationId(milkPreset, officeLocs), 'office_chill');
    assert.equal(presetsMod.resolvePresetLocationId(frozenPreset, officeLocs), 'fridge_freeze');

    assert.equal(dateUtil.formatRemainingShort(-3), '过期3天');
    assert.equal(dateUtil.formatRemainingShort(0), '今天');
    assert.equal(dateUtil.formatRemainingShort(5), '5天');
    assert.equal(dateUtil.formatRemainingShort(90), '3个月');
    assert.equal(dateUtil.formatRemainingShort(800), '2年+');

    assert.deepEqual(dateUtil.formatRemainingLong(-3, 2), { status: 'expired', label: '已过期 3 天' });
    assert.deepEqual(dateUtil.formatRemainingLong(0, 2), { status: 'expiring', label: '今天到期' });
    assert.deepEqual(dateUtil.formatRemainingLong(5, 7), { status: 'expiring', label: '剩 5 天' });
    assert.deepEqual(dateUtil.formatRemainingLong(90, 7), { status: 'fresh', label: '剩 3 个月' });
    assert.deepEqual(dateUtil.formatRemainingLong(800, 7), { status: 'fresh', label: '剩 2 年+' });

    assert.equal(validatorMod.parsePositiveInt('', 7), 7);
    assert.equal(validatorMod.parsePositiveInt('0', 7), 7);
    assert.equal(validatorMod.parsePositiveInt('14', 7), 14);
    assert.equal(validatorMod.parsePositiveInt('99999', 7), 3650);
  });
});

describe('FreshKeeper text parsing (OCR dates & quick entry)', () => {
  it('parses produce/expire dates and shelf life from package text', () => {
    const today = '2026-12-09';
    assert.deepEqual(parseMod.parseDatesFromText('生产日期:2026.10.01 保质期:6个月', today), {
      expireDate: '2027-03-30',
      produceDate: '2026-10-01',
      shelfLifeDays: 180,
    });
    const a = parseMod.parseDatesFromText('EXP 20270315 MFG 20260915', today);
    assert.equal(a.expireDate, '2027-03-15');
    assert.equal(a.produceDate, '2026-09-15');
    assert.equal(parseMod.parseDatesFromText('2027年1月5日', today).expireDate, '2027-01-05');
    assert.equal(parseMod.parseDatesFromText('有效期至 27.03.01', today).expireDate, '2027-03-01');
    assert.equal(parseMod.parseDatesFromText('批号 2026131', today).expireDate, null);
  });

  it('splits one-sentence quick entry into items with quantities', () => {
    assert.deepEqual(parseMod.parseQuickItems('牛奶2盒 鸡蛋一打，西兰花、3个苹果和香蕉 牛奶1盒'), [
      { name: '牛奶', quantity: 3, unit: '盒' },
      { name: '鸡蛋', quantity: 1, unit: '打' },
      { name: '西兰花', quantity: 1, unit: '' },
      { name: '苹果', quantity: 3, unit: '个' },
      { name: '香蕉', quantity: 1, unit: '' },
    ]);
    assert.deepEqual(parseMod.parseQuickItems('买了两斤五花肉还有十二个鸡蛋 可乐'), [
      { name: '五花肉', quantity: 2, unit: '斤' },
      { name: '鸡蛋', quantity: 12, unit: '个' },
      { name: '可乐', quantity: 1, unit: '' },
    ]);
  });
});

describe('FreshKeeper multi-space dual-engine localDb repository', () => {
  it('supports multiple spaces, shared-space onlyMine filtering, moving trays, and cross-space shopping restock', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    const spacesRes = localDb.listMySpaces();
    assert.equal(spacesRes.spaces.length, 2);

    // Office shared space: all items vs onlyMine (excludes colleague @小陈's yogurt)
    const officeAll = localDb.listItems({ spaceId: 'space_local_office', status: 'active', onlyMine: false });
    const officeMine = localDb.listItems({ spaceId: 'space_local_office', status: 'active', onlyMine: true });
    assert.equal(officeAll.items.length, 6);
    assert.equal(officeMine.items.length, 5);
    assert.ok(officeMine.items.every((i) => i.ownerOpenid !== 'colleague_chen'));

    // Create a new car space and verify switching + leaveSpace guard
    const carCreated = localDb.createSpace({ name: '我的爱车', templateId: 'car' });
    assert.equal(carCreated.space.spaceType, 'personal');
    assert.equal(carCreated.space.locations.length, 3);

    const moved = localDb.moveItemLocation('item_home_2', 'pantry');
    assert.equal(moved.item.locationId, 'pantry');

    // Cross-space shopping list restock routes each row back to its originating spaceId
    const shopAll = localDb.listShoppingItems('all');
    assert.equal(shopAll.items.length, 3);
    const restocked = localDb.restockShoppingItems(['shop_demo_2', 'shop_demo_3']);
    assert.equal(restocked.items.length, 2);
    assert.equal(restocked.items.find((i) => i.name === '旧庄蚝油').spaceId, 'space_local_home');
    assert.equal(restocked.items.find((i) => i.name === '挂耳黑咖啡').spaceId, 'space_local_office');

    // Leave car space cleanly
    const left = localDb.leaveSpace(carCreated.space._id);
    assert.ok(left.nextSpaceId);
    assert.throws(() => {
      localDb.leaveSpace('space_local_home');
      localDb.leaveSpace('space_local_office');
    }, /至少需要保留/);
  });

  it('handles item lifecycle: create, -1 decrement to consumed, freezer transfer, and monthly stats', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    const today = dateUtil.formatDateYMD();
    const created = localDb.createItem({
      spaceId: 'space_local_home',
      name: '冷鲜鸡胸肉',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      quantity: 2,
      unit: '袋',
      purchaseDate: today,
      shelfLifeDays: 3,
      expireDate: dateUtil.addDaysToYMD(today, 3),
      isOpened: false,
      openedDate: null,
      openedShelfLifeDays: null,
      effectiveExpireDate: dateUtil.addDaysToYMD(today, 3),
      effectiveExpireTimestamp: dateUtil.parseYMDToTimestamp(dateUtil.addDaysToYMD(today, 3)),
      remindDaysBefore: 1,
      nextRemindTimestamp: dateUtil.computeNextRemindTimestamp(dateUtil.addDaysToYMD(today, 3), 1),
      status: 'active',
      barcode: null,
      imageFileId: null,
      notes: '',
    });

    const afterFreeze = localDb.transferToFreezer({ itemId: created.item._id, extendDays: 60 });
    assert.equal(afterFreeze.item.locationId, 'fridge_freeze');

    const dec1 = localDb.updateItemStatus({ itemId: created.item._id, deltaQuantity: -1 });
    assert.equal(dec1.item.quantity, 1);
    assert.equal(dec1.item.status, 'active');

    const dec2 = localDb.updateItemStatus({
      itemId: created.item._id,
      deltaQuantity: -1,
      addToShoppingList: true,
    });
    assert.equal(dec2.item.quantity, 0);
    assert.equal(dec2.item.status, 'consumed');

    const stats = localDb.getMonthlyStats('space_local_home');
    assert.equal(stats.consumedCount, 3);
    assert.equal(stats.discardedCount, 0);
    assert.equal(stats.timelyRate, 100);
  });

  it('auto-restocks staples, tracks price values, and keeps picked icons', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();
    const today = dateUtil.formatDateYMD();
    const base = {
      spaceId: 'space_local_home',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      unit: '盒',
      purchaseDate: today,
      shelfLifeDays: 7,
      expireDate: dateUtil.addDaysToYMD(today, 7),
      isOpened: false,
      openedDate: null,
      openedShelfLifeDays: null,
      effectiveExpireDate: dateUtil.addDaysToYMD(today, 7),
      effectiveExpireTimestamp: 0,
      remindDaysBefore: 1,
      nextRemindTimestamp: 0,
      status: 'active',
      barcode: null,
      imageFileId: null,
      notes: '',
    };
    const milk = localDb.createItem({ ...base, name: '常备测试奶', quantity: 3, isStaple: true, restockAt: 1, price: '12.5' }).item;
    assert.equal(milk.price, 12.5);
    assert.equal(milk.restockAt, 1);

    const r1 = localDb.updateItemStatus({ itemId: milk._id, deltaQuantity: -1 });
    assert.equal(r1.autoRestocked, false);
    const r2 = localDb.updateItemStatus({ itemId: milk._id, deltaQuantity: -1 });
    assert.equal(r2.autoRestocked, true);
    assert.equal(r2.shoppingItem.autoAdded, true);
    // 已经在待购里了，用完时不重复加
    const r3 = localDb.updateItemStatus({ itemId: milk._id, status: 'consumed' });
    assert.equal(r3.autoRestocked, false);
    const rows = localDb.listShoppingItems('space_local_home').items.filter((r) => r.name === '常备测试奶');
    assert.equal(rows.length, 1);

    const cheese = localDb.createItem({ ...base, name: '奶酪', quantity: 1, price: 30 }).item;
    localDb.updateItemStatus({ itemId: cheese._id, status: 'discarded' });
    const stats = localDb.getMonthlyStats('space_local_home');
    assert.equal(stats.consumedValue >= 12.5, true);
    assert.equal(stats.discardedValue >= 30, true);
    assert.match(stats.firstDataYearMonth, /^\d{4}-\d{2}$/);

    const picked = localDb.createItem({ ...base, name: '牛奶', quantity: 1, iconKey: 'cheese', iconPicked: true }).item;
    assert.equal(picked.iconKey, 'cheese');
    const renamed = localDb.updateItem(picked._id, { name: '酸奶' }).item;
    assert.equal(renamed.iconKey, 'cheese');
    const unpicked = localDb.updateItem(picked._id, { iconPicked: false }).item;
    assert.equal(unpicked.iconKey, 'yogurt');
  });

  it('resets PAO when transferring an opened item to freezer and preserves spaceId on updateItem', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    // item_home_2 is opened (openedShelfLifeDays=3)
    const frozen = localDb.transferToFreezer({ itemId: 'item_home_2', extendDays: 60 });
    assert.equal(frozen.item.locationId, 'fridge_freeze');
    assert.equal(frozen.item.isOpened, false);
    assert.equal(frozen.item.openedDate, null);
    assert.equal(frozen.item.openedShelfLifeDays, null);
    assert.equal(frozen.item.effectiveExpireDate, frozen.item.expireDate);
    assert.equal(
      dateUtil.getRemainingDays(frozen.item.effectiveExpireDate, dateUtil.formatDateYMD()),
      60
    );

    // updateItem keeps original spaceId even if caller omits/passes something else
    const officeEdited = localDb.updateItem('item_office_1', {
      spaceId: 'space_local_home',
      notes: '跨空间编辑校验',
    });
    assert.equal(officeEdited.item.spaceId, 'space_local_office');
    assert.equal(officeEdited.item.notes, '跨空间编辑校验');
  });

  it('migrates items & shopping defaults when deleting a tray and supports archive restore', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    const home = localDb.getCurrentSpace('space_local_home').space;
    const remaining = home.locations.filter((l) => l.id !== 'pantry');
    const updatedLoc = localDb.updateLocations('space_local_home', remaining, 'fridge_chill');
    assert.equal(updatedLoc.migratedCount, 1);
    assert.equal(localDb.getItemDetail('item_home_6').item.locationId, 'fridge_chill');

    // Archive and restore guard
    localDb.updateItemStatus({ itemId: 'item_home_6', status: 'consumed' });
    assert.throws(() => {
      localDb.updateItemStatus({ itemId: 'item_home_6', deltaQuantity: -1 });
    }, /已归档/);

    const restored = localDb.updateItemStatus({ itemId: 'item_home_6', status: 'active' });
    assert.equal(restored.item.status, 'active');
    assert.equal(restored.item.resolvedAt, null);
    assert.ok(restored.item.quantity >= 1);
  });

  it('computes 6-month trend, wasteByCategory, shopping edit/clearChecked, and local export bundle', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    localDb.updateItemStatus({ itemId: 'item_home_1', status: 'discarded' });
    const stats = localDb.getMonthlyStats('space_local_home');
    assert.equal(stats.trend.length, 6);
    assert.equal(stats.trend[5].yearMonth, stats.yearMonth);
    assert.ok(stats.wasteByCategory.some((c) => c.categoryId === 'veggie_fruit' && c.discardedCount === 1));

    const editedShop = localDb.updateShoppingItem('shop_demo_1', {
      name: '有机鲜鸡蛋',
      quantity: 20,
      shelfLifeDays: 21,
    });
    assert.equal(editedShop.item.name, '有机鲜鸡蛋');
    assert.equal(editedShop.item.quantity, 20);

    const cleared = localDb.clearCheckedShoppingItems('space_local_home');
    assert.equal(cleared.removedCount, 1);

    const bundle = localDb.exportLocalBundle();
    assert.equal(bundle.version, 1);
    assert.equal(bundle.spaces.length, 2);
    assert.ok(bundle.items.length > 0);
  });

  it('updates profile avatarUrl, tests webhook logs, and manages space member roles', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    const prof = localDb.updateProfile({ nickName: '阿杰', avatarUrl: 'wxfile://avatar.jpg' });
    assert.equal(prof.user.nickName, '阿杰');
    assert.equal(prof.user.avatarUrl, 'wxfile://avatar.jpg');

    assert.throws(() => {
      localDb.updateRemindConfig({ enabled: true, remindHour: 8, webhookUrl: 'https://127.0.0.1/hook' });
    }, /公网/);

    const hookRes = localDb.testWebhook('https://api.day.app/test123/hi');
    assert.equal(hookRes.sent, true);
    const logsRes = localDb.listNotificationLogs(10);
    assert.ok(logsRes.logs.some((l) => l.channel === 'webhook'));

    const transferred = localDb.transferOwner('space_local_office', 'colleague_chen');
    assert.equal(transferred.space.ownerOpenid, 'colleague_chen');
    assert.throws(() => {
      localDb.renameSpace('space_local_office', '未授权改名');
    }, /创建者/);
  });

  it('merges duplicate shopping names, blocks reviving archived items on updateItem, and updates shelfLifeDays on freeze', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();

    const firstShop = localDb.addShoppingItem({
      spaceId: 'space_local_home',
      name: '鲜牛奶',
      categoryId: 'meat_egg_dairy',
      defaultLocationId: 'fridge_chill',
      quantity: 1,
      unit: '盒',
      shelfLifeDays: 7,
      sourceItemId: null,
    });
    assert.equal(firstShop.merged, false);

    const secondShop = localDb.addShoppingItem({
      spaceId: 'space_local_home',
      name: '鲜牛奶',
      categoryId: 'meat_egg_dairy',
      defaultLocationId: 'fridge_chill',
      quantity: 1,
      unit: '盒',
      shelfLifeDays: 7,
      sourceItemId: null,
    });
    assert.equal(secondShop.merged, true);
    assert.equal(secondShop.item.quantity, 2);
    const milkRows = localDb
      .listShoppingItems('space_local_home')
      .items.filter((r) => !r.checked && r.name === '鲜牛奶');
    assert.equal(milkRows.length, 1);

    const updatedArchived = localDb.updateItem('item_home_hist_1', {
      status: 'active',
      name: '有机鲜鸡蛋',
    });
    assert.equal(updatedArchived.item.status, 'consumed');
    assert.equal(updatedArchived.item.name, '有机鲜鸡蛋');

    const frozen = localDb.transferToFreezer({ itemId: 'item_home_3', extendDays: 90 });
    assert.equal(
      frozen.item.shelfLifeDays,
      Math.max(1, dateUtil.daysBetweenYMD(frozen.item.purchaseDate, frozen.item.expireDate))
    );
  });
});

describe('Cloud functions multi-space, authorization, pagination, and cross-space reminderCron', () => {
  it('spaceManager creates, lists, and switches spaces cleanly', async () => {
    const mockDb = createMockCloudDb({
      users: [{ _id: 'u_1', openid: 'owner_1', currentSpaceId: 'sp_home', remindConfig: { enabled: true, remindHour: 8 } }],
      spaces: [{ _id: 'sp_home', name: '我的小家', ownerOpenid: 'owner_1', memberOpenids: ['owner_1'], spaceType: 'family', locations: [] }],
      items: [],
    });

    const { fnModule: spaceFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/spaceManager/index.js',
      mockDb,
      'owner_1'
    );

    const created = await spaceFn.main({
      action: 'createSpace',
      payload: { name: '9F茶水间', templateId: 'office' },
    });
    assert.equal(created.code, 0);
    assert.equal(created.data.space.spaceType, 'shared');
    assert.equal(created.data.space.locations.length, 4);

    const listed = await spaceFn.main({ action: 'listMySpaces', payload: {} });
    assert.equal(listed.code, 0);
    assert.equal(listed.data.spaces.length, 2);

    const switched = await spaceFn.main({ action: 'switchSpace', payload: { spaceId: 'sp_home' } });
    assert.equal(switched.code, 0);
    assert.equal(mockDb._store.users[0].currentSpaceId, 'sp_home');
  });

  it('spaceManager enforces owner permissions, migrates locations, manages members, and cascades leave cleanup', async () => {
    const mockDb = createMockCloudDb({
      users: [
        { _id: 'u_1', openid: 'owner_1', nickName: '户主', avatarUrl: 'cloud://a.jpg', currentSpaceId: 'sp_1' },
        { _id: 'u_2', openid: 'member_2', nickName: '家人', avatarUrl: '', currentSpaceId: 'sp_1' },
      ],
      spaces: [
        {
          _id: 'sp_1',
          name: '家里',
          ownerOpenid: 'owner_1',
          memberOpenids: ['owner_1', 'member_2'],
          spaceType: 'family',
          locations: [
            { id: 'loc_a', name: '冷藏', sortOrder: 1 },
            { id: 'loc_b', name: '药箱', sortOrder: 2 },
          ],
        },
        {
          _id: 'sp_solo',
          name: '个人车内',
          ownerOpenid: 'owner_1',
          memberOpenids: ['owner_1'],
          spaceType: 'personal',
          locations: [{ id: 'car_1', name: '扶手箱', sortOrder: 1 }],
        },
      ],
      items: [
        { _id: 'it_mig', spaceId: 'sp_1', locationId: 'loc_b', status: 'active' },
        { _id: 'it_solo', spaceId: 'sp_solo', locationId: 'car_1', status: 'active' },
      ],
      shopping_list: [
        { _id: 'sh_mig', spaceId: 'sp_1', defaultLocationId: 'loc_b', checked: false },
        { _id: 'sh_solo', spaceId: 'sp_solo', defaultLocationId: 'car_1', checked: false },
      ],
    });

    const { fnModule: memberFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/spaceManager/index.js',
      mockDb,
      'member_2'
    );
    const forbidden = await memberFn.main({
      action: 'renameSpace',
      payload: { spaceId: 'sp_1', name: '非法改名' },
    });
    assert.equal(forbidden.code, -1);
    assert.match(forbidden.message, /创建者/);

    const { fnModule: ownerFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/spaceManager/index.js',
      mockDb,
      'owner_1'
    );
    const updatedLoc = await ownerFn.main({
      action: 'updateLocations',
      payload: { spaceId: 'sp_1', locations: [{ id: 'loc_a', name: '冷藏', sortOrder: 1 }] },
    });
    assert.equal(updatedLoc.code, 0);
    assert.equal(updatedLoc.data.migratedCount, 1);
    assert.equal(mockDb._store.items.find((i) => i._id === 'it_mig').locationId, 'loc_a');
    assert.equal(mockDb._store.shopping_list.find((s) => s._id === 'sh_mig').defaultLocationId, 'loc_a');

    const removed = await ownerFn.main({
      action: 'removeMember',
      payload: { spaceId: 'sp_1', targetOpenid: 'member_2' },
    });
    assert.equal(removed.code, 0);
    assert.deepEqual(removed.data.space.memberOpenids, ['owner_1']);
    assert.equal(mockDb._store.users[1].currentSpaceId, '');

    const leftSolo = await ownerFn.main({
      action: 'leaveSpace',
      payload: { spaceId: 'sp_solo' },
    });
    assert.equal(leftSolo.code, 0);
    assert.equal(mockDb._store.items.some((i) => i.spaceId === 'sp_solo'), false);
    assert.equal(mockDb._store.shopping_list.some((s) => s.spaceId === 'sp_solo'), false);
  });

  it('itemManager rejects unauthorized user outside space.memberOpenids and paginates >100 items', async () => {
    const bigItems = Array.from({ length: 125 }, (_, i) => ({
      _id: `it_${i}`,
      spaceId: 'sp_1',
      name: `食材${i}`,
      locationId: 'fridge_chill',
      status: 'active',
      effectiveExpireDate: '2026-12-06',
      effectiveExpireTimestamp: Date.now() + 86400000,
      remindDaysBefore: 2,
    }));

    const mockDb = createMockCloudDb({
      spaces: [{ _id: 'sp_1', ownerOpenid: 'owner_1', memberOpenids: ['owner_1'], locations: [] }],
      items: bigItems,
    });

    const { fnModule: deniedFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'intruder_99'
    );
    const deniedRes = await deniedFn.main({ action: 'listItems', payload: { spaceId: 'sp_1' } });
    assert.equal(deniedRes.code, -1);
    assert.match(deniedRes.message, /无权/);

    const { fnModule: ownerFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_1'
    );
    const okRes = await ownerFn.main({ action: 'listItems', payload: { spaceId: 'sp_1' } });
    assert.equal(okRes.code, 0);
    assert.equal(okRes.data.items.length, 125);
  });

  it('itemManager resets PAO on freezer transfer, auto-fills ownerName, restores items, and deletes cloud files', async () => {
    const mockDb = createMockCloudDb({
      users: [{ _id: 'u_1', openid: 'owner_1', nickName: '小王' }],
      spaces: [
        {
          _id: 'sp_1',
          ownerOpenid: 'owner_1',
          memberOpenids: ['owner_1'],
          spaceType: 'shared',
          locations: [
            { id: 'fridge_chill', name: '冷藏' },
            { id: 'fridge_freeze', name: '冷冻' },
          ],
        },
      ],
      items: [],
      shopping_list: [],
    });

    const { fnModule: itemFn, deletedFiles } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_1'
    );

    const created = await itemFn.main({
      action: 'createItem',
      payload: {
        spaceId: 'sp_1',
        name: '冷鲜牛排',
        categoryId: 'meat_egg_dairy',
        locationId: 'fridge_chill',
        shelfLifeDays: 5,
        isOpened: true,
        openedDate: '2026-12-08',
        openedShelfLifeDays: 2,
        ownership: 'personal',
        imageFileId: 'cloud://env-1.bucket/items/sp_1/steak.jpg',
      },
    });
    assert.equal(created.code, 0);
    assert.equal(created.data.item.ownerName, '小王');

    const frozen = await itemFn.main({
      action: 'transferToFreezer',
      payload: { itemId: created.data.item._id, extendDays: 90 },
    });
    assert.equal(frozen.code, 0);
    assert.equal(frozen.data.item.isOpened, false);
    assert.equal(frozen.data.item.openedDate, null);
    assert.equal(frozen.data.item.effectiveExpireDate, frozen.data.item.expireDate);

    await itemFn.main({
      action: 'updateItemStatus',
      payload: { itemId: created.data.item._id, status: 'consumed' },
    });
    const archivedInc = await itemFn.main({
      action: 'updateItemStatus',
      payload: { itemId: created.data.item._id, deltaQuantity: -1 },
    });
    assert.equal(archivedInc.code, -1);

    const restored = await itemFn.main({
      action: 'updateItemStatus',
      payload: { itemId: created.data.item._id, status: 'active' },
    });
    assert.equal(restored.code, 0);
    assert.equal(restored.data.item.status, 'active');

    const delRes = await itemFn.main({
      action: 'deleteItem',
      payload: { itemId: created.data.item._id },
    });
    assert.equal(delRes.code, 0);
    assert.deepEqual(deletedFiles, ['cloud://env-1.bucket/items/sp_1/steak.jpg']);
  });

  it('itemManager computes 6-month trend/wasteByCategory, clears checked shopping, and deduplicates importLocalBundle', async () => {
    const now = Date.now();
    const mockDb = createMockCloudDb({
      users: [{ _id: 'u_1', openid: 'owner_1', nickName: '小王' }],
      spaces: [
        {
          _id: 'sp_1',
          name: '我的小家',
          ownerOpenid: 'owner_1',
          memberOpenids: ['owner_1'],
          spaceType: 'family',
          locations: [{ id: 'fridge_chill', name: '冷藏' }],
        },
      ],
      items: [
        {
          _id: 'it_1',
          spaceId: 'sp_1',
          name: '牛奶',
          categoryId: 'meat_egg_dairy',
          locationId: 'fridge_chill',
          effectiveExpireDate: '2026-12-10',
          status: 'discarded',
          resolvedAt: now,
        },
      ],
      shopping_list: [
        { _id: 'sh_1', spaceId: 'sp_1', name: '鸡蛋', checked: true, createdAt: now },
        { _id: 'sh_2', spaceId: 'sp_1', name: '生抽', checked: false, createdAt: now },
      ],
    });

    const { fnModule: itemFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_1'
    );

    const stats = await itemFn.main({ action: 'getMonthlyStats', payload: { spaceId: 'sp_1' } });
    assert.equal(stats.code, 0);
    assert.equal(stats.data.trend.length, 6);
    assert.equal(stats.data.wasteByCategory[0].categoryId, 'meat_egg_dairy');

    const cleared = await itemFn.main({
      action: 'clearCheckedShoppingItems',
      payload: { spaceId: 'sp_1' },
    });
    assert.equal(cleared.code, 0);
    assert.equal(cleared.data.removedCount, 1);

    const bundle = {
      spaces: [
        { _id: 'local_home', name: '我的小家', spaceType: 'family', locations: [] },
        { _id: 'local_car', name: '车载空间', spaceType: 'personal', locations: [{ id: 'car_1', name: '车内' }] },
      ],
      items: [
        {
          spaceId: 'local_home',
          name: '牛奶',
          categoryId: 'meat_egg_dairy',
          locationId: 'fridge_chill',
          effectiveExpireDate: '2026-12-10',
          status: 'discarded',
        },
        {
          spaceId: 'local_car',
          name: '矿泉水',
          categoryId: 'auto_supply',
          locationId: 'car_1',
          effectiveExpireDate: '2027-06-01',
          status: 'active',
        },
      ],
      shoppingList: [
        { spaceId: 'local_home', name: '生抽', checked: false },
        { spaceId: 'local_car', name: '玻璃水', checked: false },
      ],
    };

    const imported = await itemFn.main({ action: 'importLocalBundle', payload: bundle });
    assert.equal(imported.code, 0);
    assert.equal(imported.data.importedSpaces, 1);
    assert.equal(imported.data.importedItems, 1);
    assert.equal(imported.data.importedShopping, 1);
  });

  it('userCenter manages profile, blocks SSRF webhooks, accumulates quota, and lists notification logs', async () => {
    const mockDb = createMockCloudDb({
      users: [],
      spaces: [],
      notification_logs: [
        { _id: 'log_1', openid: 'open_u', spaceId: 'sp_1', channel: 'wechat', summaryText: '2件临期', status: 'success', sentAt: 2000 },
        { _id: 'log_2', openid: 'other_u', spaceId: 'sp_2', channel: 'wechat', summaryText: '他人日志', status: 'success', sentAt: 3000 },
      ],
    });

    const { fnModule: userFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/userCenter/index.js',
      mockDb,
      'open_u'
    );

    const init = await userFn.main({ action: 'initProfile', payload: { nickName: '测试员' } });
    assert.equal(init.code, 0);
    assert.equal(init.data.user.nickName, '测试员');

    const badHook = await userFn.main({
      action: 'updateRemindConfig',
      payload: { enabled: true, remindHour: 8, webhookUrl: 'https://169.254.169.254/latest' },
    });
    assert.equal(badHook.code, -1);

    const quota = await userFn.main({ action: 'addSubscribeQuota', payload: { delta: 3 } });
    assert.equal(quota.code, 0);
    assert.equal(quota.data.subscribeQuota, 3);

    // 提醒次数最多攒 30 次
    for (let i = 0; i < 2; i += 1) {
      await userFn.main({ action: 'addSubscribeQuota', payload: { delta: 20 } });
    }
    const capped = await userFn.main({ action: 'addSubscribeQuota', payload: { delta: 1 } });
    assert.equal(capped.code, 0);
    assert.equal(capped.data.subscribeQuota, 30);

    const logs = await userFn.main({ action: 'listNotificationLogs', payload: { limit: 10 } });
    assert.equal(logs.code, 0);
    assert.equal(logs.data.logs.length, 1);
    assert.equal(logs.data.logs[0].openid, 'open_u');
  });

  it('barcodeLookup queries cache, saves contributions, and normalizes external product schemas', async () => {
    const mockDb = createMockCloudDb({ barcode_cache: [] });
    const { fnModule: barcodeFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/barcodeLookup/index.js',
      mockDb,
      'open_b'
    );

    const miss = await barcodeFn.main({ action: 'lookupBarcode', payload: { barcode: '6900000000001' } });
    assert.equal(miss.code, 0);
    assert.equal(miss.data.hit, false);

    const saved = await barcodeFn.main({
      action: 'saveBarcodeCache',
      payload: {
        barcode: '6900000000001',
        name: '冷萃黑咖啡',
        categoryId: 'snack_drink',
        defaultLocationId: 'fridge_chill',
        defaultShelfLifeDays: 14,
      },
    });
    assert.equal(saved.code, 0);

    const hit = await barcodeFn.main({ action: 'lookupBarcode', payload: { barcode: '6900000000001' } });
    assert.equal(hit.code, 0);
    assert.equal(hit.data.hit, true);
    assert.equal(hit.data.product.name, '冷萃黑咖啡');

    const normalized = barcodeFn._helpers.normalizeExternalProduct('3017620422003', {
      product: {
        product_name: 'Nutella 榛子酱',
        quantity: '350g',
        categories_tags: ['en:condiments'],
      },
    });
    assert.equal(normalized.name, 'Nutella 榛子酱');
    assert.equal(normalized.categoryId, 'condiment');
    assert.equal(normalized.spec, '350g');
  });

  it('reminderCron merges urgent items across unmuted spaces, skips colleague items in shared space, and zeroes quota on 43101', async () => {
    const prevTmpl = process.env.SUBSCRIBE_TEMPLATE_ID;
    process.env.SUBSCRIBE_TEMPLATE_ID = 'tmpl_test_123';

    try {
      const nowBeijing = new Date(Date.now() + 8 * 60 * 60 * 1000);
      const currentHour = nowBeijing.getUTCHours();
      const mockDb = createMockCloudDb({
        users: [
          {
            _id: 'u_1',
            openid: 'open_1',
            currentSpaceId: 'sp_home',
            subscribeQuota: 3,
            remindConfig: { enabled: true, remindHour: currentHour, mutedSpaceIds: ['sp_muted'] },
            lastNotifiedDate: '',
          },
        ],
        spaces: [
          {
            _id: 'sp_home',
            name: '我的小家',
            spaceType: 'family',
            memberOpenids: ['open_1'],
            locations: [{ id: 'custom_1', name: '二楼阳台超长名字储物保鲜冷柜区' }],
          },
          {
            _id: 'sp_office',
            name: '公司茶水间',
            spaceType: 'shared',
            memberOpenids: ['open_1', 'colleague_2'],
            locations: [{ id: 'office_chill', name: '公共冷藏层' }],
          },
          {
            _id: 'sp_muted',
            name: '已静音空间',
            spaceType: 'personal',
            memberOpenids: ['open_1'],
            locations: [{ id: 'car_cabin', name: '车内储物' }],
          },
        ],
        items: [
          {
            _id: 'it_home',
            spaceId: 'sp_home',
            name: '超长名称有机北海道特浓巴氏杀菌鲜牛奶',
            locationId: 'custom_1',
            status: 'active',
            effectiveExpireDate: '2026-12-06',
            effectiveExpireTimestamp: Date.now() - 1000,
            nextRemindTimestamp: Date.now() - 10000,
          },
          {
            _id: 'it_office_mine',
            spaceId: 'sp_office',
            name: '我的三明治',
            locationId: 'office_chill',
            ownership: 'personal',
            ownerOpenid: 'open_1',
            status: 'active',
            effectiveExpireDate: '2026-12-06',
            effectiveExpireTimestamp: Date.now() + 1000,
            nextRemindTimestamp: Date.now() - 5000,
          },
          {
            _id: 'it_office_colleague',
            spaceId: 'sp_office',
            name: '同事酸奶',
            locationId: 'office_chill',
            ownership: 'personal',
            ownerOpenid: 'colleague_2',
            status: 'active',
            effectiveExpireDate: '2026-12-05',
            effectiveExpireTimestamp: Date.now() - 5000,
            nextRemindTimestamp: Date.now() - 15000,
          },
          {
            _id: 'it_muted',
            spaceId: 'sp_muted',
            name: '静音空间水',
            locationId: 'car_cabin',
            status: 'active',
            effectiveExpireDate: '2026-12-05',
            effectiveExpireTimestamp: Date.now() - 9000,
            nextRemindTimestamp: Date.now() - 20000,
          },
        ],
        notification_logs: [],
      });

      const { fnModule: cronFn, sentMessages } = loadCloudFunctionWithMockSdk(
        'cloudfunctions/reminderCron/index.js',
        mockDb,
        'cron'
      );

      const res1 = await cronFn.main();
      assert.equal(res1.sentCount, 1);
      assert.equal(sentMessages.length, 1);
      assert.ok(sentMessages[0].data.thing5.value.length <= 20);
      assert.match(sentMessages[0].data.time16.value, /^\d{4}年\d{1,2}月\d{1,2}日$/);
      assert.ok(sentMessages[0].data.thing3.value.length <= 20);
      assert.ok(sentMessages[0].data.thing10.value.length <= 20);
      assert.match(sentMessages[0].data.thing10.value, /2个空间/);
      assert.equal(sentMessages[0].miniprogramState, 'formal');
      // Should include it_home + it_office_mine ONLY (excluding colleague_2 & muted space)
      assert.deepEqual(mockDb._store.notification_logs[0].itemIds.sort(), ['it_home', 'it_office_mine']);
      assert.equal(mockDb._store.users[0].subscribeQuota, 2);

      mockDb._store.users[0].lastNotifiedDate = '';
      mockDb._nextSendError = { errCode: 43101, message: 'user refuse to accept the msg' };
      const res2 = await cronFn.main();
      assert.equal(res2.sentCount, 0);
      assert.equal(mockDb._store.users[0].subscribeQuota, 0);
      assert.equal(cronFn._helpers.isAllowedHttpsWebhook('https://169.254.169.254/meta'), false);
      assert.equal(cronFn._helpers.formatSubscribeDate('2026-01-05'), '2026年1月5日');
      assert.equal(cronFn._helpers.formatSubscribeDate('2026-12-13'), '2026年12月13日');

      // Verify >100 urgent items pagination
      const manyDb = createMockCloudDb({
        users: [
          {
            _id: 'u_many',
            openid: 'open_many',
            currentSpaceId: 'sp_many',
            subscribeQuota: 2,
            remindConfig: { enabled: true, remindHour: currentHour, mutedSpaceIds: [] },
            lastNotifiedDate: '',
          },
        ],
        spaces: [{ _id: 'sp_many', name: '大冰箱', spaceType: 'family', memberOpenids: ['open_many'], locations: [] }],
        items: Array.from({ length: 115 }, (_, idx) => ({
          _id: `many_${idx}`,
          spaceId: 'sp_many',
          name: `食材${idx}`,
          locationId: 'fridge_chill',
          status: 'active',
          effectiveExpireDate: '2026-12-06',
          effectiveExpireTimestamp: Date.now() + idx * 1000,
          nextRemindTimestamp: Date.now() - 1000,
        })),
        notification_logs: [],
      });
      const { fnModule: cronMany } = loadCloudFunctionWithMockSdk(
        'cloudfunctions/reminderCron/index.js',
        manyDb,
        'cron'
      );
      const resMany = await cronMany.main();
      assert.equal(resMany.sentCount, 1);
      assert.equal(manyDb._store.notification_logs[0].itemIds.length, 115);
    } finally {
      if (prevTmpl === undefined) delete process.env.SUBSCRIBE_TEMPLATE_ID;
      else process.env.SUBSCRIBE_TEMPLATE_ID = prevTmpl;
    }
  });

  it('itemManager merges duplicate unchecked shopping items and updates shelfLifeDays on transferToFreezer', async () => {
    const mockDb = createMockCloudDb({
      users: [{ _id: 'u_m', openid: 'owner_m', nickName: '小李' }],
      spaces: [
        {
          _id: 'sp_m',
          ownerOpenid: 'owner_m',
          memberOpenids: ['owner_m'],
          spaceType: 'family',
          locations: [
            { id: 'fridge_chill', name: '冷藏' },
            { id: 'fridge_freeze', name: '冷冻' },
          ],
        },
      ],
      items: [],
      shopping_list: [],
    });
    const { fnModule: itemFn } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_m'
    );

    const s1 = await itemFn.main({
      action: 'addShoppingItem',
      payload: { spaceId: 'sp_m', name: '鲜牛奶', categoryId: 'meat_egg_dairy', quantity: 1, unit: '盒' },
    });
    assert.equal(s1.code, 0);
    assert.equal(s1.data.merged, false);

    const s2 = await itemFn.main({
      action: 'addShoppingItem',
      payload: { spaceId: 'sp_m', name: '鲜牛奶', categoryId: 'meat_egg_dairy', quantity: 2, unit: '盒' },
    });
    assert.equal(s2.code, 0);
    assert.equal(s2.data.merged, true);
    assert.equal(s2.data.item.quantity, 3);
    assert.equal(mockDb._store.shopping_list.length, 1);

    const created = await itemFn.main({
      action: 'createItem',
      payload: {
        spaceId: 'sp_m',
        name: '冷鲜牛排',
        categoryId: 'meat_egg_dairy',
        locationId: 'fridge_chill',
        purchaseDate: '2026-12-01',
        shelfLifeDays: 3,
      },
    });
    const frozen = await itemFn.main({
      action: 'transferToFreezer',
      payload: { itemId: created.data.item._id, extendDays: 90 },
    });
    assert.equal(frozen.code, 0);
    assert.equal(
      frozen.data.item.shelfLifeDays,
      Math.max(1, dateUtil.daysBetweenYMD(frozen.data.item.purchaseDate, frozen.data.item.expireDate))
    );
  });
});

describe('Cloud functions content security and file path guards', () => {
  const UNSAFE = '内容可能含敏感信息，请修改后再试';
  const baseSeed = () => ({
    users: [{ _id: 'u_1', openid: 'owner_1', nickName: '小王', currentSpaceId: 'sp_1' }],
    spaces: [
      {
        _id: 'sp_1',
        name: '我的小家',
        ownerOpenid: 'owner_1',
        memberOpenids: ['owner_1'],
        spaceType: 'family',
        locations: [{ id: 'fridge_chill', name: '冷藏', group: '冷鲜', subtitle: '' }],
      },
    ],
    items: [],
    shopping_list: [],
    barcode_cache: [],
  });

  it('keeps the client unsafe-text message in sync with every cloud function', () => {
    const cloudSvc = require(path.join(tmpOutDir, 'services', 'cloud.js'));
    assert.equal(cloudSvc.UNSAFE_TEXT_MESSAGE, UNSAFE);
    assert.equal(cloudSvc.isUnsafeTextError(new Error(UNSAFE)), true);
    assert.equal(cloudSvc.isUnsafeTextError(new Error('网络异常')), false);
    for (const fn of ['itemManager', 'spaceManager', 'userCenter', 'barcodeLookup']) {
      const src = fs.readFileSync(path.join(ROOT, 'cloudfunctions', fn, 'index.js'), 'utf8');
      assert.ok(src.includes(`'${UNSAFE}'`), `${fn} should use the shared unsafe-text message`);
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'cloudfunctions', fn, 'config.json'), 'utf8'));
      assert.ok(cfg.permissions.openapi.includes('security.msgSecCheck'), `${fn} must declare msgSecCheck`);
    }
    const configMod = require(path.join(tmpOutDir, 'constants', 'config.js'));
    assert.equal(configMod.ENABLE_OCR, false);
  });

  it('itemManager blocks risky item and shopping text, only re-checks changed text, and fails open on API errors', async () => {
    const mockDb = createMockCloudDb(baseSeed());
    mockDb._riskyWords = ['违禁词'];
    const { fnModule: itemFn, secChecks } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_1'
    );

    const risky = await itemFn.main({
      action: 'createItem',
      payload: { spaceId: 'sp_1', name: '违禁词牛奶', shelfLifeDays: 3 },
    });
    assert.equal(risky.code, -1);
    assert.equal(risky.message, UNSAFE);
    assert.equal(mockDb._store.items.length, 0);

    const okItem = await itemFn.main({
      action: 'createItem',
      payload: { spaceId: 'sp_1', name: '鲜牛奶', shelfLifeDays: 3, notes: '早餐喝' },
    });
    assert.equal(okItem.code, 0);
    const last = secChecks[secChecks.length - 1];
    assert.equal(last.openid, 'owner_1');
    assert.equal(last.version, 2);
    assert.match(last.content, /鲜牛奶/);

    const checksBefore = secChecks.length;
    const qtyOnly = await itemFn.main({
      action: 'updateItem',
      payload: { itemId: okItem.data.item._id, patch: { quantity: 2 } },
    });
    assert.equal(qtyOnly.code, 0);
    assert.equal(secChecks.length, checksBefore, 'unchanged text should not be re-checked');

    const riskyRename = await itemFn.main({
      action: 'updateItem',
      payload: { itemId: okItem.data.item._id, patch: { name: '违禁词' } },
    });
    assert.equal(riskyRename.message, UNSAFE);
    assert.equal(mockDb._store.items[0].name, '鲜牛奶');

    const riskyBatch = await itemFn.main({
      action: 'batchCreateItems',
      payload: { spaceId: 'sp_1', items: [{ name: '青菜' }, { name: '违禁词' }] },
    });
    assert.equal(riskyBatch.message, UNSAFE);
    assert.equal(mockDb._store.items.length, 1, 'a risky batch should insert nothing');

    const riskyShop = await itemFn.main({ action: 'addShoppingItem', payload: { spaceId: 'sp_1', name: '违禁词' } });
    assert.equal(riskyShop.message, UNSAFE);

    mockDb._nextSecCheckError = Object.assign(new Error('no permission'), { errCode: -604101 });
    const failOpen = await itemFn.main({ action: 'addShoppingItem', payload: { spaceId: 'sp_1', name: '鸡蛋' } });
    assert.equal(failOpen.code, 0, 'API errors should not block normal input');

    mockDb._nextSecCheckError = Object.assign(new Error('risky'), { errCode: 87014 });
    const legacyRisky = await itemFn.main({ action: 'addShoppingItem', payload: { spaceId: 'sp_1', name: '香蕉' } });
    assert.equal(legacyRisky.message, UNSAFE);
  });

  it('itemManager only keeps photos from the same space folder and never deletes other paths', async () => {
    const mockDb = createMockCloudDb(baseSeed());
    const { fnModule: itemFn, deletedFiles } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/itemManager/index.js',
      mockDb,
      'owner_1'
    );
    const { sanitizeImageFileId } = itemFn._helpers;
    assert.equal(sanitizeImageFileId('cloud://env.b/items/sp_1/a.jpg', 'sp_1'), 'cloud://env.b/items/sp_1/a.jpg');
    assert.equal(sanitizeImageFileId('cloud://env.b/items/sp_2/a.jpg', 'sp_1'), null);
    assert.equal(sanitizeImageFileId('cloud://env.b/avatars/u.jpg', 'sp_1'), null);
    assert.equal(sanitizeImageFileId('https://evil.example/a.jpg', 'sp_1'), null);

    const foreign = await itemFn.main({
      action: 'createItem',
      payload: { spaceId: 'sp_1', name: '酸奶', imageFileId: 'cloud://env.b/items/sp_other/victim.jpg' },
    });
    assert.equal(foreign.code, 0);
    assert.equal(foreign.data.item.imageFileId, null);

    // 旧数据里即使存了别处的 fileID，删除物品时也不会动它
    mockDb._store.items[0].imageFileId = 'cloud://env.b/avatars/victim.jpg';
    const del = await itemFn.main({ action: 'deleteItem', payload: { itemId: foreign.data.item._id } });
    assert.equal(del.code, 0);
    assert.deepEqual(deletedFiles, []);
  });

  it('spaceManager cleans custom locations on createSpace and checks space and tray names', async () => {
    const mockDb = createMockCloudDb(baseSeed());
    mockDb._riskyWords = ['违禁词'];
    const { fnModule: spaceFn, secChecks } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/spaceManager/index.js',
      mockDb,
      'owner_1'
    );

    const riskyName = await spaceFn.main({ action: 'createSpace', payload: { name: '违禁词之家' } });
    assert.equal(riskyName.message, UNSAFE);

    const created = await spaceFn.main({
      action: 'createSpace',
      payload: {
        name: '出租屋',
        locations: [
          { id: 'a', name: '这是一个超过十六个字的收纳格名称会被截断', trayTheme: 'hacker', extra: '<script>' },
          { id: 'b', name: '   ' },
        ],
      },
    });
    assert.equal(created.code, 0);
    assert.equal(created.data.space.locations.length, 1);
    const loc = created.data.space.locations[0];
    assert.equal(loc.name.length, 16);
    assert.equal(loc.trayTheme, 'neutral');
    assert.equal(loc.extra, undefined);

    const riskyRename = await spaceFn.main({ action: 'renameSpace', payload: { spaceId: 'sp_1', name: '违禁词' } });
    assert.equal(riskyRename.message, UNSAFE);

    const checksBefore = secChecks.length;
    const sameTrays = await spaceFn.main({
      action: 'updateLocations',
      payload: { spaceId: 'sp_1', locations: [{ id: 'fridge_chill', name: '冷藏', group: '冷鲜' }] },
    });
    assert.equal(sameTrays.code, 0);
    assert.equal(secChecks.length, checksBefore, 'unchanged tray names should not be re-checked');

    const riskyTray = await spaceFn.main({
      action: 'updateLocations',
      payload: { spaceId: 'sp_1', locations: [{ id: 'fridge_chill', name: '违禁词格' }] },
    });
    assert.equal(riskyTray.message, UNSAFE);
  });

  it('userCenter checks changed nicknames and barcodeLookup checks shared barcode names', async () => {
    const mockDb = createMockCloudDb({ users: [], spaces: [], barcode_cache: [] });
    mockDb._riskyWords = ['违禁词'];
    const { fnModule: userFn } = loadCloudFunctionWithMockSdk('cloudfunctions/userCenter/index.js', mockDb, 'open_u');
    const init = await userFn.main({ action: 'initProfile', payload: { nickName: '测试员' } });
    assert.equal(init.code, 0);
    const riskyNick = await userFn.main({ action: 'updateProfile', payload: { nickName: '违禁词' } });
    assert.equal(riskyNick.message, UNSAFE);
    const okNick = await userFn.main({ action: 'updateProfile', payload: { nickName: '小鲜' } });
    assert.equal(okNick.code, 0);
    assert.equal(okNick.data.user.nickName, '小鲜');

    const { fnModule: barcodeFn } = loadCloudFunctionWithMockSdk('cloudfunctions/barcodeLookup/index.js', mockDb, 'open_u');
    const riskyBarcode = await barcodeFn.main({
      action: 'saveBarcodeCache',
      payload: { barcode: '6900000000002', name: '违禁词饮料' },
    });
    assert.equal(riskyBarcode.message, UNSAFE);
    assert.equal(mockDb._store.barcode_cache.length, 0);
  });

  it('ocrDate only accepts and deletes files under the ocr/ temp folder', async () => {
    const { fnModule: ocrFn, deletedFiles } = loadCloudFunctionWithMockSdk(
      'cloudfunctions/ocrDate/index.js',
      createMockCloudDb({}),
      'owner_1'
    );
    const { isOcrTempFile } = ocrFn._helpers;
    assert.equal(isOcrTempFile('cloud://env.b/ocr/1700000000000_ab12cd.jpg'), true);
    assert.equal(isOcrTempFile('cloud://env.b/items/sp_1/a.jpg'), false);
    assert.equal(isOcrTempFile('cloud://env.b/ocr/../items/a.jpg'), false);

    const res = await ocrFn.main({ action: 'recognize', payload: { fileID: 'cloud://env.b/items/sp_1/a.jpg' } });
    assert.equal(res.code, -1);
    assert.deepEqual(deletedFiles, []);
  });
});

describe('Space creation limits and template defaults', () => {
  it('names new spaces from the template without clashing with existing ones', () => {
    assert.equal(presetsMod.buildUniqueSpaceName('我的家', ['我的小家']), '我的家');
    assert.equal(presetsMod.buildUniqueSpaceName('我的家', ['我的家', '我的家2']), '我的家3');
    // 名字已满 10 字时截掉末尾给编号腾位置
    assert.equal(presetsMod.buildUniqueSpaceName('一二三四五六七八九十', ['一二三四五六七八九十']), '一二三四五六七八九2');
    for (const tpl of presetsMod.SPACE_TEMPLATES) {
      assert.ok(tpl.defaultName && tpl.defaultName.length <= presetsMod.SPACE_NAME_MAX, `${tpl.id} defaultName`);
    }
  });

  it('spaceManager caps names at 10 chars, applies FREE_SPACE_LIMIT only when set, and keeps picked zones', async () => {
    const seed = () => ({
      users: [{ _id: 'u_1', openid: 'owner_1', nickName: '小王', currentSpaceId: 'sp_1' }],
      spaces: [
        { _id: 'sp_1', name: '我的小家', ownerOpenid: 'owner_1', memberOpenids: ['owner_1'], locations: [] },
        { _id: 'sp_x', name: '别人的家', ownerOpenid: 'other', memberOpenids: ['other', 'owner_1'], locations: [] },
      ],
      items: [],
      shopping_list: [],
    });

    const prev = process.env.FREE_SPACE_LIMIT;
    try {
      delete process.env.FREE_SPACE_LIMIT;
      const { fnModule: openFn } = loadCloudFunctionWithMockSdk('cloudfunctions/spaceManager/index.js', createMockCloudDb(seed()), 'owner_1');
      const tooLong = await openFn.main({ action: 'createSpace', payload: { name: '一二三四五六七八九十一' } });
      assert.equal(tooLong.code, -1);
      const picked = await openFn.main({
        action: 'createSpace',
        payload: { name: '车载备品', templateId: 'car', locations: [{ id: 'car_trunk', name: '后备箱', trayTheme: 'neutral' }] },
      });
      assert.equal(picked.code, 0);
      assert.deepEqual(picked.data.space.locations.map((l) => l.id), ['car_trunk']);

      process.env.FREE_SPACE_LIMIT = '1';
      const { fnModule: limitedFn } = loadCloudFunctionWithMockSdk('cloudfunctions/spaceManager/index.js', createMockCloudDb(seed()), 'owner_1');
      const blocked = await limitedFn.main({ action: 'createSpace', payload: { name: '公司茶水间', templateId: 'office' } });
      assert.equal(blocked.code, -1);
      assert.match(blocked.message, /最多创建 1 个空间/);
    } finally {
      if (prev === undefined) delete process.env.FREE_SPACE_LIMIT;
      else process.env.FREE_SPACE_LIMIT = prev;
    }
  });
});

describe('Profile cache for cloud mode', () => {
  it('reuses one profile per launch, shares in-flight requests, and drops it after a mutation', async () => {
    const cache = require(path.join(tmpOutDir, 'services', 'profile-cache.js'));
    cache.invalidateProfileCache();
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return { user: { openid: 'u', subscribeQuota: calls }, space: { _id: 'sp', name: `第${calls}次` } };
    };
    const [a, b] = await Promise.all([cache.getCachedProfile(fetcher), cache.getCachedProfile(fetcher)]);
    assert.equal(calls, 1, 'concurrent callers share one request');
    assert.equal(a.space.name, '第1次');
    assert.equal(b.space.name, '第1次');
    a.space.name = '被页面改了';
    assert.equal((await cache.getCachedProfile(fetcher)).space.name, '第1次', 'callers get copies');
    assert.equal(calls, 1);

    cache.invalidateProfileCache();
    assert.equal((await cache.getCachedProfile(fetcher)).space.name, '第2次');
    assert.equal((await cache.getCachedProfile(fetcher, true)).space.name, '第3次', 'force refetches');

    // 请求途中发生改动：这次结果不进缓存
    let release;
    const slow = () => new Promise((resolve) => { release = () => resolve({ user: {}, space: { name: '旧' } }); });
    const pending = cache.getCachedProfile(slow, true);
    cache.invalidateProfileCache();
    release();
    await pending;
    assert.equal((await cache.getCachedProfile(fetcher)).space.name, '第4次');
  });
});


describe('Round 4 fixes: freezer presets and local migration', () => {
  it('freezer trays only suggest freezable presets with frozen shelf life', () => {
    const freezer = { id: 'fridge_freeze', name: '速冻冰格', icon: '冻', sortOrder: 2, trayTheme: 'freeze' };
    const presets = presetsMod.getPresetsForTray(freezer, 'office');
    const ids = presets.map((p) => p.id);
    assert.ok(presets.length > 0);
    assert.ok(!ids.includes('fresh_milk'), '巴氏奶不该出现在冷冻格');
    assert.ok(!ids.includes('uht_milk'), '燕麦厚乳不该出现在冷冻格');
    for (const p of presets) assert.equal(p.defaultLocationId, 'fridge_freeze');
    const meat = presets.find((p) => p.id === 'fresh_meat');
    assert.ok(meat);
    assert.equal(meat.shelfLifeDays, 90, '鲜肉放冷冻按冷冻保存天数');
    // 原始预设不被改动
    assert.equal(presetsMod.FRESH_FOOD_PRESETS.find((p) => p.id === 'fresh_meat').shelfLifeDays, 3);
  });

  it('only offers migration for user-entered local data, without sample data', () => {
    const { localDb, resetLocalStore } = localDbMod;
    resetLocalStore();
    assert.equal(localDb.hasLocalExportData(), false, '只有示例数据时不提示迁移');
    const today = dateUtil.formatDateYMD();
    const expire = dateUtil.addDaysToYMD(today, 5);
    localDb.createItem({
      spaceId: 'space_local_home',
      name: '自己录的牛奶',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      quantity: 1,
      unit: '盒',
      purchaseDate: today,
      shelfLifeDays: 5,
      expireDate: expire,
      isOpened: false,
      openedDate: null,
      openedShelfLifeDays: null,
      effectiveExpireDate: expire,
      effectiveExpireTimestamp: dateUtil.parseYMDToTimestamp(expire),
      remindDaysBefore: 1,
      nextRemindTimestamp: dateUtil.computeNextRemindTimestamp(expire, 1),
      status: 'active',
      barcode: null,
      imageFileId: null,
      notes: '',
    });
    assert.equal(localDb.hasLocalExportData(), true);
    const bundle = localDb.exportLocalBundle({ excludeSamples: true });
    assert.deepEqual(bundle.items.map((i) => i.name), ['自己录的牛奶']);
    assert.deepEqual(bundle.spaces.map((s) => s._id), ['space_local_home']);
    assert.ok(localDb.exportLocalBundle().items.length > 1, '普通备份仍包含全部数据');
    resetLocalStore();
  });
});
