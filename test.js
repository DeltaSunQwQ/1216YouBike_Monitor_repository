/**
 * test.js —— 前端手動測試（在瀏覽器 F12 → Console 執行；正式上線可刪除）
 *   YouBikeTest.offline()    離線測試（外掛按鈕與地圖點位），不耗 ORS
 *   YouBikeTest.live()       實機測試：呼叫 GAS 一次 route（耗 ORS 1 次）
 *   YouBikeTest.offline4c()  【4c】離線測試：狀態分類、300ms 停留、快取、視野內才畫（假資料，不連網）
 *   YouBikeTest.live4c()     【4c】實機測試：連 GAS 讀 stations / history（不耗 ORS）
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
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function until(fn, timeoutMs) {
    var t0 = Date.now();
    return new Promise(function (resolve) {
      (function poll() {
        if (fn()) return resolve(true);
        if (Date.now() - t0 > timeoutMs) return resolve(false);
        setTimeout(poll, 300);
      })();
    });
  }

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

  // ====================== 4c 測試 ======================

  function fakeStation(sno, lat, lng, rent, ret, act) {
    var total = 20;
    return { sno: sno, sna: 'YouBike2.0_測試' + sno, lat: lat, lng: lng, total: total, rent: rent, ret: ret,
             off: act === 1 ? Math.max(0, total - rent - ret) : total, act: act, time: '2026-12-17 10:00:00' };
  }

  /**
   * 【4c 離線測試】不連網、不耗任何額度（回傳 Promise<boolean>）
   * 預期：全部 PASS，最後印出「全部通過」。
   *  A 狀態分類優先序（暫停 > 無車 > 滿載 > 正常）
   *  B 快速掃過 8 站（每站 100ms）→ 0 次請求；停下 450ms 後恰 1 次（最後一站）；
   *    同站快取內不重送；點擊（select）立刻送出且同站不重複；區域在 history 回來後才顯示
   *  C 視野內才畫：視野內 2 站（綠、橘）；移到高雄後只剩 1 站；destroy 後圖例消失
   */
  function offline4c() {
    var ok = true, SL = window.StationsLayer, app = window.YouBikeApp;

    // --- A ---
    var C = SL.classify;
    ok = check('A1 停用站（即使有車）→ off', C({ act: 0, rent: 5, ret: 5 }).key, 'off') && ok;
    ok = check('A2 停用且 0/0 → off（優先於橘）', C({ act: 0, rent: 0, ret: 0 }).key, 'off') && ok;
    ok = check('A3 營運 rent=0 ret=0 → nobike（橘優先於紅）', C({ act: 1, rent: 0, ret: 0 }).key, 'nobike') && ok;
    ok = check('A4 營運 rent=0 → nobike', C({ act: 1, rent: 0, ret: 9 }).key, 'nobike') && ok;
    ok = check('A5 營運 ret=0 → full', C({ act: 1, rent: 3, ret: 0 }).key, 'full') && ok;
    ok = check('A6 營運正常 → ok', C({ act: 1, rent: 3, ret: 4 }).key, 'ok') && ok;
    ok = check('A7 顏色 灰/橘/紅/綠',
      [SL.STATUS.OFF.color, SL.STATUS.NOBIKE.color, SL.STATUS.FULL.color, SL.STATUS.OK.color],
      ['#9e9e9e', '#f57c00', '#d93025', '#2e9d4f']) && ok;

    // --- B ---
    var calls = [];
    var fakeReq = function (body) {
      calls.push(body);
      return Promise.resolve({
        ok: true, sno: body.sno, sna: '測試站', city: '台北市', sarea: '大安區', total: 20,
        date: '2026-12-17', isToday: true, note: '',
        points: [
          { hhmm: '0005', time: '00:05', rent: 5, ret: 15, act: 1, off: 0 },
          { hhmm: '0100', time: '01:00', rent: 0, ret: 20, act: 1, off: 0 },
          { hhmm: '0300', time: '03:00', rent: 8, ret: 12, act: 1, off: 0 }
        ]
      });
    };
    var host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-9999px;top:0;width:320px';
    document.body.appendChild(host);
    var chart = new window.StationChart(host, { request: fakeReq, dwellMs: 300, cacheMs: 60000 });
    var mk = function (i) { return fakeStation('T' + i, 25.03, 121.56, 5, 15, 1); };

    var step = Promise.resolve();
    for (var i = 1; i <= 8; i++) {
      (function (n) { step = step.then(function () { chart.preview(mk(n)); return wait(100); }); })(i);
    }
    return step.then(function () {
      ok = check('B1 快速掃過 8 站：0 次請求', calls.length, 0) && ok;
      return wait(450);
    }).then(function () {
      ok = check('B2 停留後只請求最後一站 1 次', [calls.length, calls[0] && calls[0].sno], [1, 'T8']) && ok;
      chart.preview(mk(8));
      ok = check('B3 同站 1 分鐘內重新移入：不重送', calls.length, 1) && ok;
      chart.select(mk(9));
      ok = check('B4 點擊 T9：立刻送出', calls.length, 2) && ok;
      chart.select(mk(9));
      ok = check('B5 同站重複點擊：不重複請求', calls.length, 2) && ok;
      return wait(80);
    }).then(function () {
      ok = check('B6 history 回來後顯示區域', host.querySelector('.sc-area').textContent, '台北市 大安區') && ok;
      ok = check('B7 requestCount', chart.requestCount, 2) && ok;
      chart.destroy();
      ok = check('B8 destroy 後側板清空', host.innerHTML, '') && ok;
      document.body.removeChild(host);

      // --- C ---
      app.clearAll();
      app.map.setView([25.033, 121.5654], 14, { animate: false });
      var data = { ok: true, count: 3, dataAt: '2026-12-17 10:00:00', stations: [
        fakeStation('C1', 25.033, 121.5654, 6, 14, 1),      // 視野內：綠
        fakeStation('C2', 22.6273, 120.3014, 6, 14, 1),     // 高雄：視野外
        fakeStation('C3', 25.0335, 121.5660, 0, 20, 1)      // 視野內：橘
      ] };
      var layer = new SL(app.map, { request: function () { return Promise.resolve(data); }, refreshMs: 3600000 });
      layer.start();
      return wait(150).then(function () {
        ok = check('C1 視野內站數', layer.visibleCount(), 2) && ok;
        ok = check('C2 視野內標記顏色（綠、橘）', [layer.markerColor('C1'), layer.markerColor('C3')], ['#2e9d4f', '#f57c00']) && ok;
        ok = check('C3 視野外不建立標記', layer.markerColor('C2'), null) && ok;
        ok = check('C4 圖例存在', !!document.querySelector('.sl-legend'), true) && ok;
        app.map.setView([22.6273, 120.3014], 14, { animate: false });
        return wait(150);
      }).then(function () {
        ok = check('C5 移到高雄：只剩 1 站', [layer.visibleCount(), layer.markerColor('C2')], [1, '#2e9d4f']) && ok;
        layer.destroy();
        ok = check('C6 destroy 後圖例消失', document.querySelector('.sl-legend'), null) && ok;
        app.map.setView([25.033, 121.5654], 12, { animate: false });
        console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
        return ok;
      });
    });
  }

  /**
   * 【4c 實機測試】連 GAS（stations、history；不耗 ORS）
   * 流程：開啟「站點資訊查詢」→ 等站點載入 → 隨機取視野內 3 站，印出顏色與數字 → 快速掃過 10 站檢查請求數。
   * 預期：
   *  - 每站一行：站名、狀態（顏色）、可借／可還／停用／總車格／資料時間，供你與官網比對
   *  - 掃過 10 站後新增請求數 <= 1（只有最後停留的那站才可能請求）
   *  - 全部 PASS
   */
  function live4c() {
    var app = window.YouBikeApp, p = app.plugin, ok = true;
    app.clearAll();
    if (p.isOpen('stations')) p.close('stations');
    app.map.setView([25.033, 121.5654], 15, { animate: false });
    p.open('stations');
    var ui = p.stationUi;
    if (!ui) { console.log('FAIL 站點功能未啟動（請看面板訊息）'); return Promise.resolve(false); }

    return until(function () { return ui.layer.visibleCount() > 0; }, 30000).then(function (loaded) {
      ok = check('站點已載入並有視野內站點', loaded, true) && ok;
      if (!loaded) return false;
      var vis = ui.layer.getVisibleStations().slice();
      vis.sort(function () { return Math.random() - 0.5; });
      var picks = vis.slice(0, 3);
      var seq = Promise.resolve();
      picks.forEach(function (st) {
        seq = seq.then(function () {
          ui.layer.setSelected(st.sno);
          ui.chart.select(st);
          return until(function () { return ui.chart.isLoaded(st.sno); }, 15000).then(function (got) {
            var s = window.StationsLayer.classify(st);
            console.log('【' + st.sno + '】' + st.sna + '｜狀態：' + s.label + '（' + s.color + '，圖層顏色 ' +
              ui.layer.markerColor(st.sno) + '）｜可借 ' + st.rent + '｜可還 ' + st.ret + '｜停用 ' + st.off +
              '｜總車格 ' + st.total + '｜資料時間 ' + st.time);
            ok = check('  history 已載入 ' + st.sno, got, true) && ok;
            if (got) {
              var d = ui.chart.getCached(st.sno);
              console.log('  區域：' + d.city + ' ' + d.sarea + '｜今日紀錄 ' + d.points.length + ' 筆｜isToday=' + d.isToday);
            }
          });
        });
      });
      return seq.then(function () {
        var before = ui.chart.requestCount;
        var others = vis.slice(3, 13);
        var s2 = Promise.resolve();
        others.forEach(function (st) { s2 = s2.then(function () { ui.chart.preview(st); return wait(80); }); });
        return s2.then(function () { return wait(100); }).then(function () {
          ok = check('快速掃過 ' + others.length + ' 站：期間新增請求 <= 1',
            ui.chart.requestCount - before <= 1, true) && ok;
          ui.chart.cancelPending();
          return true;
        });
      });
    }).then(function () {
      p.close('stations');
      ok = check('關閉後圖例與圖層移除', [document.querySelector('.sl-legend'), p.stationUi], [null, null]) && ok;
      console.log(ok ? '全部通過（請把上面幾行與官網逐站比對）' : '有項目失敗，請看上方 FAIL');
      return ok;
    });
  }

  window.YouBikeTest = { offline: offline, live: live, offline4c: offline4c, live4c: live4c };
})();
