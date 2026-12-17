/**
 * plans-chart.js —— 步驟 4d（4e 補強）：方案折線圖（Chart.js）
 *
 * X 軸 = 分鐘，Y 軸 = 累積公里（資料來自方案的 points：[[分鐘, 累積公里], ...]）。
 * 價格越貴顏色越深；下方有價格圖例。
 * 兩種顯示方式（可切換）：
 *   best  各價格最快：每個價格只畫耗時最短的一條
 *   price 目前價格全部：只畫目前價格的所有方案
 * 4e：點「資料點」或「線條上任何位置」（距離線段 8 px 內）都會呼叫 onSelect(planId)；
 *     游標移到線上也會變成手指。
 *
 * 用法：
 *   var chart = new PlansChart(container, { onSelect: function (id) {}, chartLib: 可選 });
 *   chart.setPlans(plans);  chart.setMode('best'|'price');  chart.setPrice(10);
 *   chart.setSelected(id);  chart.destroy();
 *   chart.hitTest(px, py)        畫布座標（CSS px）命中哪個方案，沒有回傳 null
 *   chart.getPixelFor(分鐘, 公里) 資料座標 → 畫布座標 {x, y}（測試用）
 *
 * 相依：Chart.js（全域 Chart，或用 options.chartLib 注入）。
 */
