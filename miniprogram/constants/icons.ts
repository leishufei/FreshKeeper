/**
 * 图标库：物品图标（assets/icons/<key>.svg，128×128）与收纳区图标（assets/zones/<key>-<tone>.svg，48×48）。
 *
 * 新增一个物品图标：
 *   1. 在 assets/icons/ 放入同风格 SVG（112 圆角底板、6px 描边）
 *   2. 在 ITEM_ICONS 里登记 key / 名称 / 所属分类
 *   3. 需要按名称自动匹配时，在 ICON_KEYWORDS 里加关键词（越具体的放越前面）
 */

export interface IconMeta {
  key: string;
  name: string;
}

export interface ItemIconMeta extends IconMeta {
  categoryId: string;
}

export const ITEM_ICONS: ItemIconMeta[] = [
  // 蔬菜水果
  { key: 'basket', name: '蔬果', categoryId: 'veggie_fruit' },
  { key: 'greens', name: '绿叶菜', categoryId: 'veggie_fruit' },
  { key: 'root', name: '根茎菜', categoryId: 'veggie_fruit' },
  { key: 'tomato', name: '番茄', categoryId: 'veggie_fruit' },
  { key: 'mushroom', name: '菌菇', categoryId: 'veggie_fruit' },
  { key: 'corn', name: '玉米', categoryId: 'veggie_fruit' },
  { key: 'fruit', name: '水果', categoryId: 'veggie_fruit' },
  { key: 'apple', name: '苹果', categoryId: 'veggie_fruit' },
  { key: 'banana', name: '香蕉', categoryId: 'veggie_fruit' },
  { key: 'citrus', name: '橙橘', categoryId: 'veggie_fruit' },
  { key: 'grape', name: '葡萄', categoryId: 'veggie_fruit' },
  { key: 'watermelon', name: '西瓜', categoryId: 'veggie_fruit' },
  { key: 'strawberry', name: '莓果', categoryId: 'veggie_fruit' },
  // 肉禽蛋奶
  { key: 'meat', name: '鲜肉', categoryId: 'meat_egg_dairy' },
  { key: 'chicken', name: '禽肉', categoryId: 'meat_egg_dairy' },
  { key: 'sausage', name: '香肠火腿', categoryId: 'meat_egg_dairy' },
  { key: 'eggs', name: '蛋', categoryId: 'meat_egg_dairy' },
  { key: 'milk', name: '鲜奶', categoryId: 'meat_egg_dairy' },
  { key: 'uht_milk', name: '常温奶', categoryId: 'meat_egg_dairy' },
  { key: 'yogurt', name: '酸奶', categoryId: 'meat_egg_dairy' },
  { key: 'cheese', name: '奶酪黄油', categoryId: 'meat_egg_dairy' },
  { key: 'tofu', name: '豆制品', categoryId: 'meat_egg_dairy' },
  // 海鲜水产
  { key: 'fish', name: '鱼', categoryId: 'seafood' },
  { key: 'shrimp', name: '虾', categoryId: 'seafood' },
  { key: 'crab', name: '蟹贝', categoryId: 'seafood' },
  // 熟食便当
  { key: 'bento', name: '便当', categoryId: 'ready_meal' },
  { key: 'sandwich', name: '三明治', categoryId: 'ready_meal' },
  { key: 'dumpling', name: '速冻水饺', categoryId: 'ready_meal' },
  { key: 'noodle', name: '方便面', categoryId: 'ready_meal' },
  // 粮油调味
  { key: 'grain', name: '米面', categoryId: 'condiment' },
  { key: 'bread', name: '面包', categoryId: 'condiment' },
  { key: 'sauce', name: '酱油醋', categoryId: 'condiment' },
  { key: 'oil', name: '食用油', categoryId: 'condiment' },
  { key: 'spice', name: '调味料', categoryId: 'condiment' },
  // 零食饮料
  { key: 'snack', name: '零食', categoryId: 'snack_drink' },
  { key: 'cookie', name: '饼干', categoryId: 'snack_drink' },
  { key: 'candy', name: '糖果', categoryId: 'snack_drink' },
  { key: 'drink', name: '饮料', categoryId: 'snack_drink' },
  { key: 'coffee', name: '咖啡', categoryId: 'snack_drink' },
  { key: 'tea', name: '茶', categoryId: 'snack_drink' },
  { key: 'beer', name: '酒', categoryId: 'snack_drink' },
  { key: 'water', name: '瓶装水', categoryId: 'snack_drink' },
  // 医药保健
  { key: 'medicine', name: '药箱', categoryId: 'medicine' },
  { key: 'pill', name: '药片', categoryId: 'medicine' },
  { key: 'drops', name: '滴剂', categoryId: 'medicine' },
  { key: 'bandage', name: '创可贴', categoryId: 'medicine' },
  { key: 'vitamin', name: '保健品', categoryId: 'medicine' },
  // 美妆护肤
  { key: 'skincare', name: '面霜', categoryId: 'skincare' },
  { key: 'tube', name: '防晒洁面', categoryId: 'skincare' },
  { key: 'makeup', name: '彩妆', categoryId: 'skincare' },
  { key: 'facemask', name: '面膜', categoryId: 'skincare' },
  // 家居日用
  { key: 'daily', name: '清洁', categoryId: 'daily' },
  { key: 'tissue', name: '纸巾', categoryId: 'daily' },
  { key: 'toothpaste', name: '牙刷牙膏', categoryId: 'daily' },
  { key: 'detergent', name: '洗衣液', categoryId: 'daily' },
  { key: 'battery', name: '电池', categoryId: 'daily' },
  { key: 'filter', name: '滤芯', categoryId: 'daily' },
  { key: 'lens', name: '隐形眼镜', categoryId: 'daily' },
  // 车载耗材
  { key: 'car', name: '车载', categoryId: 'auto_supply' },
  { key: 'fluid', name: '玻璃水', categoryId: 'auto_supply' },
  // 其他
  { key: 'box', name: '其他', categoryId: 'other' },
];

