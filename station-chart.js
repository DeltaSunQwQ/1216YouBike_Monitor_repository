/**
 * station-chart.js —— 步驟 4c：側板站點資訊 + 今日「時間–狀態」階梯折線圖（Chart.js）
 *
 * 用法：
 *   var chart = new StationChart(container, { apiUrl, dwellMs: 300, cacheMs: 60000 });
 *   chart.preview(st)     滑鼠移入：先顯示基本資料，停留 dwellMs 才請求 history
 *   chart.select(st)      手機點一下／滑鼠點擊：立刻請求（同站 1 分鐘內走快取）
 *   chart.cancelPending() 滑鼠移出：取消尚未送出的請求
 *   chart.updateStation(st) 圖層資料更新時刷新數字（歷史快取過期才會重抓）
 *   chart.destroy()       移除圖表與側板內容、取消進行中的請求
 *
 * history 回應（Web.gs）：
 *   {ok, sno, sna, city, sarea, total, date, isToday, note,
 *    points:[{hhmm:'0005', time:'00:05', rent, ret, off, act}]}   act：1 營運、0 停用
 *
 * 圖表：Y 軸 = 狀態等級（0 暫停營運、1 無車可借、2 車位滿載、3 正常租借），
 *       X 軸 = 當天分鐘數（0–1440 線性軸，間距即真實時間）。
 *
 * 相依：stations-layer.js（classify、STATUS、_util）、Chart.js（全域 Chart）。
 * 測試用選項：options.request(body, signal) 可注入假資料。
 */
