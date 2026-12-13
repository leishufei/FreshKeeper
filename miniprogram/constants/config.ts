/**
 * 全局环境与订阅消息配置
 * 部署前在本机填写你在微信云开发和公众平台申请的真实 ID，不要提交真实值
 */
export const CLOUD_ENV_ID = '';

export const SUBSCRIBE_TEMPLATE_ID = '';

/** 默认每日微信提醒整点小时（北京时间 08:00） */
export const DEFAULT_REMIND_HOUR = 8;

/** 触发自动续订提醒的配额阈值 */
export const LOW_QUOTA_THRESHOLD = 5;

/**
 * 录入页「拍日期」开关（调用云函数 ocrDate → 微信通用印刷体识别）。
 * 该接口要求小程序已完成微信认证，免费额度 100 次/天；未认证前保持 false，入口不显示，避免审核时点了没反应。
 */
export const ENABLE_OCR = false;
