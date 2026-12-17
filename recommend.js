/**
 * recommend.js —— 步驟 5b（前端）：「路線推薦」面板
 * 接收 PlansPanel 發出的 'youbike:recommendrequest'，不修改既有檔案。
 * 後端 action：confidence（把握度）、weights（文字轉權重）、recommend（Gemini 推薦）
 */
(function (global) {
  'use strict';
  var KEYS = ['time', 'cost', 'swaps', 'borrow', 'ret'];
  var NAMES = { time: '耗時', cost: '費用', swaps: '少換車', borrow: '借得到車', ret: '還得到位' };
  var CSS = '.pp-rec-msg{display:none!important}' +
    '.rc{margin-top:12px;font-size:13px}.rc label{display:block;margin:6px 0}' +
    '.rc input[type=range],.rc textarea{width:100%}.rc input[type=date],.rc input[type=time]{display:block}' +
    '.rc-row{display:flex;gap:8px;flex-wrap:wrap}.rc-warn{color:#b06000}' +
    '.rc ol{padding-left:20px}.rc li{margin:5px 0}.rc li[data-id]{cursor:pointer}' +
    '.rc li[data-id]:hover,.rc li[data-id]:focus-visible{background:#e8f0fe}.rc .btn{width:100%;margin:4px 0}';
  var cur = null;   // 目前開啟中的面板

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
  }

  /** 與 Gemini.gs 的 gemRank_ 相同公式；conf 尚未取得時借、還以 0.5 計 */
  function rank(plans, conf, w) {
    var byId = {};
    (conf || []).forEach(function (c) { byId[c.id] = c; });
    var sum = KEYS.reduce(function (a, k) { return a + w[k]; }, 0);
    function range(f) {
      var v = plans.map(function (p) { return p[f]; });
      var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
      return function (x) { return hi === lo ? 1 : (hi - x) / (hi - lo); };
    }
    var nt = range('minutes'), nc = range('price'), ns = range('swaps');
    return plans.map(function (p) {
      var c = byId[p.id] || { borrow: null, ret: null, lowData: false };
      var n = { time: nt(p.minutes), cost: nc(p.price), swaps: ns(p.swaps),
                borrow: c.borrow === null ? 0.5 : c.borrow, ret: c.ret === null ? 0.5 : c.ret };
      var s = KEYS.reduce(function (a, k) { return a + n[k] * (sum ? w[k] : 1); }, 0);
      return { plan: p, conf: c, score: Math.round(s / (sum || KEYS.length) * 1000) / 10 };
    }).sort(function (a, b) { return b.score - a.score || a.plan.minutes - b.plan.minutes; });
  }

  /** 出發時間是否晚於現在 30 分鐘以上 */
  function isLate(date, time, now) {
    return new Date(date + 'T' + time).getTime() - (now || Date.now()) > 30 * 60000;
  }

  /** 呼叫後端，逾時就中止。plugin.requestOverride 供測試注入假資料 */
  function call(body, ms) {
    var plugin = global.YouBikeApp && global.YouBikeApp.plugin;
    var request = (plugin && plugin.requestOverride) || function (b, signal) {
      return fetch(global.APP_CONFIG.GAS_URL, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(b), signal: signal
      }).then(function (r) { return r.json(); });
    };
    var ctrl = new AbortController(), timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { ctrl.abort(); reject(new Error('伺服器回應逾時')); }, ms || 40000);
    });
    return Promise.race([Promise.resolve(request(body, ctrl.signal)), timeout]).then(function (d) {
      clearTimeout(timer);
      if (!d || d.ok !== true) {
        var e = new Error((d && d.error) || '回應格式錯誤');
        e.code = d && d.code;
        throw e;
      }
      return d;
    }, function (e) { clearTimeout(timer); throw e; });
  }

  function close() {
    if (cur) { cur.el.remove(); cur = null; }
  }

  function open(data) {
    close();
    var anchor = document.querySelector('.pp-rec-msg');
    if (!anchor || !data || !data.plans.length) return null;
    var now = new Date(), two = function (n) { return ('0' + n).slice(-2); };
    var el = document.createElement('div');
    el.className = 'rc';
    el.innerHTML =
      '<label>用文字描述需求<textarea rows="2" maxlength="200" placeholder="例如：想省錢、少換車"></textarea></label>' +
      '<button type="button" class="btn rc-nl">套用到拉桿</button>' +
      KEYS.map(function (k) {
        return '<label>' + NAMES[k] + ' <b data-v="' + k + '">50</b><input type="range" min="0" max="100" value="50" data-k="' + k + '"></label>';
      }).join('') +
      '<div class="rc-row"><label>出發日期<input type="date" class="rc-date"></label>' +
      '<label>出發時間<input type="time" class="rc-time"></label></div>' +
      '<p class="rc-warn" hidden>候選站是依目前車位篩出，較晚出發可能有變化。</p>' +
      '<p class="rc-status" role="status"></p><h3>依權重即時排序</h3><ol class="rc-live"></ol>' +
      '<button type="button" class="btn btn-primary rc-go" disabled>產生推薦</button><div class="rc-result"></div>';
    anchor.parentNode.appendChild(el);

    var q = function (s) { return el.querySelector(s); };
    var date = q('.rc-date'), time = q('.rc-time'), go = q('.rc-go'), status = q('.rc-status');
    date.value = now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
    time.value = two(now.getHours()) + ':' + two(now.getMinutes());
    var me = cur = { el: el, planKey: '', conf: null, seq: 0, ver: 0 };
    var alive = function () { return cur === me && el.isConnected; };

    function weights() {
      var w = {};
      KEYS.forEach(function (k) { w[k] = Number(q('[data-k="' + k + '"]').value); });
      return w;
    }
    function pct(v) { return v === null ? '無資料' : Math.round(v * 100) + '%'; }
    function render() {
      q('.rc-live').innerHTML = rank(data.plans, me.conf, weights()).slice(0, 8).map(function (r) {
        var p = r.plan;
        return '<li data-id="' + esc(p.id) + '" tabindex="0"><b>' + esc(p.id) + '　' + r.score + ' 分</b><br>' +
          p.price + ' 元，' + p.minutes + ' 分鐘，換車 ' + p.swaps + ' 次' +
          (me.conf ? '<br>借車 ' + pct(r.conf.borrow) + '，還車 ' + pct(r.conf.ret) : '') +
          (r.conf.lowData ? ' <span class="rc-warn">資料不足</span>' : '') + '</li>';
      }).join('');
    }
    /** 權重或時間改變後，舊的推薦結果作廢 */
    function stale() { me.ver++; q('.rc-result').innerHTML = ''; go.disabled = !me.conf; }

    /** 方案過期：清快取並重新規劃，完成後請使用者再按一次「路線推薦」 */
    function expired(e) {
      var ui = global.YouBikeApp.plugin.recommendUi;
      if (e.code !== 'EXPIRED' || !ui) return false;
      global.PlansPanel.clearCache();
      ui.panel.load();
      return true;
    }

    function loadConf() {
      var seq = ++me.seq, r = data.route;
      me.conf = null;
      stale();
      render();
      if (!date.value || !time.value) { status.textContent = '請填寫出發日期與時間。'; return; }
      q('.rc-warn').hidden = !isLate(date.value, time.value);
      status.textContent = '正在查詢借還把握度…';
      var body = { action: 'confidence', date: date.value, time: time.value };
      if (me.planKey) body.planKey = me.planKey;
      else { body.origin = r.origin; body.dest = r.dest; body.speedRatio = r.speedRatio; }
      call(body).then(function (d) {
        if (!alive() || seq !== me.seq) return;
        me.planKey = d.planKey;
        me.conf = d.plans;
        status.textContent = '';
        go.disabled = false;
        render();
      }).catch(function (e) {
        if (!alive() || seq !== me.seq || expired(e)) return;
        status.textContent = '把握度查詢失敗：' + e.message + '。修改出發時間可重試。';
      });
    }

    function showResult(source, reason, ranking) {
      q('.rc-result').innerHTML = '<h3>' + (source === 'gemini' ? 'Gemini 推薦' : '程式排序推薦') + '</h3>' +
        (reason ? '<p class="rc-warn">' + esc(reason) + '（已改用程式排序）</p>' : '') +
        '<ol>' + ranking.map(function (r) {
          return '<li data-id="' + esc(r.id) + '" tabindex="0"><b>' + esc(r.id) + '　' + r.score + ' 分</b><br>' +
            esc(r.reason) + (r.risk ? '<br><span class="rc-warn">風險：' + esc(r.risk) + '</span>' : '') + '</li>';
        }).join('') + '</ol>';
    }

    go.addEventListener('click', function () {
      var ver = me.ver, w = weights();
      go.disabled = true;
      status.textContent = '正在產生推薦…';
      call({ action: 'recommend', planKey: me.planKey, date: date.value, time: time.value, weights: w })
        .then(function (d) {
          if (!alive() || ver !== me.ver) return;
          status.textContent = '';
          showResult(d.source, d.fallbackReason, d.ranking);
        }).catch(function (e) {
          if (!alive() || ver !== me.ver || expired(e)) return;
          status.textContent = '';
          showResult('program', e.message, rank(data.plans, me.conf, w).slice(0, 3).map(function (r) {
            return { id: r.plan.id, score: r.score, risk: r.conf.lowData ? '資料不足' : '',
                     reason: r.plan.price + ' 元、' + r.plan.minutes + ' 分鐘、換車 ' + r.plan.swaps + ' 次' };
          }));
        }).then(function () { if (alive() && ver === me.ver) go.disabled = false; });
    });

    q('.rc-nl').addEventListener('click', function () {
      var btn = this, text = q('textarea').value.trim(), r = data.route;
      if (!text) { status.textContent = '請先輸入需求。'; return; }
      btn.disabled = true;
      status.textContent = '正在解讀需求…';
      call({ action: 'weights', text: text, origin: r.origin, dest: r.dest, speedRatio: r.speedRatio })
        .then(function (d) {
          if (!alive()) return;
          if (!d.weights) { status.textContent = d.fallbackReason + '，請直接調整拉桿。'; return; }
          KEYS.forEach(function (k) {
            q('[data-k="' + k + '"]').value = d.weights[k];
            q('[data-v="' + k + '"]').textContent = d.weights[k];
          });
          status.textContent = '已套用到拉桿。';
          stale();
          render();
        }).catch(function (e) {
          if (alive()) status.textContent = e.message + '，請直接調整拉桿。';
        }).then(function () { btn.disabled = false; });
    });

    el.addEventListener('input', function (e) {
      var k = e.target.getAttribute('data-k');
      if (!k) return;
      q('[data-v="' + k + '"]').textContent = e.target.value;
      stale();
      render();
    });
    date.addEventListener('change', loadConf);
    time.addEventListener('change', loadConf);

    function pick(e) {   // 點清單：在表格與地圖顯示該方案
      if (e.type === 'keydown' && e.key !== 'Enter') return;
      var li = e.target.closest('li[data-id]');
      var ui = global.YouBikeApp.plugin.recommendUi;
      if (li && ui) ui.panel.select(li.getAttribute('data-id'));
    }
    el.addEventListener('click', pick);
    el.addEventListener('keydown', pick);
    loadConf();
    return el;
  }

  var style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  var map = global.YouBikeApp && global.YouBikeApp.map;
  if (map) {
    map.on('youbike:recommendrequest', open);
    map.on('youbike:plansready youbike:routecleared', close);
    map.on('youbike:panelchange', function (e) { if (e.name === 'recommend' && !e.open) close(); });
  }

  global.RecommendUI = { rank: rank, isLate: isLate, call: call, open: open, close: close };
})(window);