const ITEM_ICON_KEY_SET = new Set(ITEM_ICONS.map((i) => i.key));

export function isKnownItemIcon(key?: string | null): boolean {
  return Boolean(key) && ITEM_ICON_KEY_SET.has(String(key));
}

/** 按名称关键词匹配图标（比保质期预设更细：苹果 → 苹果，而不是笼统的「水果」） */
export const ICON_KEYWORDS: Array<{ keywords: string[]; key: string }> = [
  // 容易被短词误伤的放前面：鸡蛋 / 鸡精 含「鸡」，酱油 含「油」，奶茶 含「茶」
  { keywords: ['维生素', '鱼油', '钙片', '益生菌', '保健品', '蛋白粉', '叶酸'], key: 'vitamin' },
  { keywords: ['鸡蛋', '鸭蛋', '鹅蛋', '鹌鹑蛋', '咸蛋', '皮蛋'], key: 'eggs' },
  { keywords: ['鸡精', '味精', '盐', '白糖', '红糖', '冰糖', '胡椒', '花椒', '八角', '孜然', '调料', '咖喱', '淀粉'], key: 'spice' },
  { keywords: ['酱油', '生抽', '老抽', '蚝油', '醋', '料酒', '豆瓣酱', '番茄酱', '沙拉酱', '辣椒酱', '芝麻酱', '酱'], key: 'sauce' },
  { keywords: ['奶茶', '果汁', '可乐', '雪碧', '汽水', '饮料', '茶饮', '椰汁', '豆奶'], key: 'drink' },
  { keywords: ['矿泉水', '纯净水', '苏打水', '气泡水'], key: 'water' },
  { keywords: ['巴氏', '鲜奶', '鲜牛奶'], key: 'milk' },
  { keywords: ['纯牛奶', '常温奶', '牛奶', '厚乳', '燕麦奶'], key: 'uht_milk' },
  { keywords: ['酸奶', '优酪乳', '养乐多', '乳酸菌'], key: 'yogurt' },
  { keywords: ['奶酪', '芝士', '黄油', '奶油'], key: 'cheese' },
  { keywords: ['豆腐', '豆干', '豆浆', '千张', '腐竹', '豆皮'], key: 'tofu' },
  { keywords: ['香肠', '火腿', '培根', '腊肉', '腊肠', '午餐肉', '热狗'], key: 'sausage' },
  { keywords: ['鸡', '鸭', '鹅', '翅', '鸽'], key: 'chicken' },
  { keywords: ['猪', '牛', '羊', '排骨', '里脊', '五花', '肉馅', '鲜肉', '肉'], key: 'meat' },
  { keywords: ['虾'], key: 'shrimp' },
  { keywords: ['蟹', '贝', '蛤', '蚝', '蛏', '螺', '鱿鱼', '海鲜'], key: 'crab' },
  { keywords: ['鱼'], key: 'fish' },
  { keywords: ['水饺', '饺子', '汤圆', '馄饨', '速冻', '包子', '烧麦'], key: 'dumpling' },
  { keywords: ['方便面', '泡面', '螺蛳粉', '拉面', '米线', '粉丝'], key: 'noodle' },
  { keywords: ['三明治', '汉堡', '披萨'], key: 'sandwich' },
  { keywords: ['便当', '盒饭', '饭团', '米饭', '剩菜', '外卖', '沙拉'], key: 'bento' },
  { keywords: ['面包', '吐司', '蛋糕', '贝果', '馒头', '花卷', '可颂'], key: 'bread' },
  { keywords: ['大米', '小米', '面条', '挂面', '面粉', '杂粮', '燕麦片', '麦片'], key: 'grain' },
  { keywords: ['花生油', '菜籽油', '橄榄油', '香油', '食用油', '调和油', '玉米油'], key: 'oil' },
  { keywords: ['番茄', '西红柿', '圣女果'], key: 'tomato' },
  { keywords: ['蘑菇', '香菇', '金针菇', '平菇', '木耳', '菌'], key: 'mushroom' },
  { keywords: ['玉米'], key: 'corn' },
  { keywords: ['青菜', '菠菜', '生菜', '白菜', '油麦', '韭菜', '芹菜', '绿叶', '西兰花', '香菜', '葱'], key: 'greens' },
  { keywords: ['土豆', '萝卜', '洋葱', '红薯', '山药', '南瓜', '芋头', '姜', '蒜'], key: 'root' },
  { keywords: ['苹果'], key: 'apple' },
  { keywords: ['香蕉'], key: 'banana' },
  { keywords: ['橙', '橘', '桔', '柚', '柠檬', '砂糖橘'], key: 'citrus' },
  { keywords: ['葡萄', '提子', '蓝莓'], key: 'grape' },
  { keywords: ['西瓜', '哈密瓜', '甜瓜'], key: 'watermelon' },
  { keywords: ['草莓', '樱桃', '车厘子', '树莓'], key: 'strawberry' },
  { keywords: ['水果', '芒果', '桃', '梨', '猕猴桃', '奇异果', '火龙果', '菠萝', '榴莲'], key: 'fruit' },
  { keywords: ['咖啡', '美式', '冷萃', '拿铁'], key: 'coffee' },
  { keywords: ['茶叶', '绿茶', '红茶', '乌龙', '普洱', '花茶'], key: 'tea' },
  { keywords: ['啤酒', '红酒', '白酒', '黄酒', '洋酒', '酒'], key: 'beer' },
  { keywords: ['巧克力', '糖果', '软糖', '奶糖', '棒棒糖'], key: 'candy' },
  { keywords: ['饼干', '曲奇', '威化'], key: 'cookie' },
  { keywords: ['薯片', '零食', '坚果', '瓜子', '辣条', '果干', '海苔'], key: 'snack' },
  { keywords: ['眼药水', '滴眼液', '滴剂', '滴鼻'], key: 'drops' },
  { keywords: ['创可贴', '纱布', '绷带', '碘伏', '酒精棉'], key: 'bandage' },
  { keywords: ['布洛芬', '感冒', '退烧', '胶囊', '药片', '片剂', '消炎'], key: 'pill' },
  { keywords: ['药'], key: 'medicine' },
  { keywords: ['面膜'], key: 'facemask' },
  { keywords: ['口红', '粉底', '眼影', '彩妆', '睫毛膏', '腮红', '气垫'], key: 'makeup' },
  { keywords: ['防晒', '洗面奶', '洁面', '护手霜', '牙膏'], key: 'tube' },
  { keywords: ['面霜', '精华', '乳液', '水乳', '眼霜', '护肤'], key: 'skincare' },
  { keywords: ['纸巾', '湿巾', '卫生纸', '抽纸'], key: 'tissue' },
  { keywords: ['牙刷', '刷头', '漱口水', '牙线'], key: 'toothpaste' },
  { keywords: ['洗衣', '洗洁精', '洗发', '沐浴', '消毒', '柔顺剂'], key: 'detergent' },
  { keywords: ['电池'], key: 'battery' },
  { keywords: ['滤芯', '滤网'], key: 'filter' },
  { keywords: ['隐形眼镜', '护理液'], key: 'lens' },
  { keywords: ['玻璃水', '防冻液', '机油', '冷却液'], key: 'fluid' },
  { keywords: ['车载', '香薰'], key: 'car' },
  { keywords: ['清洁', '喷雾', '洗手液'], key: 'daily' },
];

