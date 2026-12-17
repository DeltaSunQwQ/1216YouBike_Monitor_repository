/**
 * test.js —— 前端手動測試（在瀏覽器 F12 → Console 執行；正式上線可刪除）
 *   YouBikeTest.offline()    離線測試（外掛按鈕與地圖點位），不耗 ORS
 *   YouBikeTest.live()       實機測試：呼叫 GAS 一次 route（耗 ORS 1 次）
 *   YouBikeTest.offline4c()  【4c】離線測試：狀態分類、300ms 停留、快取、視野內才畫（假資料，不連網）
 *   YouBikeTest.live4c()     【4c】實機測試：連 GAS 讀 stations / history（不耗 ORS）
 *   YouBikeTest.offline4d()  【4d】離線測試：價格分頁、表格、折線圖、地圖繪製、快取、錯誤訊息（假資料，不連網）
 *   YouBikeTest.live4d()     【4d】實機測試：連 GAS 呼叫 plan 與 segment（耗 ORS，見函式說明）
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
   * （4d 起：開啟「路徑推薦」會呼叫 plan，所以這裡先把請求換成假資料，確保不耗 ORS）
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

    var savedOverride = app.plugin.requestOverride;                       // 4d：假請求，不連網
    app.plugin.requestOverride = function () {
      return Promise.resolve({ ok: true, plans: [], directs: [], meta: { note: '離線測試' } });
    };
    btn('recommend').click();
    ok = check('點擊後路徑推薦展開', [app.plugin.isOpen('recommend'), panelHidden('recommend')], [true, false]) && ok;
    btn('stations').click();
    ok = check('兩顆按鈕可同時開', [app.plugin.isOpen('stations'), app.plugin.isOpen('recommend')], [true, true]) && ok;
    btn('stations').click();
    ok = check('關掉站點查詢不影響路徑推薦', [app.plugin.isOpen('stations'), app.plugin.isOpen('recommend')], [false, true]) && ok;

    app.map.fire('youbike:routecleared');
    ok = check('路線清除：路徑推薦停用', btn('recommend').disabled, true) && ok;
    ok = check('路線清除：路徑推薦自動收合', [app.plugin.isOpen('recommend'), panelHidden('recommend')], [false, true]) && ok;
    app.plugin.requestOverride = savedOverride;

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

  // ====================== 4d 測試 ======================

  /** 從 'hsl(210, 78%, 42%)' 取出亮度數字 */
  function lightnessOf(c) { var m = /(\d+)%\)\s*$/.exec(c); return m ? Number(m[1]) : NaN; }

  /**
   * 【4d 離線測試】不連網、不耗任何額度（回傳 Promise<boolean>）
   * 預期：全部 PASS，最後印出「全部通過」。
   *  A 載入與畫面：載入中訊息、「路線推薦」按鈕算完才出現、價格分頁 [0,10,20]、
   *    表格列數、直達參考、資料時間、越貴顏色越深、折線圖兩種模式（需 Chart.js）
   *  B 選取方案：標記數／步行虛線數／各段實線數正確；同一段不重複請求（快取）；
   *    點別的價格的方案會自動切分頁；點直達參考不切分頁
   *  C destroy：側板清空、地圖圖層移除
   *  D 前端快取：同一組起終點不重複呼叫 plan
   *  E 無方案與錯誤訊息（含限流訊息）
   *  F 與外掛整合：開啟／清除路線時的掛載與移除、「路線推薦」按鈕事件
   */
  function offline4d() {
    var ok = true, app = window.YouBikeApp, PP = window.PlansPanel, PC = window.PlansChart;
    app.clearAll();
    PP.clearCache();

    var route = { origin: { lat: 25.0478, lng: 121.5170 }, dest: { lat: 25.0173, lng: 121.5397 },
                  speedRatio: 1, coords: [], km: 4.5, apiMinutes: 18, personalMinutes: 18 };
    var S = {
      S1: { sno: 'S1', sna: 'YouBike2.0_甲站', lat: 25.0450, lng: 121.5180 },
      S2: { sno: 'S2', sna: 'YouBike2.0_乙站', lat: 25.0350, lng: 121.5250 },
      S2b: { sno: 'S2b', sna: 'YouBike2.0_乙旁站', lat: 25.0352, lng: 121.5252 },
      S3: { sno: 'S3', sna: 'YouBike2.0_丙站', lat: 25.0250, lng: 121.5320 }
    };
    function st(k, role) { return Object.assign({}, S[k], { role: role }); }
    function mkPlan(id, price, minutes, km, swaps, swapType, keys, points) {
      var stations = [], segments = [];
      for (var i = 0; i < keys.length; i += 2) {
        stations.push(st(keys[i], 'borrow'), st(keys[i + 1], 'return'));
        segments.push({ from: keys[i], to: keys[i + 1], apiSec: 600, minutes: 10, fee: 0 });
      }
      return { id: id, price: price, minutes: minutes, km: km, swaps: swaps, swapType: swapType,
               stations: stations, points: points, category: swaps ? 'split' : 'direct',
               isFreePlan: price === 0, segments: segments };
    }
    var plans = [
      mkPlan('P0-1', 0, 40, 5.2, 1, 'SAME_STATION', ['S1', 'S2', 'S2', 'S3'], [[0, 0], [2, 0], [14, 2.5], [25, 2.5], [37, 5], [40, 5.2]]),
      mkPlan('P0-2', 0, 41.5, 5.1, 1, 'NEARBY_STATION', ['S1', 'S2', 'S2b', 'S3'], [[0, 0], [2, 0], [14, 2.5], [17, 2.6], [39, 5], [41.5, 5.1]]),
      mkPlan('P10-1', 10, 33, 5.1, 0, 'NONE', ['S1', 'S3'], [[0, 0], [1, 0], [32, 5], [33, 5.1]]),
      mkPlan('P20-1', 20, 30, 5.0, 0, 'NONE', ['S1', 'S3'], [[0, 0], [1, 0], [29, 5], [30, 5]])
    ];
    var directs = [mkPlan('DIRECT', 10, 33, 5.1, 0, 'NONE', ['S1', 'S3'], [[0, 0], [1, 0], [32, 5], [33, 5.1]])];

    var calls = { plan: 0, segment: 0 };
    var fakeReq = function (body) {
      if (body.action === 'plan') {
        calls.plan++;
        return new Promise(function (resolve) {
          setTimeout(function () {
            resolve({ ok: true, plans: plans, directs: directs,
                      meta: { dataAt: '2026-12-17 10:00:00', candidates: 12, cached: false, note: '' } });
          }, 80);
        });
      }
      if (body.action === 'segment') {
        calls.segment++;
        return Promise.resolve({ ok: true, coords: [[body.from.lat, body.from.lng], [body.to.lat, body.to.lng]],
                                 km: 1.2, apiMinutes: 6 });
      }
      return Promise.resolve({ ok: false, error: 'unknown action' });
    };

    var host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-9999px;top:0;width:320px';
    document.body.appendChild(host);
    var panel = new PP(host, app.map, { request: fakeReq, route: route });
    var loadP = panel.load();
    var q = function (sel) { return Array.prototype.slice.call(host.querySelectorAll(sel)); };
    var di = function () { var d = panel.getDrawnInfo(); return [d.markers, d.walks, d.segs, d.segFail]; };

    // --- A：載入中 ---
    ok = check('A0 載入中顯示訊息', [/正在計算/.test(panel.getStatus().text), host.querySelector('.pp-result').hidden], [true, true]) && ok;

    return loadP.then(function () {
      ok = check('A1 價格分頁', q('.pp-tab').map(function (t) { return t.getAttribute('data-price'); }), ['0', '10', '20']) && ok;
      ok = check('A2 預設 0 元：兩列', q('.pp-main .pp-table tbody tr').length, 2) && ok;
      ok = check('A3 「路線推薦」按鈕算完後才出現', host.querySelector('.pp-recommend').hidden, false) && ok;
      ok = check('A4 直達參考 1 列', q('.pp-directs tbody tr').length, 1) && ok;
      ok = check('A5 顯示資料時間', host.querySelector('.pp-meta').textContent.indexOf('2026-12-17 10:00:00') >= 0, true) && ok;
      var col = PC.priceColors([0, 10, 20]);
      ok = check('A6 越貴顏色越深', lightnessOf(col[0]) > lightnessOf(col[10]) && lightnessOf(col[10]) > lightnessOf(col[20]), true) && ok;
      ok = check('A7 預設模式：各價格最快', panel.chart.getVisibleIds(), ['P0-1', 'P10-1', 'P20-1']) && ok;
      if (window.Chart) ok = check('A8 折線數 = 3', panel.chart.getDatasetCount(), 3) && ok;
      ok = check('A9 切到 10 元：一列', [panel.setPrice(10), q('.pp-main .pp-table tbody tr').length], [true, 1]) && ok;
      panel.chart.setMode('price');
      ok = check('A10 「目前價格全部」：10 元', panel.chart.getVisibleIds(), ['P10-1']) && ok;
      panel.setPrice(0);
      ok = check('A11 「目前價格全部」：0 元', panel.chart.getVisibleIds(), ['P0-1', 'P0-2']) && ok;
      panel.chart.setMode('best');

      // --- B：選取方案 ---
      panel.select('P0-1');
      return wait(80);
    }).then(function () {
      ok = check('B1 P0-1：[標記,步行虛線,實線,失敗]（同站換車不畫步行）', di(), [4, 2, 2, 0]) && ok;
      ok = check('B2 P0-1：segment 請求 2 次', panel.segRequestCount, 2) && ok;
      panel.select('P0-1');
      return wait(80);
    }).then(function () {
      ok = check('B3 重複選同一方案：不再請求', [panel.segRequestCount, di()], [2, [4, 2, 2, 0]]) && ok;
      panel.select('P0-2');
      return wait(80);
    }).then(function () {
      ok = check('B4 P0-2（鄰站換車）：步行虛線 3 條', di(), [4, 3, 2, 0]) && ok;
      ok = check('B5 第一段已快取，只新增 1 次請求', panel.segRequestCount, 3) && ok;
      ok = check('B6 表格只有 P0-2 被標示選取', q('.pp-main .pp-sel').map(function (t) { return t.getAttribute('data-id'); }), ['P0-2']) && ok;
      if (window.Chart) ok = check('B7 選到非最快方案：補畫虛線（折線數 4）', panel.chart.getDatasetCount(), 4) && ok;
      panel.select('DIRECT');
      return wait(80);
    }).then(function () {
      ok = check('B8 直達參考：不切換分頁，畫 1 段', [panel.getCurrentPrice(), di()], [0, [2, 2, 1, 0]]) && ok;
      ok = check('B9 新增 1 次請求（甲→丙）', panel.segRequestCount, 4) && ok;
      panel.select('P20-1');
      return wait(80);
    }).then(function () {
      ok = check('B10 點 20 元方案：自動切到 20 元分頁', [panel.getCurrentPrice(), panel.getSelectedId()], [20, 'P20-1']) && ok;
      ok = check('B11 同一段（甲→丙）走快取：請求數不變', [panel.segRequestCount, di()], [4, [2, 2, 1, 0]]) && ok;
      ok = check('B12 詳情顯示各段', host.querySelectorAll('.pp-segs li').length, 1) && ok;

      // --- C：destroy ---
      panel.destroy();
      ok = check('C1 destroy 後側板清空、圖層移除', [host.innerHTML, app.map.hasLayer(panel.group)], ['', false]) && ok;
      document.body.removeChild(host);

      // --- D：前端快取 ---
      var host2 = document.createElement('div');
      host2.style.cssText = 'position:absolute;left:-9999px;top:0;width:320px';
      document.body.appendChild(host2);
      var panel2 = new PP(host2, app.map, { request: fakeReq, route: route });
      return panel2.load().then(function () {
        ok = check('D1 相同起終點 5 分鐘內不重複呼叫 plan', [calls.plan, host2.querySelectorAll('.pp-tab').length], [1, 3]) && ok;
        panel2.destroy();
        document.body.removeChild(host2);

        // --- E：無方案與錯誤 ---
        PP.clearCache();
        var h3 = document.createElement('div');
        document.body.appendChild(h3);
        var p3 = new PP(h3, app.map, { route: route, request: function () {
          return Promise.resolve({ ok: true, plans: [], directs: [], meta: { note: '起點或終點步行範圍內沒有可借／可還站點' } });
        } });
        return p3.load().then(function () {
          ok = check('E1 無方案：顯示後端說明，不顯示結果與按鈕',
            [p3.getStatus().text, h3.querySelector('.pp-result').hidden, h3.querySelector('.pp-recommend').hidden],
            ['起點或終點步行範圍內沒有可借／可還站點', true, true]) && ok;
          p3.destroy();
          PP.clearCache();
          var p4 = new PP(h3, app.map, { route: route, request: function () {
            return Promise.resolve({ ok: false, error: '目前查詢人數較多，請約 1 分鐘後再試', code: 'RATE_LIMIT' });
          } });
          return p4.load().then(function () {
            ok = check('E2 限流訊息顯示給使用者', [p4.getStatus().type, /1 分鐘/.test(p4.getStatus().text)], ['error', true]) && ok;
            ok = check('E3 錯誤時沒有「路線推薦」按鈕', h3.querySelector('.pp-recommend').hidden, true) && ok;
            p4.destroy();
            document.body.removeChild(h3);
          });
        });
      });
    }).then(function () {
      // --- F：與外掛整合 ---
      app.clearAll();
      PP.clearCache();
      var plug = app.plugin, got = null;
      var onRec = function (e) { got = e; };
      plug.requestOverride = fakeReq;
      app.map.fire('youbike:routecreated', { route: route });
      plug.open('recommend');
      return wait(400).then(function () {
        var scope = '.yb-panel[data-panel="recommend"] ';
        ok = check('F1 開啟後掛載並顯示 3 個價格分頁',
          [!!plug.recommendUi, document.querySelectorAll(scope + '.pp-tab').length], [true, 3]) && ok;
        app.map.on('youbike:recommendrequest', onRec);
        document.querySelector(scope + '.pp-recommend').click();
        app.map.off('youbike:recommendrequest', onRec);
        ok = check('F2 「路線推薦」發出事件並帶入方案', [!!got, got && got.plans.length], [true, 4]) && ok;
        var grp = plug.recommendUi.panel.group;
        app.map.fire('youbike:routecleared');
        ok = check('F3 路線清除：卸載、收合、圖層移除',
          [plug.recommendUi, plug.isOpen('recommend'), app.map.hasLayer(grp)], [null, false, false]) && ok;
        plug.requestOverride = null;
        app.clearAll();
        app.map.setView([25.033, 121.5654], 12, { animate: false });
        console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
        return ok;
      });
    });
  }

  /**
   * 【4d 實機測試】連 GAS（會耗 ORS：route 1 次、plan 3 次、每個新的 segment 1 次；
   *  相同起終點在後端快取期間內不再耗用）
   * 流程：台北車站 → 台大，規劃路線 → 開啟「路徑推薦」→ 等 plan 回來 → 印出所有方案 →
   *       選第一個方案，等各段畫完。
   * 預期：
   *  - 每個方案一行：編號、價格、耗時、公里、換車次數與方式、借還站，請與表格對照
   *  - 同一價格內耗時由小到大；0 元方案 isFreePlan 皆為 true；points 首點 [0,0]、末點公里 ≈ 方案公里
   *  - 選取後地圖出現借／還標記、虛線步行、彩色各段；實線段數 = 段數，失敗段數 = 0
   *  - 側板有價格分頁、表格、折線圖與「路線推薦」按鈕；全部 PASS
   *  （若出現限流訊息，等 1 分鐘再試）
   */
  function live4d() {
    var app = window.YouBikeApp, p = app.plugin, ok = true;
    app.clearAll();
    window.PlansPanel.clearCache();
    app.setPoint('origin', { lat: 25.0478, lng: 121.5170 });
    app.setPoint('dest', { lat: 25.0173, lng: 121.5397 });
    return app.plan().then(function (success) {
      ok = check('route 規劃成功', success, true) && ok;
      if (!success) return false;
      p.open('recommend');
      var ui = p.recommendUi;
      if (!ui) { console.log('FAIL 路徑推薦未啟動（請看面板訊息）'); return false; }
      var panel = ui.panel;
      return until(function () {
        return panel.isLoaded() || panel.getStatus().type === 'error' || panel.getStatus().type === 'warn';
      }, 60000).then(function () {
        if (!panel.isLoaded()) { console.log('plan 未成功：' + panel.getStatus().text); return false; }
        var plans = panel.getPlans();
        ok = check('有方案', plans.length > 0, true) && ok;
        plans.forEach(function (x) {
          console.log(x.id + '｜' + x.price + ' 元｜' + x.minutes + ' 分｜' + x.km + ' km｜換車 ' + x.swaps + ' ' + x.swapType + '｜' +
            x.stations.map(function (s) { return (s.role === 'borrow' ? '借 ' : '還 ') + s.sna.replace('YouBike2.0_', ''); }).join(' → '));
        });
        var sortedOk = plans.every(function (x, i, a) {
          return i === 0 || a[i - 1].price !== x.price || a[i - 1].minutes <= x.minutes;
        });
        ok = check('同一價格內耗時由小到大', sortedOk, true) && ok;
        ok = check('0 元方案皆為全程免費', plans.filter(function (x) { return x.price === 0; }).every(function (x) { return x.isFreePlan; }), true) && ok;
        ok = check('points 首點 [0,0]，末點公里 ≈ 方案公里', plans.every(function (x) {
          var f = x.points[0], l = x.points[x.points.length - 1];
          return f[0] === 0 && f[1] === 0 && Math.abs(l[1] - x.km) < 0.05;
        }), true) && ok;
        ok = check('「路線推薦」按鈕已出現', ui.host.querySelector('.pp-recommend').hidden, false) && ok;

        panel.select(plans[0].id);
        var legs = plans[0].stations.length / 2;
        return until(function () {
          var d = panel.getDrawnInfo();
          return d.segs + d.segFail >= legs;
        }, 40000).then(function (done) {
          var d = panel.getDrawnInfo();
          console.log('地圖繪製：' + JSON.stringify(d) + '｜segment 請求 ' + panel.segRequestCount + ' 次');
          ok = check('各段已畫完', done, true) && ok;
          ok = check('實線段數 = 段數、失敗 0', [d.segs, d.segFail], [legs, 0]) && ok;
          ok = check('借還標記數 = 站數', d.markers, plans[0].stations.length) && ok;
          console.log(ok ? '全部通過（請目視確認：虛線＝步行、彩色實線＝各段、借／還標記位置正確）' : '有項目失敗，請看上方 FAIL');
          return ok;
        });
      });
    });
  }

  window.YouBikeTest = {
    offline: offline, live: live, offline4c: offline4c, live4c: live4c,
    offline4d: offline4d, live4d: live4d
  };
})();
// ===================== 4e 圖表測試（貼在 test.js 最後）=====================
// 在瀏覽器 Console 執行：runChartTests()　全部離線，不呼叫 GAS／ORS。
// 假設：StationChart 的 options.request(body, signal) 回傳「解析後 history 物件」的 Promise，
//       與 station-chart.js 檔頭註解一致；若你原本的 4c 測試用的是別的假資料寫法，請沿用那個。

