# 更新日志

本文件记录 **鲜期管家 FreshKeeper** 的主要版本变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-12-09

### 上线准备
- 云函数写入前做内容安全检测（`security.msgSecCheck` v2）：物品名称与备注、待购名称、空间名、收纳格名、昵称、共享条码名。只拦微信判定为 risky 的内容；接口异常时放行并记日志；编辑时只检测改动过的文字。
- 修复安全问题：`itemManager` 不再接受其他目录或其他空间的照片 fileID，删除物品时也只删 `items/` 目录下的文件；`ocrDate` 只处理并删除 `ocr/` 临时目录下的图片。此前可借云函数的管理员权限删掉别人的云存储文件。
- 修复 `spaceManager.createSpace` 未清洗自定义收纳格（长度、主题、图标 key），与编辑收纳格共用同一套清洗规则。
- 录入页「拍日期」加 `ENABLE_OCR` 开关，默认关闭；小程序完成微信认证后再打开。
- `reminderCron` 支持环境变量 `MINIPROGRAM_STATE`，用体验版测试提醒时点消息能打开体验版。
- 6 个云函数都补齐 `config.json` 云调用权限；新增 `cloudbaserc.json`（超时、运行时、环境变量、定时触发器）与 `.env.example`，可用 CloudBase CLI 一键部署；部署文档补上 `ocrDate`、超时设置和内容安全说明。
- 测试增至 32 条。

### UI/UX 体验优化

### 视觉与规范
- 统一设计令牌：新增「选中态」令牌（品牌浅绿），替换此前黑色 / 白色 / 绿色三套混用的选中样式；对照微信设计指南把可点击元素抬高到 ≥ 64rpx（主按钮 86rpx），全局正文字号统一到 22/24/26/28/30 档，最小 22rpx。
- 修复 `item-card`、`item-sticker`、`expiry-badge`、`privacy-popup` 组件未开启 `addGlobalClass` 导致 `is-pressed` 按压反馈、`num` 等宽数字、隐私弹窗按钮样式全部失效的问题。
- 贴纸 / 列表卡片 / 双列卡片按健康度着色（过期红、临期橙），扫一眼即可定位要处理的物品。
- 底部弹层 `fk-sheet` 增加收起动画，并在动画结束后再恢复原生 tabBar。
- 成功 toast 超过 7 个字时改用无图标样式，避免微信截断文案。

### 首页（收纳格）
- 顶栏改为「空间切换 + 伪搜索框 + 录入」，搜索入口更直观。
- 效期概览新增「需尽快处理」横滑条，点一下直接打开操作面板；筛选时显示「仅显示…｜显示全部」提示条，取代标签里的 ✕。
- 物品操作面板改为 2×2 宫格（主标题 + 说明），修复「转冷冻 +60天」在窄屏溢出。
- 新增首屏骨架屏、空状态插图与「买菜速录」双入口、撤销条入场动画。

### 其他页面
- 录入页：表单按「基本信息 / 保质期」分组，快捷保质期补上标签，名称为空时就地标红提示；保存按钮显示目标收纳格。
- 详情页：新增大号剩余天数与保质期进度条；「已用完 / 过期丢弃」移到吸底主操作栏；加载时显示骨架屏。
- 待购页：点圆圈勾选、点名称编辑，去掉每行的「编辑」按钮，步进器加大；勾选时轻震动反馈。
- 查找页：搜索框加入图标与圆形清空按钮，空状态补充说明文字。

## [0.3.0] - 2026-12-08

- converge bottom tabbar to 3 tabs (`dashboard`, `shopping-list`, `profile`) and turn `inventory` into a dedicated search and history subpage
- introduce unified `<fk-sheet>` bottom sheet component with native tabbar hide lock, scroll lock, and safe close button
- fix non-freezable preset check in `canItemTransferToFreezer`, update `shelfLifeDays` after freezer transfer, prevent reviving archived items on `updateItem`, and merge duplicate unchecked shopping items
- refactor all 7 pages and 3 shared cards to remove noisy filter banners, jargon (`PAO`/`Webhook`/`JSON`), bare text buttons, numeric input lockups, and accidental destructive taps; add `hover-class`, confirmation modals, undo bar, and image preview

## [0.2.0] - 2026-12-08

### 修复
- **转冷冻与开封重算协同**：已开封物品移入冷冻后自动重置开封 PAO 状态，确保延长期正确生效，并按物品/品类推荐冷冻延长天数。
- **跨空间编辑与归属展示**：跨空间进入物品编辑时准确加载物品所属空间的收纳格，不再串空间；新建与批量入库自动补全 `ownerName`。
- **边界值与归档一致性**：补全 `15` 天提醒、`个` 单位预设；修复 `remindDaysBefore = 0`（到期当天）展示被回退为 1 天的问题；归档物品详情页新增「恢复在库」与一键加入待购；移除托盘时自动迁移在库物品，退出删除最后空间时级联清理数据。

### 新增
- **隐私合规与互动体验**：接入 `__usePrivacyCheck__` 与 `<privacy-popup />` 隐私弹窗组件；4 个 Tab 页支持下拉刷新；物品库新增健康度筛选、排序及搜索防抖。
- **空间权限与托盘管理**：支持托盘编辑、上下排序与迁移删除；支持空间创建者权限校验、移交创建者及移出成员。
- **消息审计、统计洞察与迁移**：支持微信头像选择、Webhook SSRF 校验与测试推送、推送审计日志查看、按月切换与近 6 个月趋势统计、本地 JSON 备份与一键迁移到云端。
- **工程化收口**：移除未使用的 `tdesign-miniprogram` 依赖，新增 [CloudBase 部署指南](./docs/CLOUDBASE_SETUP.md) 并将单元测试扩展至 20 条。

## [0.1.0] - 2026-12-06

### 新增
- **双引擎数据架构**：内置本地持久化台账引擎与微信云开发（CloudBase）同步能力，未配置 `CLOUD_ENV_ID` 时自动降级本地运行。
- **前端页面与公共组件**：实现 `dashboard`、`inventory`、`shopping-list`、`profile`、`item-editor`、`item-detail`、`family` 7 个页面及 `expiry-badge`、`item-card`、`item-sticker` 3 个公共组件，采用通用收纳托盘与贴纸网格界面。
- **多空间与场景模板**：提供居家空间、公司茶水间、宿舍 / 合租、车载 / 随身、自定义 5 套空间预设模板，支持 6 位邀请码加入共享空间及「仅看我的」筛选。
- **极速录入与效期管理**：内置 17 项生鲜与日用品保质期预设词典、10 个标准分类、双日期推算、条形码扫码与云端共享缓存（`barcode_cache`）、PAO 开封二次保质期重算、一键转冷冻延期、待购补货联动与月度防浪费统计。
- **5 个云函数服务**：完成 `userCenter`、`spaceManager`、`itemManager`、`barcodeLookup`、`reminderCron`，支持跨空间北京时间整点汇总微信订阅推送、20 字 `thing` 参数安全截断、`43101` 配额归零校准及可选 HTTPS Webhook 提醒。
- **工程化与测试**：接入严格 TypeScript 类型检查（`tsc --noEmit`）与基于 Node.js 原生 `node:test` 的 9 项核心单元测试。