(function (global) {
  'use strict';

  var uid_ = 0;
  var HIT_PX = 8;                                              // 點線時的容許距離（像素）

  /** 價格 → 顏色：同一色相，越貴亮度越低（越深） */
  function priceColors_(prices) {
    var sorted = [], seen = {};
    prices.forEach(function (p) { if (!seen[p]) { seen[p] = 1; sorted.push(p); } });
    sorted.sort(function (a, b) { return a - b; });
    var n = sorted.length, map = {};
    sorted.forEach(function (p, i) {
      var L = n === 1 ? 42 : 64 - (42 * i) / (n - 1);          // 亮度 64% → 22%
      map[p] = 'hsl(210, 78%, ' + Math.round(L) + '%)';
    });
    return map;
  }

  /** 點到線段的最短距離（像素） */
  function distToSeg_(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    var t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    var cx = ax + t * dx, cy = ay + t * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }

  function PlansChart(container, options) {
    if (!(this instanceof PlansChart)) return new PlansChart(container, options);
    options = options || {};
    this.host = typeof container === 'string' ? document.querySelector(container) : container;
    if (!this.host) throw new Error('PlansChart：找不到容器');
    this.opt = { chartLib: options.chartLib || null, onSelect: options.onSelect || null };
    this.plans = [];
    this.prices = [];
    this.colors = {};
    this.mode = 'best';
    this.price = null;
    this.selectedId = null;
    this.chart = null;
    this._destroyed = false;
    this._build();
  }

  PlansChart.prototype._build = function () {
    var self = this, name = 'pc-mode-' + (++uid_);
    this.host.innerHTML =
      '<div class="pc">' +
        '<div class="pc-modes" role="radiogroup" aria-label="折線圖顯示方式">' +
          '<label><input type="radio" name="' + name + '" value="best" checked> 各價格最快</label>' +
          '<label><input type="radio" name="' + name + '" value="price"> 目前價格全部</label>' +
        '</div>' +
        '<div class="pc-wrap"><canvas></canvas></div>' +
        '<div class="pc-legend"></div>' +
        '<p class="pc-note muted"></p>' +
      '</div>';
    this.el = {
      canvas: this.host.querySelector('canvas'),
      legend: this.host.querySelector('.pc-legend'),
      note: this.host.querySelector('.pc-note')
    };
    Array.prototype.forEach.call(this.host.querySelectorAll('input[type=radio]'), function (r) {
      r.addEventListener('change', function () { if (r.checked) self.setMode(r.value); });
    });
  };

  // ---------- 對外操作 ----------
  PlansChart.prototype.setPlans = function (plans) {
    this.plans = (plans || []).filter(Boolean);
    var seen = {}, list = [];
    this.plans.forEach(function (p) { if (!seen[p.price]) { seen[p.price] = 1; list.push(p.price); } });
    list.sort(function (a, b) { return a - b; });
    this.prices = list;
    this.colors = priceColors_(list);
    if (this.price === null || list.indexOf(this.price) < 0) this.price = list.length ? list[0] : null;
    this._render();
  };

  PlansChart.prototype.setMode = function (mode) {
    if (mode !== 'best' && mode !== 'price') return false;
    this.mode = mode;
    Array.prototype.forEach.call(this.host.querySelectorAll('input[type=radio]'), function (r) {
      r.checked = r.value === mode;
    });
    this._render();
    return true;
  };

  PlansChart.prototype.setPrice = function (price) {
    this.price = Number(price);
    this._render();
  };

  /** 外部（表格、地圖）選取方案時呼叫；只重畫，不會再觸發 onSelect，避免來回呼叫 */
  PlansChart.prototype.setSelected = function (id) {
    this.selectedId = id || null;
    this._render();
  };

  PlansChart.prototype.getSelected = function () { return this.selectedId; };

  PlansChart.prototype.getColor = function (price) { return this.colors[price] || '#1a73e8'; };

  /** 目前（不含「補畫的選取方案」）會畫出的方案 id，測試用 */
  PlansChart.prototype.getVisibleIds = function () {
    return this._visible().map(function (p) { return p.id; });
  };

  /** 圖上實際的折線數（含補畫的選取方案）；Chart.js 未載入時為 0 */
  PlansChart.prototype.getDatasetCount = function () {
    return this.chart ? this.chart.data.datasets.length : 0;
  };

  /** 資料座標（分鐘, 公里）→ 畫布座標（CSS px） */
  PlansChart.prototype.getPixelFor = function (minutes, km) {
    if (!this.chart) return null;
    return { x: this.chart.scales.x.getPixelForValue(minutes), y: this.chart.scales.y.getPixelForValue(km) };
  };

  /**
   * 畫布座標命中哪個方案：先看每條折線的每一段線段，距離最近且 ≤ tol 像素者勝。
   * 單點的折線則算到該點的距離。
   * @return {string|null} planId
   */
  PlansChart.prototype.hitTest = function (px, py, tol) {
    if (!this.chart || !this.chart.scales || !this.chart.scales.x || !this.chart.scales.y) return null;
    var xs = this.chart.scales.x, ys = this.chart.scales.y;
    var limit = tol == null ? HIT_PX : tol, best = null, bestD = limit;
    this.chart.data.datasets.forEach(function (ds) {
      var pts = ds.data || [], i, d;
      if (pts.length === 1) {
        var ox = xs.getPixelForValue(pts[0].x), oy = ys.getPixelForValue(pts[0].y);
        d = Math.sqrt((px - ox) * (px - ox) + (py - oy) * (py - oy));
        if (d <= bestD) { bestD = d; best = ds.planId; }
        return;
      }
      for (i = 0; i < pts.length - 1; i++) {
        d = distToSeg_(px, py,
          xs.getPixelForValue(pts[i].x), ys.getPixelForValue(pts[i].y),
          xs.getPixelForValue(pts[i + 1].x), ys.getPixelForValue(pts[i + 1].y));
        if (d <= bestD) { bestD = d; best = ds.planId; }
      }
    });
    return best;
  };

  PlansChart.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this.chart) { try { this.chart.destroy(); } catch (e) { /* 忽略 */ } this.chart = null; }
    this.host.innerHTML = '';
  };

  // ---------- 內部 ----------
  PlansChart.prototype._visible = function () {
    var self = this, out = [];
    if (this.mode === 'best') {
      this.prices.forEach(function (p) {
        var best = null;
        self.plans.forEach(function (x) {
          if (x.price === p && (!best || x.minutes < best.minutes)) best = x;
        });
        if (best) out.push(best);
      });
    } else {
      var cur = this.price !== null ? this.price : this.prices[0];
      out = this.plans.filter(function (x) { return x.price === cur; });
    }
    return out;
  };

  PlansChart.prototype._find = function (id) {
    for (var i = 0; i < this.plans.length; i++) if (this.plans[i].id === id) return this.plans[i];
    return null;
  };

  PlansChart.prototype._ds = function (plan, selected, dashed) {
    var color = this.getColor(plan.price);
    return {
      label: plan.id, planId: plan.id,
      info: plan.price + ' 元｜' + plan.minutes + ' 分｜' + plan.km + ' km｜換車 ' + plan.swaps + ' 次',
      data: (plan.points || []).map(function (pt) { return { x: Number(pt[0]), y: Number(pt[1]) }; }),
      borderColor: color, backgroundColor: color,
      borderWidth: selected ? 5 : 2.5, borderDash: dashed ? [6, 4] : [],
      pointRadius: selected ? 4 : 2.5, pointHoverRadius: 5, pointHitRadius: 10,
      tension: 0, fill: false, order: selected ? 0 : 1
    };
  };

  PlansChart.prototype._render = function () {
    if (this._destroyed) return;
    var self = this;
    this._renderLegend();
    var C = this.opt.chartLib || global.Chart;
    if (!C) { this.el.note.textContent = '圖表套件（Chart.js）未載入，無法顯示折線圖。'; return; }
    if (!this.chart) this.chart = this._create(C);

    var vis = this._visible(), sets = [], selShown = false;
    vis.forEach(function (p) {
      var sel = p.id === self.selectedId;
      if (sel) selShown = true;
      sets.push(self._ds(p, sel, false));
    });
    if (!selShown && this.selectedId) {                       // 選取的不是最快的：補畫一條虛線
      var sp = this._find(this.selectedId);
      if (sp) sets.push(this._ds(sp, true, true));
    }
    this.chart.data.datasets = sets;
    this.chart.update('none');

    var cur = this.price !== null ? this.price : this.prices[0];
    var tail = '點折線（線上任何位置都可以），表格與地圖會跟著切換到該方案。';
    this.el.note.textContent = !this.plans.length ? '沒有可畫的方案。' :
      (this.mode === 'best'
        ? '每個價格各畫最快的一條；' + tail
        : cur + ' 元的全部方案（' + vis.length + ' 條）；' + tail);
  };

  PlansChart.prototype._renderLegend = function () {
    var self = this;
    if (!this.prices.length) { this.el.legend.innerHTML = ''; return; }
    var cur = this.price !== null ? this.price : this.prices[0];
    this.el.legend.innerHTML = this.prices.map(function (p) {
      var cls = 'pc-lg' + (self.mode === 'price' ? (p === cur ? ' pc-on' : ' pc-dim') : '');
      return '<span class="' + cls + '"><i style="background:' + self.colors[p] + '"></i>' + p + ' 元</span>';
    }).join('') + '<span class="pc-hint muted">越貴顏色越深</span>';
  };

  PlansChart.prototype._create = function (C) {
    var self = this;
    return new C(this.el.canvas, {
      type: 'line',
      data: { datasets: [] },
      options: {
        animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
        interaction: { mode: 'nearest', intersect: true },
        scales: {
          x: { type: 'linear', min: 0, title: { display: true, text: '時間（分鐘）' }, grid: { color: '#eceff1' } },
          y: { type: 'linear', min: 0, beginAtZero: true, title: { display: true, text: '累積公里' }, grid: { color: '#eceff1' } }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: function (items) { return items.length ? items[0].dataset.info : ''; },
              label: function (item) {
                var r = item.raw;
                return Math.round(r.x * 10) / 10 + ' 分，' + Math.round(r.y * 100) / 100 + ' km';
              }
            }
          }
        },
        onHover: function (evt, els) {
          if (!evt || !evt.native || !evt.native.target) return;
          var over = (els && els.length) || self.hitTest(evt.x, evt.y) !== null;
          evt.native.target.style.cursor = over ? 'pointer' : 'default';
        },
        onClick: function (evt, els, chart) {
          if (!self.opt.onSelect) return;
          var id = null;
          if (els && els.length) {                               // 先看是否點到資料點
            var ds = chart.data.datasets[els[0].datasetIndex];
            if (ds && ds.planId) id = ds.planId;
          }
          if (!id) id = self.hitTest(evt.x, evt.y);             // 再看是否點在線段上
          if (id) self.opt.onSelect(id);
        }
      }
    });
  };

  PlansChart.priceColors = priceColors_;
  global.PlansChart = PlansChart;
})(window);