function tc4e_check_(name, actual, expected) {
  var ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '｜實際=' + JSON.stringify(actual) + '｜預期=' + JSON.stringify(expected)));
  return ok;
}

function tc4e_host_() {
  var d = document.createElement('div');
  d.style.cssText = 'position:absolute;left:-9999px;top:0;width:360px;';
  document.body.appendChild(d);
  return d;
}

function tc4e_wait_(cond, ms) {
  return new Promise(function (resolve) {
    var t0 = Date.now();
    (function poll() {
      if (cond() || Date.now() - t0 > (ms || 2000)) return resolve(cond());
      setTimeout(poll, 20);
    })();
  });
}

/**
 * 【測試 4e-1】站點圖表：階梯圖 ⇄ 柱狀圖切換
 * 假資料 3 筆：00:05（可借10/可還10）、01:00（可借0/可還20）、03:00（停用）；isToday=false。
 * 預期：全部 PASS —— 預設階梯圖（3 點）；切柱狀圖後為 3 組資料、13 格（00:00–03:15 之前）；
 *      第 1 格 x=7.5；第 5 格（01:00–01:15）可借 0／可還 20；第 13 格停止服務 20；
 *      切換過程 requestCount 仍為 1（不重新請求）；destroy 後容器清空。
 */
function tc4e_stationChartModes() {
  var host = tc4e_host_(), ok = true;
  var fake = {
    ok: true, sno: 'T1', sna: 'YouBike2.0_測試站', city: '臺北市', sarea: '中正區',
    total: 20, date: '2000-01-01', isToday: false, note: '',
    points: [
      { hhmm: '0005', time: '00:05', rent: 10, ret: 10, off: 0, act: 1 },
      { hhmm: '0100', time: '01:00', rent: 0, ret: 20, off: 0, act: 1 },
      { hhmm: '0300', time: '03:00', rent: 0, ret: 0, off: 20, act: 0 }
    ]
  };
  var st = { sno: 'T1', sna: 'YouBike2.0_測試站', total: 20, rent: 10, ret: 10, off: 0, act: 1, time: '00:05' };
  var sc = new StationChart(host, {
    dwellMs: 0,
    request: function () { return Promise.resolve(fake); }
  });
  sc.select(st);
  return tc4e_wait_(function () { return sc.getChartInfo().points > 0; }).then(function () {
    var a = sc.getChartInfo();
    ok = tc4e_check('預設為階梯圖', [a.mode, a.type, a.points], ['step', 'line', 3]) && ok;

    sc.setMode('bar');
    var b = sc.getChartInfo();
    ok = tc4e_check('柱狀圖：類型與資料組數', [b.mode, b.type, b.datasets], ['bar', 'bar', 3]) && ok;
    ok = tc4e_check('柱狀圖：格數', b.points, 13) && ok;
    var ds = sc.chart.data.datasets;
    ok = tc4e_check('第 1 格位置 x=7.5', ds[0].data[0].x, 7.5) && ok;
    ok = tc4e_check('01:00 格 可借／可還', [ds[0].data[4].y, ds[1].data[4].y], [0, 20]) && ok;
    ok = tc4e_check('03:00 格 停止服務', ds[2].data[12].y, 20) && ok;

    sc.setMode('step');
    ok = tc4e_check('切回階梯圖', [sc.getChartInfo().type, sc.getChartInfo().points], ['line', 3]) && ok;
    ok = tc4e_check('切換未重新請求', sc.requestCount, 1) && ok;

    sc.destroy();
    ok = tc4e_check('destroy 後容器清空', host.innerHTML, '') && ok;
    document.body.removeChild(host);
    console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
    return ok;
  });
}

