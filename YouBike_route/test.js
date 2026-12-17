/**
 * test.js —— 前端手動測試（在瀏覽器 F12 → Console 執行；正式上線可刪除）
 *   YouBikeTest.offline()  離線測試，不呼叫 GAS、不耗 ORS
 *   YouBikeTest.live()     實機測試，呼叫 GAS 一次 route（耗 ORS 1 次；6 小時內相同起終點命中快取）
 */
(function () {
  'use strict';

  function check(name, actual, expected) {
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '｜實際=' + JSON.stringify(actual) + '｜預期=' + JSON.stringify(expected)));
    return ok;
  }

  function btn(key) { return document.querySelector('.yb-btn[data-key="' + key + '"]'); }
  function panelHidden(key) { return document.querySelector('.yb-panel[data-panel="' + key + '"]').hidden; }

  /**
   * 預期：全部 PASS，最後印出「全部通過」。
   * 涵蓋：初始按鈕狀態、台灣範圍外座標被擋、交換起終點、
   *       以假事件驗證「路徑推薦」啟用／可開關／路線清除時自動收合、兩顆按鈕互不影響。
   */
  function offline() {
    var app = window.YouBikeApp, ok = true;
    app.clearAll();

    ok = check('初始：規劃路線按鈕停用', document.getElementById('plan-btn').disabled, true) && ok;
    ok = check('初始：路徑推薦停用', btn('recommend').disabled, true) && ok;
    ok = check('沒有路線時 open(recommend) 失敗', app.plugin.open('recommend'), false) && ok;

    ok = check('台灣範圍外座標被擋', app.setPoint('origin', { lat: 121.5, lng: 25.0 }), false) && ok;
    ok = check('擋下後沒有起點', app.getPoints().origin, null) && ok;

    var A = { lat: 25.0478, lng: 121.5170 }, B = { lat: 25.0173, lng: 121.5397 };
    app.setPoint('origin', A);
    ok = check('只有起點：規劃路線仍停用', document.getElementById('plan-btn').disabled, true) && ok;
    app.setPoint('dest', B);
    ok = check('起終點齊全：規劃路線可按', document.getElementById('plan-btn').disabled, false) && ok;

    app.swap();
    var p = app.getPoints();
    ok = check('交換後起點 = 原終點', [p.origin.lat, p.origin.lng], [B.lat, B.lng]) && ok;
    ok = check('交換後終點 = 原起點', [p.dest.lat, p.dest.lng], [A.lat, A.lng]) && ok;

    // 以假事件模擬「路線已產生」
    var fake = { origin: A, dest: B, speedRatio: 1, coords: [[25.0478, 121.517], [25.0173, 121.5397]],
                 km: 4.5, apiMinutes: 18, personalMinutes: 18 };
    app.map.fire('youbike:routecreated', { route: fake });
    ok = check('有路線：路徑推薦可按', btn('recommend').disabled, false) && ok;

    btn('recommend').click();
    ok = check('點擊後路徑推薦展開', [app.plugin.isOpen('recommend'), panelHidden('recommend')], [true, false]) && ok;
    btn('stations').click();
    ok = check('兩顆按鈕可同時開', [app.plugin.isOpen('stations'), app.plugin.isOpen('recommend')], [true, true]) && ok;
    btn('stations').click();
    ok = check('關掉站點查詢不影響路徑推薦', [app.plugin.isOpen('stations'), app.plugin.isOpen('recommend')], [false, true]) && ok;

    app.map.fire('youbike:routecleared');
    ok = check('路線清除：路徑推薦停用', btn('recommend').disabled, true) && ok;
    ok = check('路線清除：路徑推薦自動收合', [app.plugin.isOpen('recommend'), panelHidden('recommend')], [false, true]) && ok;

    app.clearAll();
    console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
    return ok;
  }

  /**
   * 預期：台北車站 → 台大，約 4–5 公里；回傳 true；
   *       畫面出現藍色路線並縮放到路線範圍；側板顯示距離與個人耗時；
   *       「路徑推薦」按鈕變成可按；Console 全部 PASS。
   */
  function live() {
    var app = window.YouBikeApp;
    app.clearAll();
    app.setPoint('origin', { lat: 25.0478, lng: 121.5170 });
    app.setPoint('dest', { lat: 25.0173, lng: 121.5397 });
    return app.plan().then(function (success) {
      var r = app.getRoute(), ok = true;
      ok = check('規劃成功', success, true) && ok;
      if (r) {
        ok = check('距離約 3–6 公里', r.km >= 3 && r.km <= 6, true) && ok;
        ok = check('coords 為 [緯度, 經度]', r.coords[0][0] > 24 && r.coords[0][0] < 26 && r.coords[0][1] > 120, true) && ok;
        ok = check('比值 1.0：個人耗時 = API 耗時', r.personalMinutes, r.apiMinutes) && ok;
      }
      ok = check('路徑推薦已啟用', btn('recommend').disabled, false) && ok;
      console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
      return ok;
    });
  }

  window.YouBikeTest = { offline: offline, live: live };
})();
