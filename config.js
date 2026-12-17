/**
 * config.js —— 前端設定（唯一需要你修改的地方）
 * GAS_URL：Apps Script「網頁應用程式」部署後的 /exec 網址。
 * 注意：這裡只放公開網址，不要放任何金鑰（金鑰只在 GAS 指令碼屬性）。
 */
window.APP_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbwjX0LSbDJ_Qw9bo2x9dTZvq0TjQwc9_hbs_zOx1HObnElMlcGyTEAcaOvw1vhFPlxI6g/exec',
  MAP_CENTER: [25.033, 121.5654],   // 預設地圖中心（台北）
  MAP_ZOOM: 12,
  FETCH_TIMEOUT_MS: 40000           // 呼叫 GAS 的逾時（毫秒）
};
