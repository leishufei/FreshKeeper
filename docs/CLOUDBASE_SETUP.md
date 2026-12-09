# 微信云开发（CloudBase）部署与配置清单

本文档用于将 **鲜期管家 FreshKeeper** 从本地模式切换到微信云开发生产模式。

---

## 1. 基础配置

1. 在 [project.config.json](../project.config.json) 中将 `"appid"` 替换为你的微信小程序真实 AppID。
2. 在微信开发者工具中开通「云开发」，创建或选择一个环境，复制环境 ID。
3. 在 [miniprogram/constants/config.ts](../miniprogram/constants/config.ts) 填入：
   - `CLOUD_ENV_ID`：云开发环境 ID
   - `SUBSCRIBE_TEMPLATE_ID`：微信公众平台申请的一次性订阅消息模板 ID

---

## 2. 云数据库集合与索引

请在云开发控制台 -> **数据库** 创建以下 **6 个集合** 并按表配置索引：

### 2.1 `users`
- 唯一索引：`idx_openid_unique` -> `openid (ASC)`（唯一）
- 复合索引：`idx_remind_query` -> `remindConfig.enabled (ASC)`, `remindConfig.remindHour (ASC)`, `lastNotifiedDate (ASC)`

### 2.2 `spaces`
- 普通索引：`idx_member_openids` -> `memberOpenids (ASC)`
- 普通索引：`idx_invite_code` -> `inviteCode (ASC)`

### 2.3 `items`
- 复合索引：`idx_space_status_expire` -> `spaceId (ASC)`, `status (ASC)`, `effectiveExpireTimestamp (ASC)`
- 复合索引：`idx_status_remind` -> `status (ASC)`, `nextRemindTimestamp (ASC)`

### 2.4 `barcode_cache`
- 唯一索引：`idx_barcode_unique` -> `barcode (ASC)`（唯一）

### 2.5 `shopping_list`
- 复合索引：`idx_space_checked_created` -> `spaceId (ASC)`, `checked (ASC)`, `createdAt (DESC)`

### 2.6 `notification_logs`
- 复合索引：`idx_openid_sent` -> `openid (ASC)`, `sentAt (DESC)`

### 建议数据库安全规则（客户端直连关闭，全部经云函数鉴权读写）

所有 6 个集合均建议设置为 **「仅创建者及管理员不可直接客户端读写 / 仅云函数访问」**（`"read": false, "write": false`），全部数据读写均已通过 `userCenter`、`spaceManager`、`itemManager`、`barcodeLookup`、`reminderCron` 五个云函数完成 OpenID 成员校验。

---

## 3. 云函数部署与环境变量

在微信开发者工具中依次右键 `cloudfunctions/` 下以下 5 个目录，选择 **「上传并部署：云端安装依赖」**：

1. `userCenter`
2. `spaceManager`
3. `itemManager`
4. `barcodeLookup`
5. `reminderCron`

### 3.1 `reminderCron` 定时触发器与环境变量
- 右键 `cloudfunctions/reminderCron/config.json` -> **「上传触发器」**，确认 7 位 Cron 为 `0 0 * * * * *` 且包含 `"openapi": ["subscribeMessage.send"]`。
- 在云开发控制台 -> 云函数 -> `reminderCron` -> 函数配置 -> 环境变量中添加：
  - `SUBSCRIBE_TEMPLATE_ID`（必填，与前端一致）
  - `SUB_KEY_ITEM`（默认 `thing1`）
  - `SUB_KEY_DATE`（默认 `date2`）
  - `SUB_KEY_SUMMARY`（默认 `thing3`）
  - `SUB_KEY_LOCATION`（默认 `thing4`）

### 3.2 `barcodeLookup` 可选环境变量
- `BARCODE_API_URL`：可选外部 HTTPS 条码查询接口（未命中 `barcode_cache` 时兜底请求并回写缓存）。

---

## 4. 微信公众平台隐私与审核检查

1. 在小程序后台 **「设置 -> 基本设置 -> 服务内容声明 -> 用户隐私保护指引」** 中补充声明：
   - **摄像头**：用于扫描商品条形码录入及拍摄物品照片
   - **选中的照片或视频信息 / 相册**：用于上传物品实物照片与设置个人头像
   - **剪贴板**：用于复制家庭空间邀请码与导出本地台账 JSON 备份
2. 前端已在 `miniprogram/app.json` 开启 `"__usePrivacyCheck__": true` 并接入 `<privacy-popup />` 授权弹窗。
3. 在 **「开发管理 -> 接口设置」** 确认 `wx.chooseMedia`、`wx.scanCode` 等接口权限已正常开启后提交真机测试与审核。
