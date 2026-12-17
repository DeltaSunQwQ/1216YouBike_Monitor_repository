/**
 * youbike-plugin.js —— 匯出 YouBikePlugin(map, {apiUrl, container?, request?})
 *
 * 功能：
 *   - 建立兩顆可各自開關的按鈕：「站點資訊查詢」「路徑推薦」與對應面板
 *   - 用事件接收地圖本體的路線狀態：
 *       map.fire('youbike:routecreated', { route })  → 啟用「路徑推薦」
 *       map.fire('youbike:routecleared')              → 停用並自動收合「路徑推薦」
 *   - 面板開關時發出 'youbike:panelchange'（{name, open}）
 *   - 【4c】開啟「站點資訊查詢」→ 建立站點圖層（canvas）與側板資訊／階梯圖；關閉時全部移除
 *   - 【4d】開啟「路徑推薦」→ 以目前路線呼叫 plan，顯示價格分頁、表格、折線圖、直達參考；
 *           點選方案會在地圖畫出各段與借還站；關閉或路線清除時全部移除
 *
 * route 物件格式（來自 action=route，coords 為 [緯度, 經度]）：
 *   { origin:{lat,lng}, dest:{lat,lng}, speedRatio, coords, km, apiMinutes, personalMinutes }
 *
 * 後續步驟可使用：
 *   plugin.panels.stations / plugin.panels.recommend  → 面板內容容器（HTMLElement）
 *   plugin.getRoute()                                  → 目前路線或 null
 *   plugin.apiUrl                                      → GAS 網址
 *   plugin.stationUi                                   → {layer, chart}（站點功能開啟時；否則 null）
 *   plugin.recommendUi                                 → {panel}（路徑推薦開啟時；否則 null）
 *   plugin.requestOverride                             → 測試用：指定後「路徑推薦」改用此請求函式（不連網）
 *   事件 'youbike:plansready'、'youbike:recommendrequest'（由 PlansPanel 發出）
 */
