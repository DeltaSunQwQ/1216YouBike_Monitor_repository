/**
 * plans-panel.js —— 步驟 4d：「路徑推薦」面板
 *
 * 流程：load() 以 route 的起終點與速度比值呼叫 action=plan →
 *   依價格分頁 → 表格（排名、耗時、公里、換車、借還站）→ 折線圖（PlansChart）→ 直達參考。
 *   點表格列或折線：select(id) → 地圖用 action=segment 畫出各段、借還站與步行虛線。
 *   plan 成功且有方案後，才顯示「路線推薦」按鈕（下一步接 Gemini）。
 *
 * plan 回應（Web.gs）：{ok, plans, directs, meta:{dataAt, candidates, orsCalls, freeAvailable, note, cached}}
 * 方案：{id, price, minutes, km, swaps, swapType, stations:[{sno,sna,lat,lng,role}],
 *        points:[[分,公里]], segments:[{from,to,apiSec,minutes,fee}], category, isFreePlan}
 * segment 回應：{ok, coords:[[緯度,經度],...], km, apiMinutes}
 *
 * 地圖事件（map.fire）：
 *   'youbike:plansready'       plan 算完並顯示後，payload {plans, directs, meta, route}
 *   'youbike:recommendrequest' 按下「路線推薦」，payload 同上
 *
 * 用法：
 *   var panel = new PlansPanel(container, map, { apiUrl, route, timeoutMs, request?, chartLib? });
 *   panel.load();   panel.destroy();
 *
 * 測試用選項：options.request(body, signal) → Promise<回應 JSON>，可注入假資料。
 * 相依：plans-chart.js（PlansChart）、Leaflet（L）。
 */