(function (global) {
  'use strict';

  function SL_() {
    if (!global.StationsLayer) throw new Error('StationChart：請先載入 stations-layer.js');
    return global.StationsLayer;
  }

  function pad2_(n) { return (n < 10 ? '0' : '') + n; }
  function fmtMin_(v) { v = Math.round(v); return pad2_(Math.floor(v / 60)) + ':' + pad2_(v % 60); }
  function hhmmToMin_(s) {
    s = ('0000' + String(s)).slice(-4);
    return Number(s.slice(0, 2)) * 60 + Number(s.slice(2, 4));
  }
  /** 台北現在時間（分鐘數）；Intl 不可用就退回瀏覽器本地時間 */
  function taipeiNowMin_() {
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date());
      var h = 0, m = 0;
      parts.forEach(function (p) {
        if (p.type === 'hour') h = Number(p.value) % 24;
        if (p.type === 'minute') m = Number(p.value);
      });
      return h * 60 + m;
    } catch (e) {
      var d = new Date();
      return d.getHours() * 60 + d.getMinutes();
    }
  }
  function shortName_(s) { return String(s || '').replace(/^YouBike2\.0_/, ''); }

  function StationChart(container, options) {
    if (!(this instanceof StationChart)) return new StationChart(container, options);
    var SL = SL_();
    options = options || {};
    this.host = typeof container === 'string' ? document.querySelector(container) : container;
    if (!this.host) throw new Error('StationChart：找不到容器');
    this.opt = {
      dwellMs: options.dwellMs == null ? 300 : options.dwellMs,
      cacheMs: options.cacheMs || 60000,
      timeoutMs: options.timeoutMs || 40000,
      chartLib: options.chartLib || null
    };
    var url = options.apiUrl;
    this.request = options.request ||
      ((url && !/請貼上/.test(url)) ? SL._util.makeRequest(url) : null);

    this.requestCount = 0;      // 實際送出 history 請求的次數（測試用）
    this.cache = {};            // sno → {at, data}
    this.inflight = {};         // sno → {abort}
    this.areaBySno = {};
    this.current = null;
    this._shownSno = null;      // 圖表目前畫的是哪一站
    this._timer = null;
    this._destroyed = false;
    this.chart = null;
    this._build();
  }

  StationChart.prototype._build = function () {
    this.host.innerHTML =
      '<div class="sc">' +
        '<p class="sc-empty muted">把滑鼠移到地圖上的站點（手機請點一下），即可查看即時狀態與今日變化。</p>' +
        '<div class="sc-card" hidden>' +
          '<div class="sc-head"><span class="sc-badge"></span><strong class="sc-name"></strong></div>' +
          '<div class="sc-area muted"></div>' +
          '<dl class="sc-grid">' +
            '<div><dt>總車格</dt><dd class="sc-total">-</dd></div>' +
            '<div><dt>停用</dt><dd class="sc-off">-</dd></div>' +
            '<div><dt>可借</dt><dd class="sc-rent">-</dd></div>' +
            '<div><dt>可還</dt><dd class="sc-ret">-</dd></div>' +
            '<div class="sc-wide"><dt>資料時間</dt><dd class="sc-time">-</dd></div>' +
          '</dl>' +
          '<div class="sc-chart-title">今日狀態變化</div>' +
          '<div class="sc-chart-wrap"><canvas></canvas></div>' +
          '<p class="sc-note muted"></p>' +
        '</div>' +
      '</div>';
    var q = this.host.querySelector.bind(this.host);
    this.el = {
      empty: q('.sc-empty'), card: q('.sc-card'), badge: q('.sc-badge'), name: q('.sc-name'),
      area: q('.sc-area'), total: q('.sc-total'), off: q('.sc-off'), rent: q('.sc-rent'),
      ret: q('.sc-ret'), time: q('.sc-time'), note: q('.sc-note'), canvas: q('canvas')
    };
  };

  // ---------- 對外操作 ----------
  /** 滑鼠移入：先顯示基本資料；停留 dwellMs 才請求 history（快取新鮮則直接畫圖，不請求） */
  StationChart.prototype.preview = function (st) {
    if (this._destroyed || !st) return;
    this._clearTimer();
    this._setCurrent(st);
    var hit = this._fresh(st.sno);
    if (hit) { if (this._shownSno !== st.sno) this._apply(st.sno, hit.data); return; }
    var self = this, sno = st.sno;
    this.el.note.textContent = '停留在站點上即可載入今日紀錄（手機請點一下）…';
    this._timer = setTimeout(function () { self._timer = null; self._load(sno); }, this.opt.dwellMs);
  };

  /** 點擊／手機點一下：立刻載入 */
  StationChart.prototype.select = function (st) {
    if (this._destroyed || !st) return;
    this._clearTimer();
    this._setCurrent(st);
    var hit = this._fresh(st.sno);
    if (hit) { if (this._shownSno !== st.sno) this._apply(st.sno, hit.data); return; }
    this._load(st.sno);
  };

  /** 滑鼠移出：取消尚未送出的請求（側板內容保留，方便閱讀） */
  StationChart.prototype.cancelPending = function () { this._clearTimer(); };

  /** 圖層資料更新：刷新目前這一站的數字；歷史快取過期才重抓 */
  StationChart.prototype.updateStation = function (st) {
    if (this._destroyed || !st || !this.current || this.current.sno !== st.sno) return;
    this.current = st;
    this._renderInfo(st);
    if (!this._fresh(st.sno)) this._load(st.sno);
  };

  StationChart.prototype.isLoaded = function (sno) { return !!this._fresh(String(sno)); };
  StationChart.prototype.getCached = function (sno) {
    var c = this.cache[String(sno)];
    return c ? c.data : null;
  };

  StationChart.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    this._clearTimer();
    var k;
    for (k in this.inflight) { try { this.inflight[k].abort(); } catch (e) { /* 忽略 */ } }
    this.inflight = {};
    if (this.chart) { try { this.chart.destroy(); } catch (e2) { /* 忽略 */ } this.chart = null; }
    this.host.innerHTML = '';
  };

  // ---------- 內部 ----------
  StationChart.prototype._clearTimer = function () {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  };

  StationChart.prototype._fresh = function (sno) {
    var c = this.cache[sno];
    return c && (Date.now() - c.at < this.opt.cacheMs) ? c : null;
  };

  StationChart.prototype._setCurrent = function (st) {
    var changed = !this.current || this.current.sno !== st.sno;
    this.current = st;
    this.el.empty.hidden = true;
    this.el.card.hidden = false;
    this._renderInfo(st);
    if (changed) this._clearChart();
  };

  StationChart.prototype._renderInfo = function (st) {
    var status = SL_().classify(st);
    this.el.badge.textContent = status.label;
    this.el.badge.style.background = status.color;
    this.el.name.textContent = shortName_(st.sna) || st.sno;
    this.el.area.textContent = this.areaBySno[st.sno] || '區域資訊隨今日紀錄載入';
    this.el.total.textContent = st.total;
    this.el.off.textContent = st.off;
    this.el.rent.textContent = st.rent;
    this.el.ret.textContent = st.ret;
    this.el.time.textContent = st.time || '-';
  };

  StationChart.prototype._clearChart = function () {
    this._shownSno = null;
    if (this.chart) { this.chart.data.datasets[0].data = []; this.chart.update('none'); }
  };

  /** 送出 history 請求；同站已在請求中就不重送 */
  StationChart.prototype._load = function (sno) {
    var self = this, SL = SL_();
    if (this._destroyed || this.inflight[sno]) return;
    if (!this.request) { this.el.note.textContent = '尚未設定 GAS 網址，請編輯 config.js。'; return; }
    this.requestCount++;
    this.el.note.textContent = '載入今日紀錄…';
    var call = SL._util.callApi(this.request, { action: 'history', sno: sno }, this.opt.timeoutMs);
    this.inflight[sno] = call;
    call.promise.then(function (data) {
      delete self.inflight[sno];
      if (self._destroyed) return;
      if (!data || data.ok !== true) throw new Error((data && data.error) || '歷史資料載入失敗');
      var now = Date.now();
      self.cache[sno] = { at: now, data: data };
      Object.keys(self.cache).forEach(function (k) {            // 順手清掉過期快取
        if (now - self.cache[k].at > self.opt.cacheMs * 3) delete self.cache[k];
      });
      self._apply(sno, data);
    }).catch(function (err) {
      delete self.inflight[sno];
      if (self._destroyed) return;
      if (self.current && self.current.sno === sno) self.el.note.textContent = '載入失敗：' + SL._util.errMsg(err);
    });
  };

  /** 把 history 結果套到畫面（只在該站仍是目前站時才畫） */
  StationChart.prototype._apply = function (sno, data) {
    this.areaBySno[sno] = [data.city, data.sarea].filter(Boolean).join(' ');
    if (!this.current || this.current.sno !== sno) return;
    this._renderInfo(this.current);
    this._drawChart(sno, data);
  };

  StationChart.prototype._drawChart = function (sno, data) {
    var SL = SL_();
    var C = this.opt.chartLib || global.Chart;
    if (!C) { this.el.note.textContent = '圖表套件（Chart.js）未載入，無法顯示圖表。'; return; }

    var raw = (data.points || []).map(function (p) {
      var st = SL.classify({ act: p.act, rent: p.rent, ret: p.ret });
      return { x: hhmmToMin_(p.hhmm), y: st.level, st: st, rent: p.rent, ret: p.ret, off: p.off, act: p.act, ghost: false };
    });
    // 今日資料：把最後狀態延伸到「現在」，讓目前狀態看得到
    if (data.isToday && raw.length) {
      var last = raw[raw.length - 1], nowMin = taipeiNowMin_();
      if (nowMin > last.x) {
        raw.push({ x: nowMin, y: last.y, st: last.st, rent: last.rent, ret: last.ret, off: last.off, act: last.act, ghost: true });
      }
    }

    if (!this.chart) this.chart = this._createChart(C);
    this.chart.data.datasets[0].data = raw;
    this.chart.update('none');
    this._shownSno = sno;

    var real = raw.filter(function (r) { return !r.ghost; }).length;
    this.el.note.textContent = data.note ||
      (real ? '共 ' + real + ' 筆紀錄（狀態或數量明顯變動時記錄，至少約每 20 分鐘一筆）'
            : '今日尚無紀錄');
  };

  StationChart.prototype._createChart = function (C) {
    var STATUS = SL_().STATUS;
    var names = [STATUS.OFF.label, STATUS.NOBIKE.label, STATUS.FULL.label, STATUS.OK.label];   // 索引 = level
    var colorOf = function (ctx) { return ctx.raw && ctx.raw.st ? ctx.raw.st.color : '#999'; };
    return new C(this.el.canvas, {
      type: 'line',
      data: { datasets: [{
        data: [],
        parsing: false,
        stepped: 'before',                       // 狀態維持到下一筆紀錄才改變
        borderWidth: 3,
        fill: false,
        pointRadius: function (ctx) { return ctx.raw && ctx.raw.ghost ? 0 : 3; },
        pointHoverRadius: 5,
        pointBackgroundColor: colorOf,
        pointBorderColor: colorOf,
        segment: { borderColor: function (ctx) { return ctx.p0.raw && ctx.p0.raw.st ? ctx.p0.raw.st.color : '#999'; } }
      }] },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        parsing: false,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        scales: {
          x: {
            type: 'linear', min: 0, max: 1440,
            ticks: { stepSize: 180, autoSkip: false, callback: function (v) { return fmtMin_(v); } },
            grid: { color: '#eceff1' }
          },
          y: {
            min: -0.4, max: 3.4,
            ticks: { stepSize: 1, callback: function (v) { return names[v] || ''; } },
            grid: { color: '#eceff1' }
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: function (items) { return items.length ? fmtMin_(items[0].raw.x) : ''; },
              label: function (item) {
                var r = item.raw;
                return [r.st.label + (r.ghost ? '（目前，沿用最近一筆）' : ''), '可借 ' + r.rent + '｜可還 ' + r.ret];
              }
            }
          }
        }
      }
    });
  };

  global.StationChart = StationChart;
})(window);