/**
 * 【測試 4e-2】方案圖表：價格顏色、兩種模式、點線選取
 * 方案 A（10 元，20 分，折線 3 點）、B（20 元，15 分，2 點）。
 * 預期：全部 PASS —— 最快模式畫 A、B；10 元顏色比 20 元淺；線段中點命中 A；
 *      遠離線的空白處為 null；模擬點擊（沒點到資料點）會呼叫 onSelect('A')；
 *      「目前價格」模式選 20 元只畫 B，且選取 A 時補畫一條虛線（共 2 條）。
 */
function tc4e_plansChartHit() {
  var host = tc4e_host_(), ok = true, picked = [];
  var plans = [
    { id: 'A', price: 10, minutes: 20, km: 5, swaps: 1, points: [[0, 0], [10, 2], [20, 5]] },
    { id: 'B', price: 20, minutes: 15, km: 5, swaps: 0, points: [[0, 0], [15, 5]] }
  ];
  var pc = new PlansChart(host, { onSelect: function (id) { picked.push(id); } });
  pc.setPlans(plans);

  ok = tc4e_check('最快模式畫出的方案', pc.getVisibleIds(), ['A', 'B']) && ok;
  var L = function (c) { return Number(/(\d+)%\)$/.exec(c)[1]); };
  ok = tc4e_check('越貴顏色越深', L(pc.getColor(10)) > L(pc.getColor(20)), true) && ok;

  var mid = pc.getPixelFor(15, 3.5);                  // A 第二段（10,2）→（20,5）的中點
  ok = tc4e_check('線段中點命中 A', pc.hitTest(mid.x, mid.y), 'A') && ok;
  var blank = pc.getPixelFor(18, 0);
  ok = tc4e_check('空白處不命中', pc.hitTest(blank.x, blank.y), null) && ok;

  pc.chart.options.onClick({ x: mid.x, y: mid.y }, [], pc.chart);   // 模擬「沒點到資料點、點在線上」
  ok = tc4e_check('點線觸發 onSelect', picked, ['A']) && ok;

  pc.setMode('price');
  pc.setPrice(20);
  ok = tc4e_check('目前價格模式只畫 20 元', pc.getVisibleIds(), ['B']) && ok;
  pc.setSelected('A');
  ok = tc4e_check('選取非可見方案補畫虛線', pc.getDatasetCount(), 2) && ok;

  pc.destroy();
  document.body.removeChild(host);
  console.log(ok ? '全部通過' : '有項目失敗，請看上方 FAIL');
  return Promise.resolve(ok);
}

/** 4e 全部測試 */
function runChartTests() {
  return tc4e_stationChartModes().then(function (a) {
    return tc4e_plansChartHit().then(function (b) {
      console.log(a && b ? '=== 4e 圖表測試全部通過 ===' : '=== 有測試失敗，請看上方 FAIL ===');
      return a && b;
    });
  });
}