(function (global) {
  'use strict';

  var CACHE_MS = 300000;                       // 與後端 plan 快取（5 分鐘）一致
  var cache_ = {};
  var SWAP_LABEL = {
    NONE: '直達', SAME_STATION: '同站等車', NEARBY_STATION: '步行換鄰站', MIXED: '同站＋鄰站'
  };
  var SEG_COLORS = ['#1a73e8', '#e8710a', '#188038', '#9334e6', '#d93025', '#00838f', '#5f6368'];

  // ---------- 小工具 ----------
  function esc_(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function shortName_(s) { return String(s || '').replace(/^YouBike2\.0_/, ''); }
  function r1_(n) { return Math.round(Number(n) * 10) / 10; }

  function makeRequest_(apiUrl) {
    return function (body, signal) {
      return fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },     // 不觸發 CORS 預檢
        body: JSON.stringify(body),
        signal: signal
      }).then(function (res) {
        return res.json().catch(function () {
          throw new Error('伺服器回應格式錯誤，請確認 GAS 部署的存取權為「任何人」。');
        });
      });
    };
  }

  /** 呼叫並加上逾時；回傳 {promise, abort} */
  function callApi_(request, body, timeoutMs) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; if (ctrl) ctrl.abort(); }, timeoutMs);
    var p;
    try { p = Promise.resolve(request(body, ctrl ? ctrl.signal : undefined)); }
    catch (e) { p = Promise.reject(e); }
    return {
      promise: p.then(function (d) { clearTimeout(timer); return d; }, function (err) {
        clearTimeout(timer);
        if (timedOut) throw new Error('伺服器回應逾時，請稍後再試。');
        throw err;
      }),
      abort: function () { clearTimeout(timer); if (ctrl) ctrl.abort(); }
    };
  }

  function errMsg_(err) {
    if (err instanceof TypeError) return '無法連線到伺服器，請檢查網路或 GAS 網址。';
    return err && err.message ? err.message : '發生未知錯誤';
  }

  /** 把方案的 stations（borrow, return, borrow, return…）配成一段一段 */
  function legsOf_(plan) {
    var legs = [], cur = null;
    (plan.stations || []).forEach(function (s) {
      if (s.role === 'borrow') cur = s;
      else if (s.role === 'return' && cur) { legs.push({ from: cur, to: s }); cur = null; }
    });
    return legs;
  }

  function segKey_(leg) {
    return leg.from.lat.toFixed(5) + ',' + leg.from.lng.toFixed(5) + '|' +
           leg.to.lat.toFixed(5) + ',' + leg.to.lng.toFixed(5);
  }

  function routeKey_(r) {
    return [Number(r.origin.lat).toFixed(4), Number(r.origin.lng).toFixed(4),
            Number(r.dest.lat).toFixed(4), Number(r.dest.lng).toFixed(4),
            Number(r.speedRatio || 1).toFixed(2)].join('|');
  }

  // ---------- 類別 ----------
  function PlansPanel(container, map, options) {
    if (!(this instanceof PlansPanel)) return new PlansPanel(container, map, options);
    options = options || {};
    this.host = typeof container === 'string' ? document.querySelector(container) : container;
    if (!this.host) throw new Error('PlansPanel：找不到容器');
    if (!map || typeof map.fire !== 'function') throw new Error('PlansPanel：第二個參數必須是 Leaflet 地圖');
    if (!global.PlansChart) throw new Error('PlansPanel：請先載入 plans-chart.js');
    this.map = map;
    this.route = options.route || null;
    this.opt = { timeoutMs: options.timeoutMs || 40000, chartLib: options.chartLib || null };
    var url = options.apiUrl;
    this.request = options.request || ((url && !/請貼上/.test(url)) ? makeRequest_(url) : null);

    this.requestCount = 0;          // plan 請求次數（測試用）
    this.segRequestCount = 0;       // segment 請求次數（測試用）
    this.plans = []; this.directs = []; this.meta = {};
    this.byId = {}; this.prices = []; this.colors = {};
    this.currentPrice = null;
    this.selectedId = null;
    this.token = 0;                 // 每次 load 就 +1，忽略過期回應
    this.drawToken = 0;             // 每次重畫就 +1，忽略過期的 segment 結果
    this.segCache = {};
    this.segInflight = {};
    this._segInfo = [];
    this._drawn = { legs: 0, markers: 0, walks: 0, segs: 0, segFail: 0 };
    this._loadAbort = null;
    this._loaded = false;
    this._destroyed = false;
    this._statusType = '';
    this.chart = null;
    this.group = L.layerGroup().addTo(map);
    this._build();
  }

  PlansPanel.clearCache = function () { cache_ = {}; };

  PlansPanel.prototype._build = function () {
    var self = this;
    var head = '<thead><tr><th>__FIRST__</th><th>耗時</th><th>公里</th><th>換車</th><th>借還站</th></tr></thead>';
    this.host.innerHTML =
      '<div class="pp">' +
        '<p class="pp-status muted" hidden></p>' +
        '<div class="pp-result" hidden>' +
          '<p class="pp-meta muted"></p>' +
          '<div class="pp-main">' +
            '<div class="pp-tabs" role="tablist" aria-label="價格分頁"></div>' +
            '<div class="pp-table-wrap"><table class="pp-table">' + head.replace('__FIRST__', '排名') + '<tbody></tbody></table></div>' +
            '<p class="pp-hint muted">耗時含步行與換車；點表格列或折線，地圖會畫出各段（實線＝騎乘、虛線＝步行）。</p>' +
          '</div>' +
          '<div class="pp-detail"></div>' +
          '<div class="pp-chart"></div>' +
          '<div class="pp-directs" hidden><h3>直達參考</h3>' +
            '<div class="pp-table-wrap"><table class="pp-table">' + head.replace('__FIRST__', '價格') + '<tbody></tbody></table></div></div>' +
          '<button type="button" class="btn btn-primary pp-recommend" hidden>路線推薦</button>' +
          '<p class="pp-rec-msg muted" hidden></p>' +
        '</div>' +
      '</div>';
    var q = this.host.querySelector.bind(this.host);
    this.el = {
      status: q('.pp-status'), result: q('.pp-result'), meta: q('.pp-meta'),
      main: q('.pp-main'), tabs: q('.pp-tabs'), tbody: q('.pp-main tbody'),
      detail: q('.pp-detail'), chart: q('.pp-chart'),
      directs: q('.pp-directs'), directsBody: q('.pp-directs tbody'),
      recBtn: q('.pp-recommend'), recMsg: q('.pp-rec-msg')
    };

    this.el.tabs.addEventListener('click', function (e) {
      var t = e.target.closest('.pp-tab');
      if (t) self.setPrice(Number(t.getAttribute('data-price')));
    });
    var onRow = function (e) {
      var tr = e.target.closest('tr[data-id]');
      if (tr) self.select(tr.getAttribute('data-id'));
    };
    this.el.tbody.addEventListener('click', onRow);
    this.el.directsBody.addEventListener('click', onRow);
    var onKey = function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var tr = e.target.closest('tr[data-id]');
      if (tr) { e.preventDefault(); self.select(tr.getAttribute('data-id')); }
    };
    this.el.tbody.addEventListener('keydown', onKey);
    this.el.directsBody.addEventListener('keydown', onKey);
    this.el.recBtn.addEventListener('click', function () { self._onRecommend(); });
  };

  PlansPanel.prototype._setStatus = function (text, type) {
    this._statusType = type || '';
    this.el.status.textContent = text || '';
    this.el.status.className = 'pp-status ' + (type ? 'pp-' + type : 'muted');
    this.el.status.hidden = !text;
  };

  // ---------- 載入 plan ----------
  /** 呼叫 action=plan（5 分鐘內相同查詢走前端快取）。回傳 Promise<boolean> */
  PlansPanel.prototype.load = function () {
    var self = this, r = this.route;
    if (this._destroyed) return Promise.resolve(false);
    if (!r || !r.origin || !r.dest) {
      this._setStatus('尚無路線，請先規劃路線。', 'warn');
      return Promise.resolve(false);
    }
    if (!this.request) {
      this._setStatus('尚未設定 GAS 網址，請編輯 config.js。', 'error');
      return Promise.resolve(false);
    }
    var key = routeKey_(r), hit = cache_[key];
    if (hit && Date.now() - hit.at < CACHE_MS) { this._apply(hit.data); return Promise.resolve(true); }

    var myToken = ++this.token;
    if (this._loadAbort) { this._loadAbort(); this._loadAbort = null; }
    this._loaded = false;
    this._clearDraw();
    this.el.result.hidden = true;
    this.el.recBtn.hidden = true;
    this._setStatus('正在計算推薦方案…（約需數秒到十餘秒）', 'info');

    this.requestCount++;
    var call = callApi_(this.request, {
      action: 'plan',
      origin: { lat: r.origin.lat, lng: r.origin.lng },
      dest: { lat: r.dest.lat, lng: r.dest.lng },
      speedRatio: Number(r.speedRatio || 1)
    }, this.opt.timeoutMs);
    this._loadAbort = call.abort;

    return call.promise.then(function (data) {
      if (self._destroyed || myToken !== self.token) return false;
      if (!data || data.ok !== true) throw new Error((data && data.error) || '計算失敗');
      if (!Array.isArray(data.plans)) throw new Error('回應缺少 plans');
      var keys = Object.keys(cache_);
      if (keys.length > 20) delete cache_[keys[0]];
      cache_[key] = { at: Date.now(), data: data };
      self._apply(data);
      return true;
    }).catch(function (err) {
      if (self._destroyed || myToken !== self.token) return false;
      self._setStatus('計算失敗：' + errMsg_(err), 'error');
      return false;
    }).then(function (ok) {
      if (myToken === self.token) self._loadAbort = null;
      return ok;
    });
  };

  PlansPanel.prototype._apply = function (data) {
    var self = this;
    this.plans = data.plans.filter(Boolean);
    this.directs = Array.isArray(data.directs) ? data.directs.filter(Boolean) : [];
    this.meta = data.meta || {};
    this.byId = {};
    this.plans.concat(this.directs).forEach(function (p) { self.byId[p.id] = p; });

    var seen = {}, prices = [];
    this.plans.forEach(function (p) { if (!seen[p.price]) { seen[p.price] = 1; prices.push(p.price); } });
    prices.sort(function (a, b) { return a - b; });
    this.prices = prices;
    this.colors = global.PlansChart.priceColors(prices);
    this.currentPrice = prices.length ? prices[0] : null;
    this.selectedId = null;
    this._clearDraw();
    this._loaded = true;
    this.el.recMsg.hidden = true;

    if (!this.plans.length && !this.directs.length) {
      this.el.result.hidden = true;
      this.el.recBtn.hidden = true;
      this._setStatus(this.meta.note || '目前沒有可用的推薦方案。', 'warn');
      return;
    }
    if (this.plans.length) this._setStatus('', '');
    else this._setStatus(this.meta.note || '沒有符合條件的分價方案，僅列出直達參考。', 'warn');

    this.el.result.hidden = false;
    var m = this.meta;
    this.el.meta.textContent = '站點資料時間：' + (m.dataAt || '-') + (m.cached ? '（伺服器快取）' : '') +
      '｜沿線候選站 ' + (m.candidates !== undefined && m.candidates !== null ? m.candidates : '-') + ' 站';

    var hasPlans = this.plans.length > 0;
    this.el.main.hidden = !hasPlans;
    this.el.chart.hidden = !hasPlans;
    if (hasPlans) {
      this._renderTabs();
      this._renderTable();
      if (!this.chart) {
        this.chart = new global.PlansChart(this.el.chart, {
          chartLib: this.opt.chartLib,
          onSelect: function (id) { self.select(id); }
        });
      }
      this.chart.setPlans(this.plans);
      this.chart.setPrice(this.currentPrice);
      this.chart.setSelected(null);
    }
    this._renderDirects();
    this.el.detail.innerHTML = '';
    this.el.recBtn.hidden = !hasPlans;          // 算完且有方案，才顯示「路線推薦」

    this.map.fire('youbike:plansready', {
      plans: this.plans, directs: this.directs, meta: this.meta, route: this.route
    });
  };

  // ---------- 畫面 ----------
  PlansPanel.prototype._renderTabs = function () {
    var self = this;
    this.el.tabs.innerHTML = this.prices.map(function (p) {
      var n = self.plans.filter(function (x) { return x.price === p; }).length;
      var on = p === self.currentPrice;
      return '<button type="button" class="pp-tab' + (on ? ' pp-on' : '') + '" role="tab" aria-selected="' + on +
        '" data-price="' + p + '"><i class="pp-dot" style="background:' + self.colors[p] + '"></i>' +
        p + ' 元<small>（' + n + '）</small></button>';
    }).join('');
  };

  PlansPanel.prototype._rowHtml = function (p, firstCell) {
    var stationsHtml = legsOf_(p).map(function (l) {
      return '<div class="pp-leg"><span class="pp-b">借</span>' + esc_(shortName_(l.from.sna)) +
        ' <span class="pp-arrow">→</span> <span class="pp-r">還</span>' + esc_(shortName_(l.to.sna)) + '</div>';
    }).join('');
    var swapText = p.swaps > 0
      ? p.swaps + ' 次<br><small>' + esc_(SWAP_LABEL[p.swapType] || p.swapType) + '</small>'
      : '直達';
    return '<tr class="pp-row' + (p.id === this.selectedId ? ' pp-sel' : '') + '" data-id="' + esc_(p.id) +
      '" tabindex="0"><td class="pp-c">' + firstCell + '</td><td>' + r1_(p.minutes) + ' 分</td><td>' + r1_(p.km) +
      '</td><td>' + swapText + '</td><td>' + stationsHtml + '</td></tr>';
  };

  PlansPanel.prototype._renderTable = function () {
    var self = this;
    var list = this.plans.filter(function (p) { return p.price === self.currentPrice; });
    this.el.tbody.innerHTML = list.map(function (p, i) { return self._rowHtml(p, String(i + 1)); }).join('');
  };

  PlansPanel.prototype._renderDirects = function () {
    var self = this;
    this.el.directs.hidden = !this.directs.length;
    this.el.directsBody.innerHTML = this.directs.map(function (p) {
      return self._rowHtml(p, p.price + ' 元');
    }).join('');
  };

  PlansPanel.prototype._markSelected = function () {
    var id = this.selectedId;
    Array.prototype.forEach.call(this.host.querySelectorAll('tr[data-id]'), function (tr) {
      tr.classList.toggle('pp-sel', tr.getAttribute('data-id') === id);
    });
  };

  /** 切換價格分頁。成功回傳 true */
  PlansPanel.prototype.setPrice = function (price) {
    price = Number(price);
    if (this._destroyed || this.prices.indexOf(price) < 0) return false;
    this.currentPrice = price;
    this._renderTabs();
    this._renderTable();
    if (this.chart) this.chart.setPrice(price);
    return true;
  };

  // ---------- 選取方案並畫在地圖上 ----------
  /** 選取方案（表格列、折線、直達參考皆走這裡）。成功回傳 true */
  PlansPanel.prototype.select = function (id) {
    var plan = this.byId[id];
    if (this._destroyed || !plan) return false;
    var isDirect = this.directs.indexOf(plan) >= 0;
    this.selectedId = id;
    if (!isDirect && plan.price !== this.currentPrice && this.prices.indexOf(plan.price) >= 0) {
      this.currentPrice = plan.price;            // 點到別的價格的折線：自動切到該價格分頁
      this._renderTabs();
      this._renderTable();
      if (this.chart) this.chart.setPrice(plan.price);
    }
    this._markSelected();
    if (this.chart) this.chart.setSelected(id);
    this._draw(plan);
    this._renderDetail();
    return true;
  };

  PlansPanel.prototype._clearDraw = function () {
    this.drawToken++;
    this.group.clearLayers();
    this._segInfo = [];
    this._drawn = { legs: 0, markers: 0, walks: 0, segs: 0, segFail: 0 };
    if (this.el) this.el.detail.innerHTML = '';
  };

  PlansPanel.prototype._draw = function (plan) {
    var self = this, tok = ++this.drawToken;
    this.group.clearLayers();
    this._segInfo = [];
    var legs = legsOf_(plan);
    this._drawn = { legs: legs.length, markers: 0, walks: 0, segs: 0, segFail: 0 };
    if (!legs.length || !this.route) return;

    var o = this.route.origin, d = this.route.dest;
    var pts = [[o.lat, o.lng], [d.lat, d.lng]];
    function walk(a, b) {
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
        color: '#5f6368', weight: 3, dashArray: '6 8', opacity: 0.9, interactive: false
      }).addTo(self.group);
      self._drawn.walks++;
    }
    walk(o, legs[0].from);                                          // 起點 → 第一個借車站
    for (var k = 1; k < legs.length; k++) {                         // 鄰站換車的步行（同站不畫）
      if (legs[k - 1].to.sno !== legs[k].from.sno) walk(legs[k - 1].to, legs[k].from);
    }
    walk(legs[legs.length - 1].to, d);                              // 最後還車站 → 終點

    (plan.stations || []).forEach(function (s) {
      var borrow = s.role === 'borrow';
      var m = L.marker([s.lat, s.lng], {
        icon: L.divIcon({
          className: 'pl-pin pl-' + s.role, html: '<span>' + (borrow ? '借' : '還') + '</span>',
          iconSize: [24, 24], iconAnchor: borrow ? [20, 12] : [4, 12]   // 同站借還時兩個圖示錯開
        }),
        title: (borrow ? '借車：' : '還車：') + shortName_(s.sna), zIndexOffset: 500, keyboard: false
      });
      m.bindTooltip((borrow ? '借 ' : '還 ') + shortName_(s.sna));
      m.addTo(self.group);
      self._drawn.markers++;
      pts.push([s.lat, s.lng]);
    });
    this.map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });

    // 各段騎乘路線：最多同時 2 個請求（後端 segment 每分鐘有上限）
    var queue = legs.map(function (_, i) { return i; });
    function worker() {
      if (!queue.length || tok !== self.drawToken || self._destroyed) return Promise.resolve();
      var idx = queue.shift();
      return self._segment(legs[idx]).then(function (res) {
        if (tok !== self.drawToken || self._destroyed) return;
        self._drawSeg(idx, res);
      }).then(worker);
    }
    Promise.all([worker(), worker()]);
  };

  /** 取得一段路線（快取、同段進行中去重）。永遠 resolve：{ok:true,...} 或 {ok:false,error} */
  PlansPanel.prototype._segment = function (leg) {
    var self = this, key = segKey_(leg);
    if (this.segCache[key]) return Promise.resolve(this.segCache[key]);
    if (this.segInflight[key]) return this.segInflight[key];
    if (!this.request) return Promise.resolve({ ok: false, error: '尚未設定 GAS 網址' });
    this.segRequestCount++;
    var call = callApi_(this.request, {
      action: 'segment',
      from: { lat: leg.from.lat, lng: leg.from.lng },
      to: { lat: leg.to.lat, lng: leg.to.lng }
    }, this.opt.timeoutMs);
    var p = call.promise.then(function (data) {
      if (!data || data.ok !== true || !Array.isArray(data.coords) || data.coords.length < 2) {
        return { ok: false, error: (data && data.error) || '路線回應缺少座標' };
      }
      self.segCache[key] = data;
      return data;
    }, function (err) {
      return { ok: false, error: errMsg_(err) };
    }).then(function (res) { delete self.segInflight[key]; return res; });
    this.segInflight[key] = p;
    return p;
  };

  PlansPanel.prototype._drawSeg = function (idx, res) {
    var plan = this.byId[this.selectedId];
    var leg = plan ? legsOf_(plan)[idx] : null;
    if (!leg) return;
    var color = SEG_COLORS[idx % SEG_COLORS.length];
    if (res.ok) {
      L.polyline(res.coords, { color: color, weight: 5, opacity: 0.9, interactive: false }).addTo(this.group);
      this._drawn.segs++;
      this._segInfo[idx] = { km: res.km, apiMinutes: res.apiMinutes };
    } else {                                                        // 失敗：改畫直線虛線
      L.polyline([[leg.from.lat, leg.from.lng], [leg.to.lat, leg.to.lng]], {
        color: color, weight: 4, dashArray: '2 8', opacity: 0.9, interactive: false
      }).addTo(this.group);
      this._drawn.segFail++;
      this._segInfo[idx] = { error: res.error };
    }
    this._renderDetail();
  };

  PlansPanel.prototype._renderDetail = function () {
    var plan = this.byId[this.selectedId], self = this;
    if (!plan) { this.el.detail.innerHTML = ''; return; }
    var legs = legsOf_(plan);
    var isDirect = this.directs.indexOf(plan) >= 0;
    var items = legs.map(function (l, k) {
      var seg = (plan.segments || [])[k] || {};
      var info = self._segInfo[k];
      var routeText = !info ? '路線載入中…'
        : info.error ? '路線載入失敗，改以直線顯示（' + esc_(info.error) + '）'
        : '路線 ' + info.km + ' km';
      return '<li><i style="background:' + SEG_COLORS[k % SEG_COLORS.length] + '"></i>' +
        '第 ' + (k + 1) + ' 段：' + esc_(shortName_(l.from.sna)) + ' → ' + esc_(shortName_(l.to.sna)) +
        '｜騎乘 ' + r1_(seg.minutes) + ' 分｜' + (seg.fee === undefined ? '-' : seg.fee) + ' 元｜' + routeText + '</li>';
    }).join('');
    this.el.detail.innerHTML =
      '<div class="pp-dh"><strong>' + (isDirect ? '直達參考' : '方案 ' + esc_(plan.id)) + '</strong>　' +
      plan.price + ' 元｜' + r1_(plan.minutes) + ' 分｜' + r1_(plan.km) + ' km' +
      (plan.isFreePlan ? '｜全程免費' : '') + '</div><ol class="pp-segs">' + items + '</ol>';
  };

  // ---------- 路線推薦（下一步接 Gemini）----------
  PlansPanel.prototype._onRecommend = function () {
    this.map.fire('youbike:recommendrequest', {
      plans: this.plans, directs: this.directs, meta: this.meta, route: this.route
    });
    this.el.recMsg.textContent = '已送出推薦請求事件；Gemini 推薦將在下一步接上。';
    this.el.recMsg.hidden = false;
  };

  // ---------- 清理 ----------
  PlansPanel.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    this.token++;
    this.drawToken++;
    if (this._loadAbort) { this._loadAbort(); this._loadAbort = null; }
    try { this.group.clearLayers(); this.map.removeLayer(this.group); } catch (e) { /* 忽略 */ }
    if (this.chart) { try { this.chart.destroy(); } catch (e2) { /* 忽略 */ } this.chart = null; }
    this.host.innerHTML = '';
  };

  // ---------- 供測試與外部查詢 ----------
  PlansPanel.prototype.isLoaded = function () { return this._loaded; };
  PlansPanel.prototype.getPlans = function () { return this.plans.slice(); };
  PlansPanel.prototype.getCurrentPrice = function () { return this.currentPrice; };
  PlansPanel.prototype.getSelectedId = function () { return this.selectedId; };
  PlansPanel.prototype.getStatus = function () { return { text: this.el.status.textContent, type: this._statusType }; };
  PlansPanel.prototype.getDrawnInfo = function () { return Object.assign({}, this._drawn); };

  global.PlansPanel = PlansPanel;
})(window);
