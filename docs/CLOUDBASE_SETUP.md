# 微信云开发（CloudBase）部署与配置清单

本文档用于将 **鲜期管家 FreshKeeper** 从本地模式切换到微信云开发生产模式。
`CLOUD_ENV_ID` 为空时小程序只跑本地模式（数据存在手机本地，没有微信提醒和家庭共享）。

---

## 0. 前置条件

- 已在微信公众平台注册小程序（个人主体即可），拿到正式 AppID。测试号不支持云开发。
- 已在小程序后台选好服务类目，并申请了一次性订阅消息模板（「到期提醒」类）。

---

## 1. 基础配置

1. 在 [project.config.json](../project.config.json) 中将 `"appid"` 替换为小程序的正式 AppID。
2. 在微信开发者工具中开通「云开发」，创建环境（免费版或个人版即可），复制环境 ID。
3. 在 [miniprogram/constants/config.ts](../miniprogram/constants/config.ts) 填入：
   - `CLOUD_ENV_ID`：云开发环境 ID
   - `SUBSCRIBE_TEMPLATE_ID`：一次性订阅消息模板 ID
   - `ENABLE_OCR`：默认 `false`。小程序完成微信认证后再改成 `true`，录入页才会出现「拍日期」。

---

## 2. 云数据库集合与索引

在云开发控制台 → **数据库** 创建以下 **6 个集合**（云函数不会自动建集合，缺集合会报错）并按表配置索引：

### 2.1 `users`
- 唯一索引：`idx_openid_unique` → `openid (ASC)`（唯一）
- 复合索引：`idx_remind_query` → `remindConfig.enabled (ASC)`, `remindConfig.remindHour (ASC)`, `lastNotifiedDate (ASC)`

### 2.2 `spaces`
- 普通索引：`idx_member_openids` → `memberOpenids (ASC)`
- 普通索引：`idx_invite_code` → `inviteCode (ASC)`

### 2.3 `items`
- 复合索引：`idx_space_status_expire` → `spaceId (ASC)`, `status (ASC)`, `effectiveExpireTimestamp (ASC)`
- 复合索引：`idx_status_remind` → `status (ASC)`, `nextRemindTimestamp (ASC)`

### 2.4 `barcode_cache`
- 唯一索引：`idx_barcode_unique` → `barcode (ASC)`（唯一）

### 2.5 `shopping_list`
- 复合索引：`idx_space_checked_created` → `spaceId (ASC)`, `checked (ASC)`, `createdAt (DESC)`

### 2.6 `notification_logs`
- 复合索引：`idx_openid_sent` → `openid (ASC)`, `sentAt (DESC)`

### 数据库安全规则

6 个集合都设为 **客户端不可读写，仅云函数访问**（`"read": false, "write": false`）。所有读写都经云函数按 OpenID 做成员校验。

### 云存储

保持默认权限「所有用户可读，仅创建者可读写」。小程序端上传路径约定：
- `items/<spaceId>/xxx.jpg`：物品照片（itemManager 只接受本空间目录下的 fileID，删除时也只删这个目录下的文件）
- `avatars/xxx.jpg`：头像
- `ocr/xxx.jpg`：拍日期的临时图片，ocrDate 识别后立即删除

---

## 3. 云函数

### 3.1 函数一览

| 函数 | 作用 | 建议超时 | 云调用权限（已写在各自 config.json） |
| :--- | :--- | :--- | :--- |
| `userCenter` | 用户档案、提醒设置、订阅额度 | 10 秒 | `security.msgSecCheck` |
| `spaceManager` | 空间、邀请码、成员、收纳格 | 20 秒 | `security.msgSecCheck` |
| `itemManager` | 物品、待购、统计、本机数据迁移 | 20 秒 | `security.msgSecCheck` |
| `barcodeLookup` | 条码查询与共享条码字典 | 10 秒 | `security.msgSecCheck` |
| `reminderCron` | 每小时整点汇总推送（定时触发） | 60 秒 | `subscribeMessage.send` |
| `ocrDate` | 拍日期识别（需小程序已认证） | 10 秒 | `ocr.printedText` |