(function (global) {
  'use strict';

  var EVT = {
    CREATED: 'youbike:routecreated',
    CLEARED: 'youbike:routecleared',
    PANEL: 'youbike:panelchange',
    PLANS_READY: 'youbike:plansready',
    RECOMMEND: 'youbike:recommendrequest'
  };

  function YouBikePlugin(map, options) {
    if (!(this instanceof YouBikePlugin)) return new YouBikePlugin(map, options);
    if (!map || typeof map.on !== 'function' || typeof map.fire !== 'function') {
      throw new Error('YouBikePlugin：第一個參數必須是 Leaflet 地圖');
    }
    options = options || {};
    if (!options.apiUrl) throw new Error('YouBikePlugin：必須提供 apiUrl');

    this.map = map;
    this.apiUrl = options.apiUrl;
    this.requestOverride = options.request || null;
    this.route = null;
    this.panels = {};
    this.stationUi = null;
    this.recommendUi = null;
    this._open = { stations: false, recommend: false };
    this._btn = {};
    this._panelEl = {};

    this._handleCreated = this._onCreated.bind(this);
    this._handleCleared = this._onCleared.bind(this);

    this._build(options.container);
    map.on(EVT.CREATED, this._handleCreated);
    map.on(EVT.CLEARED, this._handleCleared);
  }

  // ---------- 建立 DOM ----------
  YouBikePlugin.prototype._build = function (container) {
    var host = typeof container === 'string' ? document.querySelector(container) : container;
    if (!host) host = document.getElementById('plugin-root');
    if (!host) host = this.map.getContainer().parentNode;   // 最後的備案
    this.host = host;

    host.innerHTML =
      '<div class="yb-plugin">' +
        '<div class="yb-tabs" role="group" aria-label="YouBike 功能">' +
          '<button type="button" class="yb-btn" data-key="stations" aria-pressed="false">站點資訊查詢</button>' +
          '<button type="button" class="yb-btn" data-key="recommend" aria-pressed="false" disabled>路徑推薦</button>' +
        '</div>' +
        '<p class="yb-tip">請先規劃路線，才能使用「路徑推薦」。</p>' +
        '<section class="yb-panel" data-panel="stations" hidden>' +
          '<h2>站點資訊查詢</h2><div class="yb-body"></div>' +
        '</section>' +
        '<section class="yb-panel" data-panel="recommend" hidden>' +
          '<h2>路徑推薦</h2><div class="yb-body"></div>' +
        '</section>' +
      '</div>';

    var self = this;
    ['stations', 'recommend'].forEach(function (key) {
      var btn = host.querySelector('.yb-btn[data-key="' + key + '"]');
      var panel = host.querySelector('.yb-panel[data-panel="' + key + '"]');
      self._btn[key] = btn;
      self._panelEl[key] = panel;
      self.panels[key] = panel.querySelector('.yb-body');
      btn.addEventListener('click', function () { self.toggle(key); });
    });
    this._tip = host.querySelector('.yb-tip');
  };

  // ---------- 站點功能（4c）----------
  /** 建立站點圖層與側板；任何失敗都只顯示在面板內，不影響按鈕開關 */
  YouBikePlugin.prototype._mountStations = function () {
    var self = this, body = this.panels.stations;
    this._unmountStations();
    if (!global.StationsLayer || !global.StationChart) {
      body.innerHTML = '<p class="muted">缺少 stations-layer.js 或 station-chart.js，請確認 index.html 的載入順序。</p>';
      return;
    }
    if (!this.apiUrl || /請貼上/.test(this.apiUrl)) {
      body.innerHTML = '<p class="muted">尚未設定 GAS 網址，請編輯 config.js。</p>';
      return;
    }
    var cfg = global.APP_CONFIG || {};
    var timeoutMs = cfg.FETCH_TIMEOUT_MS || 40000;

    var host = document.createElement('div');
    body.innerHTML = '';
    body.appendChild(host);

    var chart = new global.StationChart(host, { apiUrl: this.apiUrl, timeoutMs: timeoutMs, dwellMs: 300, cacheMs: 60000 });
    var layer = new global.StationsLayer(this.map, {
      apiUrl: this.apiUrl, timeoutMs: timeoutMs, refreshMs: 60000,
      onHover: function (st) { layer.setSelected(st.sno); chart.preview(st); },   // 停留 300ms 才請求
      onLeave: function () { chart.cancelPending(); },
      onSelect: function (st) { layer.setSelected(st.sno); chart.select(st); },   // 手機點一下：立刻載入
      onUpdate: function (st) { chart.updateStation(st); }
    });
    this.stationUi = { layer: layer, chart: chart, host: host };
    layer.start();
  };

  /** 移除圖層、圖例、側板與所有計時器／請求 */
  YouBikePlugin.prototype._unmountStations = function () {
    var ui = this.stationUi;
    this.stationUi = null;
    if (ui) {
      try { ui.layer.destroy(); } catch (e) { console.error(e); }
      try { ui.chart.destroy(); } catch (e2) { console.error(e2); }
    }
    if (this.panels.stations) this.panels.stations.innerHTML = '';
  };

  // ---------- 路徑推薦（4d）----------
  /** 建立推薦面板並呼叫 plan；任何失敗都只顯示在面板內，不影響按鈕開關 */
  YouBikePlugin.prototype._mountRecommend = function () {
    var body = this.panels.recommend;
    this._unmountRecommend();
    if (!global.PlansPanel || !global.PlansChart) {
      body.innerHTML = '<p class="muted">缺少 plans-panel.js 或 plans-chart.js，請確認 index.html 的載入順序。</p>';
      return;
    }
    var request = this.requestOverride || null;
    if (!request && (!this.apiUrl || /請貼上/.test(this.apiUrl))) {
      body.innerHTML = '<p class="muted">尚未設定 GAS 網址，請編輯 config.js。</p>';
      return;
    }
    if (!this.route) {
      body.innerHTML = '<p class="muted">請先規劃路線。</p>';
      return;
    }
    var cfg = global.APP_CONFIG || {};
    var host = document.createElement('div');
    body.innerHTML = '';
    body.appendChild(host);
    var panel = new global.PlansPanel(host, this.map, {
      apiUrl: this.apiUrl, request: request, route: this.route,
      timeoutMs: cfg.FETCH_TIMEOUT_MS || 40000
    });
    this.recommendUi = { panel: panel, host: host };
    panel.load();
  };

  /** 移除推薦面板、地圖上的方案圖層與進行中的請求 */
  YouBikePlugin.prototype._unmountRecommend = function () {
    var ui = this.recommendUi;
    this.recommendUi = null;
    if (ui) {
      try { ui.panel.destroy(); } catch (e) { console.error(e); }
    }
    if (this.panels.recommend) this.panels.recommend.innerHTML = '';
  };

  // ---------- 開關 ----------
  /** 回傳是否成功設定（沒有路線時開「路徑推薦」會失敗回傳 false） */
  YouBikePlugin.prototype._setOpen = function (key, open) {
    if (!(key in this._open)) return false;
    if (open && key === 'recommend' && !this.route) return false;
    if (this._open[key] === open) return true;
    this._open[key] = open;
    this._btn[key].setAttribute('aria-pressed', open ? 'true' : 'false');
    this._btn[key].classList.toggle('yb-active', open);
    this._panelEl[key].hidden = !open;
    if (key === 'stations') {
      try {
        if (open) this._mountStations(); else this._unmountStations();
      } catch (e) {
        console.error('站點功能錯誤：', e);
        this.panels.stations.innerHTML = '<p class="muted">站點功能初始化失敗：' + String(e && e.message || e) + '</p>';
      }
    }
    if (key === 'recommend') {
      try {
        if (open) this._mountRecommend(); else this._unmountRecommend();
      } catch (e3) {
        console.error('路徑推薦錯誤：', e3);
        this.panels.recommend.innerHTML = '<p class="muted">路徑推薦初始化失敗：' + String(e3 && e3.message || e3) + '</p>';
      }
    }
    this.map.fire(EVT.PANEL, { name: key, open: open });
    return true;
  };

  YouBikePlugin.prototype.open = function (key) { return this._setOpen(key, true); };
  YouBikePlugin.prototype.close = function (key) { return this._setOpen(key, false); };
  YouBikePlugin.prototype.toggle = function (key) { return this._setOpen(key, !this._open[key]); };
  YouBikePlugin.prototype.isOpen = function (key) { return !!this._open[key]; };
  YouBikePlugin.prototype.getRoute = function () { return this.route; };

  // ---------- 事件處理 ----------
  YouBikePlugin.prototype._onCreated = function (e) {
    if (!e || !e.route) return;
    this.route = e.route;
    this._btn.recommend.disabled = false;
    this._tip.hidden = true;
  };

  YouBikePlugin.prototype._onCleared = function () {
    this.route = null;
    this._setOpen('recommend', false);      // 路線沒了就自動收合（同時移除方案圖層）
    this._btn.recommend.disabled = true;
    this._tip.hidden = false;
  };

  /** 移除事件與 DOM（嵌入環境重新初始化時使用） */
  YouBikePlugin.prototype.destroy = function () {
    this.map.off(EVT.CREATED, this._handleCreated);
    this.map.off(EVT.CLEARED, this._handleCleared);
    this._unmountStations();
    this._unmountRecommend();
    if (this.host) this.host.innerHTML = '';
  };

  YouBikePlugin.EVENTS = EVT;
  global.YouBikePlugin = YouBikePlugin;
})(window);
