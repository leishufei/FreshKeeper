import { CLOUD_ENV_ID } from './constants/config';

/** 新版本下载好后提示重启；用户点「稍后」就等下次冷启动自动生效 */
function checkForUpdate(): void {
  if (!wx.canIUse('getUpdateManager')) return;
  const manager = wx.getUpdateManager();
  manager.onUpdateReady(() => {
    wx.showModal({
      title: '发现新版本',
      content: '新版本已准备好，重启后即可使用',
      confirmText: '重启',
      cancelText: '稍后',
      success: (res) => {
        if (res.confirm) manager.applyUpdate();
      },
    });
  });
  manager.onUpdateFailed(() => {
    console.warn('新版本下载失败，下次启动再试');
  });
}

App<IAppOption>({
  globalData: {
    envId: CLOUD_ENV_ID,
    openid: '',
    currentSpaceId: '',
  },

  onLaunch() {
    if (wx.cloud && CLOUD_ENV_ID) {
      wx.cloud.init({
        env: CLOUD_ENV_ID,
        traceUser: true,
      });
    }
    checkForUpdate();
  },
});
