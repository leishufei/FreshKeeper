/**
 * 本地持久化图片：将临时路径转存到小程序用户目录，避免冷启动后临时文件失效
 */
export function persistLocalImage(tempFilePath: string): Promise<string> {
  return new Promise((resolve) => {
    if (!tempFilePath || typeof wx === 'undefined' || typeof wx.getFileSystemManager !== 'function') {
      resolve(tempFilePath);
      return;
    }
    try {
      const fs = wx.getFileSystemManager();
      if (!fs || typeof fs.saveFile !== 'function') {
        resolve(tempFilePath);
        return;
      }
      fs.saveFile({
        tempFilePath,
        success: (res) => {
          resolve(res.savedFilePath || tempFilePath);
        },
        fail: () => {
          resolve(tempFilePath);
        },
      });
    } catch {
      resolve(tempFilePath);
    }
  });
}

/**
 * 安全清理不再使用的云存储文件（仅当 fileId 以 cloud:// 开头时执行）
 */
export async function deleteCloudFileSafe(fileId?: string | null): Promise<void> {
  if (!fileId || !fileId.startsWith('cloud://')) {
    return;
  }
  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.deleteFile !== 'function') {
    return;
  }
  try {
    await wx.cloud.deleteFile({ fileList: [fileId] });
  } catch (err) {
    console.warn('清理云存储文件失败（可忽略）:', err);
  }
}
