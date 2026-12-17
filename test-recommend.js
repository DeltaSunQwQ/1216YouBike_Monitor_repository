/**
 * test-recommend.js —— 步驟 5b 手動測試（在瀏覽器 Console 執行）
 *   await testRecommendOffline()  不連網
 *   await testRecommendLive()     需先規劃路線並開啟「路徑推薦」
 */
(function (global) {
  'use strict';
  function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); return ok; }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  global.testRecommendOffline = async function () {
    var R = global.RecommendUI, plugin = global.YouBikeApp.plugin, all = true;
    if (plugin.isOpen('recommend')) plugin.close('recommend');
    var plans = [{ id: 'A', minutes: 40, price: 0, swaps: 1 }, { id: 'B', minutes: 30, price: 10, swaps: 0 }];
    var conf = [{ id: 'A', borrow: 1, ret: 1, lowData: true }, { id: 'B', borrow: 0.5, ret: null, lowData: false }];
    var w = function (time, cost) { return { time: time, cost: cost, swaps: 0, borrow: 0, ret: 0 }; };
    all = check('重費用 → A', R.rank(plans, conf, w(0, 100))[0].plan.id === 'A') && all;
    all = check('重耗時 → B', R.rank(plans, conf, w(100, 0))[0].plan.id === 'B') && all;
    var now = new Date('2026-12-17T10:00').getTime();
    all = check('30 分鐘整不提醒', !R.isLate('2026-12-17', '10:30', now)) && all;
    all = check('31 分鐘提醒', R.isLate('2026-12-17', '10:31', now)) && all;

    var host = document.createElement('div');
    host.innerHTML = '<p class="pp-rec-msg"></p>';
    document.body.appendChild(host);
    var old = plugin.requestOverride;
    try {
      plugin.requestOverride = function (b) {
        return Promise.resolve(b.action === 'confidence'
          ? { ok: true, planKey: 'test', plans: conf }
          : { ok: true, source: 'program', fallbackReason: '模擬 503', ranking: [{ id: 'A', score: 90, reason: '測試', risk: '' }] });
      };
      R.open({ plans: plans, route: { origin: {}, dest: {}, speedRatio: 1 } });
      await wait(50);
      all = check('顯示資料不足', host.textContent.indexOf('資料不足') >= 0) && all;
      var go = host.querySelector('.rc-go');
      all = check('把握度到位後按鈕可按', !go.disabled) && all;
      go.click();
      await wait(50);
      all = check('降級原因有顯示', host.textContent.indexOf('模擬 503') >= 0) && all;
      plugin.requestOverride = function () { return new Promise(function () {}); };
      var msg = await R.call({}, 50).catch(function (e) { return e.message; });
      all = check('逾時中止', msg === '伺服器回應逾時') && all;
    } finally {
      plugin.requestOverride = old;
      R.close();
      host.remove();
    }
    console.log(all ? '全部通過' : '有項目失敗');
    return all;
  };

  global.testRecommendLive = async function () {
    var R = global.RecommendUI, route = global.YouBikeApp.getRoute();
    if (!route) { console.log('請先規劃路線，並開啟「路徑推薦」'); return; }
    var c = await R.call({ action: 'confidence', origin: route.origin, dest: route.dest, speedRatio: route.speedRatio });
    console.log('confidence', c);
    check('有 planKey 與 plans', !!c.planKey && c.plans.length > 0);
    var r = await R.call({ action: 'recommend', planKey: c.planKey, date: c.date, time: c.time,
      weights: { time: 50, cost: 90, swaps: 80, borrow: 50, ret: 50 } });
    console.log('recommend（source=' + r.source + '）', r);
    check('回傳 1–3 名', r.ranking.length >= 1 && r.ranking.length <= 3);
  };
})(window);