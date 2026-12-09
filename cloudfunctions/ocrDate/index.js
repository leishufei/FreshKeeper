const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

function ok(data) {
  return { code: 0, message: 'ok', data };
}

function fail(message) {
  return { code: -1, message, data: null };
}

/**
 * 只处理小程序端上传到 ocr/ 临时目录的图片。
 * 识别后会删除这张图，若不限制路径，别人传入任意 fileID 就能借云函数的管理员权限删掉别人的文件。
 */
function isOcrTempFile(fileID) {
  return /^cloud:\/\/[^/]+\/ocr\/[A-Za-z0-9_.-]+$/.test(fileID);
}

/**
 * 拍照识别日期：
 * 小程序先把照片上传到云存储，再把 fileID 传进来。
 * 这里调用微信通用印刷体识别（ocr.printedText），只返回识别出的文字行；
 * 日期的解析放在小程序端（utils/date-parse.ts），便于本地测试和统一规则。
 * 识别完成后删除临时图片，不保留用户照片。
 */
exports.main = async (event) => {
  const { action, payload = {} } = event || {};
  if (action !== 'recognize') return fail('未知操作');
  const fileID = String(payload.fileID || '');
  if (!fileID) return fail('缺少图片');
  if (!isOcrTempFile(fileID)) return fail('图片路径无效');

  try {
    const urlRes = await cloud.getTempFileURL({ fileList: [fileID] });
    const imgUrl = urlRes.fileList && urlRes.fileList[0] && urlRes.fileList[0].tempFileURL;
    if (!imgUrl) return fail('图片读取失败');

    const res = await cloud.openapi.ocr.printedText({ type: 'photo', imgUrl });
    const lines = Array.isArray(res.items) ? res.items.map((it) => String(it.text || '')) : [];
    return ok({ lines, text: lines.join('\n') });
  } catch (err) {
    console.error('ocrDate error:', err);
    return fail(err && err.errCode ? `识别失败（${err.errCode}）` : '识别失败，请手动输入');
  } finally {
    cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
  }
};

exports._helpers = { isOcrTempFile };