export function matchIconByName(name: string): string | undefined {
  const normalized = String(name || '').trim().toLowerCase();
  if (!normalized) return undefined;
  for (const entry of ICON_KEYWORDS) {
    if (entry.keywords.some((kw) => normalized.includes(kw))) return entry.key;
  }
  return undefined;
}

/** 每个分类自己的兜底图标（不再把没匹配上的肉类显示成牛奶） */
export const CATEGORY_FALLBACK_ICON: Record<string, string> = {
  veggie_fruit: 'basket',
  meat_egg_dairy: 'chicken',
  seafood: 'fish',
  ready_meal: 'bento',
  condiment: 'spice',
  snack_drink: 'snack',
  medicine: 'medicine',
  skincare: 'skincare',
  daily: 'daily',
  auto_supply: 'car',
};

export const DEFAULT_ITEM_ICON = 'box';

export function getItemIconPath(key: string): string {
  return `/assets/icons/${isKnownItemIcon(key) ? key : DEFAULT_ITEM_ICON}.svg`;
}

/** 图标选择器：按分类分组 */
export function groupItemIconsByCategory(
  categories: Array<{ id: string; name: string }>
): Array<{ id: string; name: string; icons: Array<ItemIconMeta & { path: string }> }> {
  const groups = categories.map((c) => ({
    id: c.id,
    name: c.name,
    icons: ITEM_ICONS.filter((i) => i.categoryId === c.id).map((i) => ({ ...i, path: getItemIconPath(i.key) })),
  }));
  const other = ITEM_ICONS.filter((i) => !categories.some((c) => c.id === i.categoryId));
  if (other.length > 0) {
    groups.push({ id: 'other', name: '其他', icons: other.map((i) => ({ ...i, path: getItemIconPath(i.key) })) });
  }
  return groups.filter((g) => g.icons.length > 0);
}