> 超时时间默认只有几秒，`reminderCron` 要逐个用户发消息，一定要调到 60 秒，否则用户多了会超时漏发。

### 3.2 方式一：微信开发者工具（推荐）

1. 右键 `cloudfunctions/` 下 6 个目录，依次选 **「上传并部署：云端安装依赖」**。`config.json` 里的云调用权限会一起上传；改了 `config.json` 之后要再右键 **「上传配置」** 或重新部署才生效。
2. 右键 `cloudfunctions/reminderCron/config.json` → **「上传触发器」**，确认 7 位 Cron 为 `0 0 * * * * *`。
3. 云开发控制台 → 云函数 → 各函数 → 函数配置：按上表改超时时间。
4. 云开发控制台 → 云函数 → `reminderCron` → 函数配置 → 环境变量：
   - `SUBSCRIBE_TEMPLATE_ID`（必填，在云函数环境变量里配置，与前端一致）
   - `SUB_KEY_ITEM` / `SUB_KEY_DATE` / `SUB_KEY_SUMMARY` / `SUB_KEY_LOCATION`：按模板「详细内容」里的字段名填，默认 `thing5` / `time16` / `thing3` / `thing10`（对应物品名称、过期日期、备注、位置）
   - `MINIPROGRAM_STATE`：用体验版测试提醒时填 `trial`（点消息打开体验版），正式发布后删掉或改成 `formal`
5. 可选：`barcodeLookup` 环境变量 `BARCODE_API_URL`（外部 HTTPS 条码接口，未命中缓存时兜底并回写）。

### 3.3 方式二：CloudBase CLI 一键部署

根目录的 [cloudbaserc.json](../cloudbaserc.json) 已写好 6 个函数的超时、运行时、环境变量和定时触发器。

```bash
npm i -g @cloudbase/cli
tcb login
cp .env.example .env      # 填 ENV_ID、SUBSCRIBE_TEMPLATE_ID 等（.env 不入库）
tcb fn deploy --all --force
```

- 云调用权限仍以各函数的 `config.json` 为准；用 CLI 部署后，如果调用 `msgSecCheck` / `subscribeMessage.send` 提示没有权限，在开发者工具里对该函数右键「上传配置」。
- 用 CLI 部署时 `envVariables` 可能整体覆盖控制台里手动加的变量，两种方式不要混着改环境变量。

---

## 4. 内容安全

物品名称与备注、待购名称、空间名、收纳格名、昵称、共享条码名在写入前都会调用 `security.msgSecCheck`：
- 微信判定为 `risky` 时拒绝写入，小程序提示「内容可能含敏感信息，请修改后再试」。
- 接口异常（未开通权限、超频、网络）时放行并在云函数日志里记一条 `msgSecCheck 调用失败`，部署后看一眼日志确认没有持续报错。
- 本地模式不送检（数据只在手机本地，不会给别人看到）。
- 物品照片和头像暂未做图片检测，照片只在家庭空间成员之间可见。

---

## 5. 微信公众平台隐私与审核检查

1. 小程序后台 **「设置 → 基本设置 → 服务内容声明 → 用户隐私保护指引」** 中声明：
   - **摄像头**：用于扫描商品条形码录入、拍摄物品照片和包装日期
   - **选中的照片或视频信息 / 相册**：用于上传物品实物照片与设置个人头像
   - **剪贴板**：用于复制家庭空间邀请码与导出本机数据备份
   - **头像、昵称**：用于在家庭空间里展示成员身份
2. 前端已在 `miniprogram/app.json` 开启 `"__usePrivacyCheck__": true` 并接入 `<privacy-popup />` 授权弹窗。
3. 在 **「开发管理 → 接口设置」** 确认 `wx.chooseMedia`、`wx.scanCode` 等接口权限已开启，再上传体验版真机测试并提交审核。
