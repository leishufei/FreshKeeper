# 还新鲜吗 FreshKeeper

![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)
![WeChat MiniProgram](https://img.shields.io/badge/WeChat-MiniProgram-07C160.svg)
![CloudBase](https://img.shields.io/badge/Backend-CloudBase-0052D9.svg)

一款管理日常食材、日用品、药品、护肤品与车载备品有效期的微信小程序。界面采用**通用收纳托盘与贴纸网格**设计，支持**本地持久化与微信云开发双引擎运行**、**开封二次保质期重算**、**一键转冷冻延期**以及**跨空间每日微信临期汇总提醒**。

- 版本变更记录：[CHANGELOG.md](./CHANGELOG.md)

---

## 核心特性

- **收纳托盘与三色健康度看板**：按储物格直观呈现「已过期 / 临期预警 / 新鲜正常」三色状态，支持托盘改名、分组、色调定制、上下排序与安全迁移删除。
- **多空间与场景模板**：内置**居家空间、公司茶水间、宿舍 / 合租、车载 / 随身、自定义** 5 套预设空间模板，支持 6 位邀请码成员共享、创建者权限管理（移交/移出成员）及共享空间「仅看我的」过滤。
- **极速录入体系**：内置 17 项常见生鲜与日用品保质期词典（支持批量速录自由切换全部词典与调整数量）、10 个标准分类与双日期推算模式；接入云端后支持条形码扫码识别与 `barcode_cache` 共享缓存。
- **开封重算与冷冻延期**：开启「已开封」后按 $\min(\text{原到期日},\ \text{开封日} + \text{开封后有效天数})$ 自动重算实际到期日；鲜肉、水产、熟食等支持一键移入冷冻并按品类推荐或自选天数（30/60/90 天）重置开封状态并延长保质期；已归档记录支持在详情页一键恢复在库。
- **跨空间每日微信汇总推送**：`reminderCron` 按北京时间整点汇总名下未静音空间的临期/过期物品，统一合并推送 1 条一次性订阅消息（内置 20 字 `thing` 字段安全截断与 `43101` 配额归零校准），支持公网 HTTPS Webhook 备用提醒（带 SSRF 防护、测试推送与推送审计日志查看）。
- **待购补货联动与防浪费洞察**：物品消耗或丢弃时可顺手加入待购清单，买回后勾选一键重新入库；个人中心提供月份切换、近 6 个月消耗趋势、分类分布统计及本地 JSON 备份 / 一键迁移到云端。
- **隐私合规与双引擎运行**：内置 `__usePrivacyCheck__` 与隐私授权弹窗组件；未配置 `CLOUD_ENV_ID` 时自动使用本地持久化引擎（`local-db.ts`），无需开通云环境即可完整体验业务流程。

---

## 技术栈

- **小程序前端**：微信小程序原生（TypeScript + WXML + Less）
- **后端服务**：微信云开发（CloudBase）+ `wx-server-sdk`
- **质量保障**：TypeScript 严格类型检查（`tsc --noEmit`）+ Node.js 原生测试框架（`node:test`）

---

## 项目结构

```text
FreshKeeper/
├── .github/workflows/ci.yml       # GitHub Actions CI（typecheck + unit tests）
├── cloudfunctions/                # 微信云开发云函数
│   ├── userCenter/                # 用户初始化、提醒配置与订阅配额管理
│   ├── spaceManager/              # 多空间管理、6 位邀请码与储物位置配置
│   ├── itemManager/               # 物品 CRUD、开封重算、转冷冻延期与看板聚合
│   ├── barcodeLookup/             # 条形码查询与 barcode_cache 云端缓存
│   └── reminderCron/              # 每小时整点触发器：跨空间每日汇总订阅推送
├── docs/
│   └── CLOUDBASE_SETUP.md         # 云开发集合、索引与部署检查清单
├── miniprogram/                   # 小程序前端
│   ├── assets/                    # 物品图标与 TabBar 图标资源
│   ├── components/                # 公共组件 (fk-sheet, expiry-badge, item-card, item-sticker, privacy-popup)
│   ├── constants/                 # 环境配置 (config.ts) 与预设词典 (presets.ts)
│   ├── models/                    # 核心数据类型定义 (types.ts)
│   ├── pages/                     # 7 个业务页面 (3 个 Tab 页 + 含非 Tab「查找与记录」inventory 在内的 4 个二级页)
│   ├── services/                  # 云函数封装、本地持久化引擎 (local-db.ts)、隐私服务与订阅授权
│   └── utils/                     # 日期计算 (date.ts)、Webhook/输入校验 (validator.ts)、TabBar 锁与媒体工具
├── tests/
│   └── freshkeeper.test.js        # 工具函数、本地引擎与云函数逻辑单元测试
├── .editorconfig
├── .gitignore
├── CHANGELOG.md
├── LICENSE
├── package.json
├── project.config.json
└── tsconfig.json
```

---

## 快速开始

### 环境要求

- Node.js `>= 20`
- [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)

### 模式一：本地零配置预览（推荐初次体验）

1. 克隆仓库并安装开发依赖：
   ```bash
   git clone https://github.com/<your-username>/FreshKeeper.git
   cd FreshKeeper
   npm install
   ```
2. 打开微信开发者工具 -> **导入项目** -> 选择仓库根目录。
3. `project.config.json` 默认使用 `touristappid`（游客模式，或按需切换为微信测试号）；无需填写 `CLOUD_ENV_ID` 即可直接编译预览完整本地功能。

### 模式二：接入微信云开发与订阅提醒

1. **配置 AppID**：将 `project.config.json` 中的 `appid` 替换为你自己的微信小程序 AppID。
2. **开通云环境**：在微信开发者工具开通「云开发」，复制环境 ID 并填入 `miniprogram/constants/config.ts` 的 `CLOUD_ENV_ID`。
3. **初始化数据库集合**：在云开发控制台创建以下 6 个集合：`users`、`spaces`、`items`、`barcode_cache`、`shopping_list`、`notification_logs`。
4. **部署云函数与定时器**：
   - 右键 `cloudfunctions/` 下的 6 个云函数目录，依次选择 **「上传并部署：云端安装依赖」**（各函数的云调用权限已写在各自的 `config.json`）。
   - 右键 `cloudfunctions/reminderCron/config.json`，点击 **「上传触发器」** 激活整点定时任务（`0 0 * * * * *`），并把 `reminderCron` 超时调到 60 秒。
   - 也可以用 CloudBase CLI 按根目录 `cloudbaserc.json` 一键部署（`.env.example` 复制为 `.env` 填写）。
5. **配置订阅消息模板**：
   - 在微信公众平台选用物品到期提醒模板，将模板 ID 分别填入 `miniprogram/constants/config.ts` 的 `SUBSCRIBE_TEMPLATE_ID` 与云函数 `reminderCron` 的环境变量。
   - 完整集合索引与安全规则配置见 [docs/CLOUDBASE_SETUP.md](./docs/CLOUDBASE_SETUP.md)。
6. **拍日期识别（可选）**：小程序完成微信认证后，把 `miniprogram/constants/config.ts` 的 `ENABLE_OCR` 改为 `true`。

---

## 配置与环境变量说明

| 位置 | 变量 / 常量名 | 必填 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `miniprogram/constants/config.ts` | `CLOUD_ENV_ID` | 云端模式必填 | `''` | 微信云开发环境 ID；留空时自动降级到本地引擎 |
| `miniprogram/constants/config.ts` | `SUBSCRIBE_TEMPLATE_ID` | 订阅提醒必填 | `''` | 微信小程序一次性订阅消息模板 ID |
| `miniprogram/constants/config.ts` | `DEFAULT_REMIND_HOUR` | 否 | `8` | 默认每日提醒整点小时（北京时间） |
| `miniprogram/constants/config.ts` | `LOW_QUOTA_THRESHOLD` | 否 | `5` | 触发自动续订提醒的配额阈值 |
| `cloudfunctions/reminderCron` 环境变量 | `SUBSCRIBE_TEMPLATE_ID` | 订阅提醒必填 | `''` | 与小程序端一致的订阅消息模板 ID |
| `cloudfunctions/reminderCron` 环境变量 | `SUB_KEY_ITEM` | 否 | `thing1` | 模板「物品名称」字段键名 |
| `cloudfunctions/reminderCron` 环境变量 | `SUB_KEY_DATE` | 否 | `date2` | 模板「到期日期」字段键名 |
| `cloudfunctions/reminderCron` 环境变量 | `SUB_KEY_SUMMARY` | 否 | `thing3` | 模板「提醒说明」字段键名 |
| `cloudfunctions/reminderCron` 环境变量 | `SUB_KEY_LOCATION` | 否 | `thing4` | 模板「存放位置」字段键名 |
| `cloudfunctions/barcodeLookup` 环境变量 | `BARCODE_API_URL` | 否 | `''` | 可选 HTTPS 外部条码查询接口，未命中缓存时兜底请求 |

---

## 本地开发与测试

在提交改动前，请在仓库根目录执行类型检查与单元测试：

```bash
npm run typecheck
npm test
```

当前测试套件覆盖 **5 个测试集 / 32 条测试用例**：
- 日期加减与差值、PAO 开封二次重算、图标与转冷冻规则、20 字安全截断、公网 Webhook SSRF 校验及预设选项边界
- 本地持久化引擎（`local-db.ts`）多空间管理、仅看我的筛选、托盘变更迁移、转冷冻重置 PAO、跨空间编辑隔离、归档恢复、6 个月趋势统计及本地导出
- 云函数 `userCenter` / `barcodeLookup` / `spaceManager` / `itemManager` / `reminderCron` 鉴权、分页、级联清理、本地迁移导入、Webhook 审计与跨空间推送逻辑
- 内容安全检测（只拦 risky、接口异常放行、未改动的文字不重复送检）、物品照片与拍日期临时图的路径白名单

---

## 参与贡献

欢迎提交 Issue 反馈问题或发起 Pull Request 参与改进。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