// ---------------- 收纳区图标 ----------------

export const ZONE_ICONS: IconMeta[] = [
  { key: 'fridge', name: '冰箱' },
  { key: 'freezer', name: '冷冻' },
  { key: 'cabinet', name: '橱柜' },
  { key: 'drawer', name: '抽屉' },
  { key: 'medkit', name: '药箱' },
  { key: 'vanity', name: '化妆台' },
  { key: 'wardrobe', name: '衣柜' },
  { key: 'desk', name: '书桌' },
  { key: 'car', name: '车' },
  { key: 'bag', name: '随身包' },
  { key: 'plant', name: '阳台' },
  { key: 'pet', name: '宠物' },
  { key: 'baby', name: '母婴' },
  { key: 'toolbox', name: '工具箱' },
  { key: 'box', name: '其他' },
];

const ZONE_ICON_KEY_SET = new Set(ZONE_ICONS.map((z) => z.key));

export function isKnownZoneIcon(key?: string | null): boolean {
  return Boolean(key) && ZONE_ICON_KEY_SET.has(String(key));
}

export type ZoneToneKey = 'cool' | 'freeze' | 'warm' | 'mint' | 'blush' | 'neutral';

export const ZONE_DEFAULT_ICON_BY_TONE: Record<ZoneToneKey, string> = {
  cool: 'fridge',
  freeze: 'freezer',
  warm: 'cabinet',
  mint: 'medkit',
  blush: 'vanity',
  neutral: 'box',
};

const ZONE_NAME_KEYWORDS: Array<{ keywords: string[]; key: string }> = [
  { keywords: ['冷冻', '冰格', '速冻', '冻'], key: 'freezer' },
  { keywords: ['冷藏', '冰箱', '保鲜'], key: 'fridge' },
  { keywords: ['药'], key: 'medkit' },
  { keywords: ['化妆', '梳妆', '洗漱', '洗护', '浴室', '卫生间'], key: 'vanity' },
  { keywords: ['衣柜', '衣橱', '衣帽'], key: 'wardrobe' },
  { keywords: ['抽屉', '斗柜'], key: 'drawer' },
  { keywords: ['书桌', '工位', '桌'], key: 'desk' },
  { keywords: ['车', '后备箱'], key: 'car' },
  { keywords: ['应急', '随身', '包'], key: 'bag' },
  { keywords: ['阳台', '花', '植物'], key: 'plant' },
  { keywords: ['宠物', '猫', '狗'], key: 'pet' },
  { keywords: ['宝宝', '母婴', '婴儿', '儿童'], key: 'baby' },
  { keywords: ['工具', '五金'], key: 'toolbox' },
  { keywords: ['柜', '储物', '橱'], key: 'cabinet' },
];

export function matchZoneIconByName(name: string): string | undefined {
  const n = String(name || '');
  for (const entry of ZONE_NAME_KEYWORDS) {
    if (entry.keywords.some((kw) => n.includes(kw))) return entry.key;
  }
  return undefined;
}

/** 收纳区图标：手动选的 → 按名称推断 → 按色调默认 */
export function resolveZoneIconKey(loc: { iconKey?: string; name?: string }, tone: ZoneToneKey): string {
  if (isKnownZoneIcon(loc.iconKey)) return String(loc.iconKey);
  return matchZoneIconByName(loc.name || '') || ZONE_DEFAULT_ICON_BY_TONE[tone] || 'box';
}

export function getZoneIconFile(iconKey: string, tone: ZoneToneKey): string {
  const key = isKnownZoneIcon(iconKey) ? iconKey : 'box';
  return `/assets/zones/${key}-${tone}.svg`;
}

/** 没有预设时，用名称关键词命中的图标反推分类（一句话速录、拍照识别后补全分类用） */
export function inferCategoryByName(name: string): string | undefined {
  const key = matchIconByName(name);
  if (!key) return undefined;
  const def = ITEM_ICONS.find((i) => i.key === key);
  return def ? def.categoryId : undefined;
}
