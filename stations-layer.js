/**
 * stations-layer.js —— 步驟 4c：站點圖層（Leaflet canvas）
 *
 * 功能：
 *   - 向 GAS 取 action=stations，只把「目前視野內」的站點畫成 canvas 圓點（含 15% 緩衝）
 *   - 狀態分類（優先序）：暫停營運(灰,act!=1) > 無車可借(橘,rent=0) > 車位滿載(紅,ret=0) > 正常租借(綠)
 *   - 圖例（Leaflet 控制項）：各狀態站數、視野內站數、資料時間
 *   - 每 60 秒更新；分頁在背景時暫停，切回來若資料過舊會立刻更新
 *   - 滑鼠移入／移出／點擊站點時，呼叫 options 的 onHover / onLeave / onSelect
 *
 * 用法：
 *   var layer = new StationsLayer(map, {
 *     apiUrl: GAS 網址,
 *     onHover: function (st) {}, onLeave: function () {}, onSelect: function (st) {},
 *     onUpdate: function (st) {}      // 每次資料更新時，通知「目前被選取的站」的最新資料
 *   });
 *   layer.start();   layer.destroy();
 *
 * 測試用選項：options.request(body, signal) → Promise<回應 JSON>，可注入假資料，不連網。
 * 載入順序：必須在 station-chart.js 之前。
 */
(function (global) {
  'use strict';

  // ---------- 狀態定義 ----------
  var STATUS = {
    OFF:    { key: 'off',    label: '暫停營運', color: '#9e9e9e', level: 0 },
    NOBIKE: { key: 'nobike', label: '無車可借', color: '#f57c00', level: 1 },
    FULL:   { key: 'full',   label: '車位滿載', color: '#d93025', level: 2 },
    OK:     { key: 'ok',     label: '正常租借', color: '#2e9d4f', level: 3 }
  };
  var LEGEND_ORDER = ['off', 'nobike', 'full', 'ok'];

  /** 依優先序判斷狀態；需要欄位 act、rent、ret */
  function classify(s) {
    if (Number(s.act) !== 1) return STATUS.OFF;
    if (Number(s.rent) <= 0) return STATUS.NOBIKE;
    if (Number(s.ret) <= 0) return STATUS.FULL;
    return STATUS.OK;
  }

  // ---------- 共用請求工具（station-chart.js 也會用）----------
  /** 預設請求函式：POST text/plain，避免 CORS 預檢 */
  function makeRequest_(apiUrl) {
    return function (body, signal) {
      return fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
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

  function radiusFor_(zoom) {
    if (zoom >= 17) return 9;
    if (zoom >= 15) return 7;
    if (zoom >= 13) return 5;
    if (zoom >= 11) return 4;
    return 3;
  }

  // ---------- 類別 ----------
  function StationsLayer(map, options) {
    if (!(this instanceof StationsLayer)) return new StationsLayer(map, options);
    if (!map || typeof map.on !== 'function') throw new Error('StationsLayer：第一個參數必須是 Leaflet 地圖');
    options = options || {};
    this.map = map;
    this.opt = {
      refreshMs: options.refreshMs || 60000,
      timeoutMs: options.timeoutMs || 40000,
      onHover: options.onHover, onLeave: options.onLeave,
      onSelect: options.onSelect, onUpdate: options.onUpdate
    };
    var url = options.apiUrl;
    this.request = options.request ||
      ((url && !/請貼上/.test(url)) ? makeRequest_(url) : null);

    this.stations = [];
    this.bySno = {};
    this.counts = { off: 0, nobike: 0, full: 0, ok: 0 };
    this.dataAt = '';
    this.lastOkMs = 0;
    this.markers = {};
    this.ring = null;
    this.renderer = null;
    this._selectedSno = null;
    this._visibleExact = 0;
    this._zoom = null;
    this._started = false;
    this._fetching = false;
    this._abort = null;
    this._timer = null;
    this._lg = null;
    this._onMove = null;
    this._onVis = null;
  }

  StationsLayer.prototype.start = function () {
    if (this._started) return;
    var self = this;
    this._started = true;
    this.renderer = L.canvas({ padding: 0.3, tolerance: 5 });
    this._addLegend();

    this._onMove = function () { self._sync(); };
    this.map.on('moveend', this._onMove);
    this._onVis = function () {
      if (!document.hidden && Date.now() - self.lastOkMs >= self.opt.refreshMs) self.refresh();
    };
    document.addEventListener('visibilitychange', this._onVis);

    if (!this.request) {
      this._setStatus('尚未設定 GAS 網址，請編輯 config.js。', 'error');
      return;
    }
    this._setStatus('載入站點中…', '');
    this.refresh();
    this._timer = setInterval(function () {
      if (!document.hidden) self.refresh();
    }, this.opt.refreshMs);
  };

  /** 移除全部圖層、圖例、計時器與進行中的請求（可重複呼叫） */
  StationsLayer.prototype.destroy = function () {
    if (!this._started) return;
    this._started = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._abort) { this._abort(); this._abort = null; }
    if (this._onMove) this.map.off('moveend', this._onMove);
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    var sno;
    for (sno in this.markers) this.map.removeLayer(this.markers[sno]);
    this.markers = {};
    if (this.ring) { this.map.removeLayer(this.ring); this.ring = null; }
    if (this.renderer) { this.map.removeLayer(this.renderer); this.renderer = null; }
    if (this._lg && this._lg.control) this.map.removeControl(this._lg.control);
    this._lg = null;
    this.stations = []; this.bySno = {};
  };

  /** 抓一次站點資料；失敗時保留舊資料。回傳 Promise<boolean> */
  StationsLayer.prototype.refresh = function () {
    var self = this;
    if (!this._started || this._fetching || !this.request) return Promise.resolve(false);
    this._fetching = true;
    var call = callApi_(this.request, { action: 'stations' }, this.opt.timeoutMs);
    this._abort = call.abort;
    return call.promise
      .then(function (data) {
        if (!data || data.ok !== true) throw new Error((data && data.error) || '站點資料載入失敗');
        if (!Array.isArray(data.stations)) throw new Error('回應缺少 stations');
        if (!self._started) return false;
        self._applyData(data);
        return true;
      })
      .catch(function (err) {
        if (self._started) self._setStatus('更新失敗：' + errMsg_(err) + '（保留舊資料）', 'error');
        return false;
      })
      .then(function (ok) { self._fetching = false; self._abort = null; return ok; });
  };

  StationsLayer.prototype._applyData = function (data) {
    var list = [], by = {}, counts = { off: 0, nobike: 0, full: 0, ok: 0 };
    data.stations.forEach(function (s) {
      var lat = Number(s.lat), lng = Number(s.lng);
      if (!s || s.sno === undefined || s.sno === null || !isFinite(lat) || !isFinite(lng)) return;
      var o = Object.assign({}, s, { sno: String(s.sno), lat: lat, lng: lng });
      counts[classify(o).key]++;
      list.push(o);
      by[o.sno] = o;
    });
    this.stations = list; this.bySno = by; this.counts = counts;
    this.dataAt = data.dataAt || '';
    this.lastOkMs = Date.now();

    // 已存在的標記：更新顏色；站點已不在資料中就移除
    var sno, m, st, status;
    for (sno in this.markers) {
      m = this.markers[sno]; st = by[sno];
      if (!st) { this.map.removeLayer(m); delete this.markers[sno]; continue; }
      status = classify(st);
      if (m._statusKey !== status.key) { m._statusKey = status.key; m.setStyle({ fillColor: status.color }); }
    }
    this._sync();
    this._setStatus((this.dataAt ? '資料時間 ' + this.dataAt.slice(11) + '｜' : '') +
      '每 ' + Math.round(this.opt.refreshMs / 1000) + ' 秒更新', '');

    if (this._selectedSno && by[this._selectedSno] && this.opt.onUpdate) {
      this.opt.onUpdate(by[this._selectedSno]);
    }
  };

  /** 只保留視野內（含緩衝）的標記 */
  StationsLayer.prototype._sync = function () {
    if (!this._started) return;
    var self = this;
    var view = this.map.getBounds();
    var padded = view.pad(0.15);
    var zoom = this.map.getZoom();
    var radius = radiusFor_(zoom);
    var inView = {}, exact = 0, i, st, sno;

    for (i = 0; i < this.stations.length; i++) {
      st = this.stations[i];
      if (!padded.contains([st.lat, st.lng])) continue;
      inView[st.sno] = true;
      if (view.contains([st.lat, st.lng])) exact++;
      if (!this.markers[st.sno]) this.markers[st.sno] = this._makeMarker(st, radius);
    }
    for (sno in this.markers) {
      if (!inView[sno]) { this.map.removeLayer(this.markers[sno]); delete this.markers[sno]; }
    }
    if (zoom !== this._zoom) {                      // 縮放後調整圓點大小
      this._zoom = zoom;
      for (sno in this.markers) this.markers[sno].setRadius(radius);
      if (this.ring) this.ring.setRadius(radius + 5);
    }
    if (this.ring) this.ring.bringToFront();
    this._visibleExact = exact;
    this._updateLegend();
  };

  StationsLayer.prototype._makeMarker = function (st, radius) {
    var self = this, status = classify(st);
    var m = L.circleMarker([st.lat, st.lng], {
      renderer: this.renderer, radius: radius,
      weight: 1, color: '#ffffff', opacity: 0.9,
      fillColor: status.color, fillOpacity: 0.92,
      bubblingMouseEvents: false              // 避免點站點時觸發 map.js 的「設起終點」
    });
    m._sno = st.sno;
    m._statusKey = status.key;
    m.on('mouseover', function (e) {
      L.DomEvent.stopPropagation(e);
      var cur = self.bySno[m._sno];
      if (cur && self.opt.onHover) self.opt.onHover(cur);
    });
    m.on('mouseout', function (e) {
      L.DomEvent.stopPropagation(e);
      if (self.opt.onLeave) self.opt.onLeave();
    });
    m.on('click', function (e) {
      L.DomEvent.stopPropagation(e);
      var cur = self.bySno[m._sno];
      if (cur && self.opt.onSelect) self.opt.onSelect(cur);
    });
    return m.addTo(this.map);
  };

  /** 在指定站點外圍畫一圈黑框（傳 null 取消） */
  StationsLayer.prototype.setSelected = function (sno) {
    this._selectedSno = sno ? String(sno) : null;
    var st = this._selectedSno ? this.bySno[this._selectedSno] : null;
    if (!st || !this._started) {
      if (this.ring) { this.map.removeLayer(this.ring); this.ring = null; }
      return;
    }
    var ll = [st.lat, st.lng];
    if (!this.ring) {
      this.ring = L.circleMarker(ll, {
        renderer: this.renderer, radius: radiusFor_(this.map.getZoom()) + 5,
        color: '#202124', weight: 2, fill: false, interactive: false
      }).addTo(this.map);
    } else {
      this.ring.setLatLng(ll);
    }
    this.ring.bringToFront();
  };

  // ---------- 圖例 ----------
  StationsLayer.prototype._addLegend = function () {
    var self = this;
    var control = L.control({ position: 'bottomleft' });
    control.onAdd = function () {
      var div = L.DomUtil.create('div', 'sl-legend');
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      var rows = LEGEND_ORDER.map(function (k) {
        var s = k === 'off' ? STATUS.OFF : k === 'nobike' ? STATUS.NOBIKE : k === 'full' ? STATUS.FULL : STATUS.OK;
        return '<div class="sl-row"><span class="sl-sw" style="background:' + s.color + '"></span>' +
               '<span class="sl-name">' + s.label + '</span><b class="sl-cnt" data-k="' + k + '">0</b></div>';
      }).join('');
      div.innerHTML = '<div class="sl-title">站點狀態</div>' + rows +
        '<div class="sl-view"></div><div class="sl-msg"></div>';
      self._lg = { control: control, root: div, cnt: {}, view: div.querySelector('.sl-view'), msg: div.querySelector('.sl-msg') };
      LEGEND_ORDER.forEach(function (k) { self._lg.cnt[k] = div.querySelector('.sl-cnt[data-k="' + k + '"]'); });
      return div;
    };
    control.addTo(this.map);
  };

  StationsLayer.prototype._updateLegend = function () {
    if (!this._lg) return;
    var self = this;
    LEGEND_ORDER.forEach(function (k) { self._lg.cnt[k].textContent = self.counts[k]; });
    this._lg.view.textContent = '視野內 ' + this._visibleExact + ' 站／共 ' + this.stations.length + ' 站';
  };

  StationsLayer.prototype._setStatus = function (text, type) {
    if (!this._lg) return;
    this._lg.msg.textContent = text;
    this._lg.msg.className = 'sl-msg' + (type ? ' ' + type : '');
  };

  // ---------- 供測試與外部查詢 ----------
  StationsLayer.prototype.getStation = function (sno) { return this.bySno[String(sno)] || null; };
  StationsLayer.prototype.getStations = function () { return this.stations.slice(); };
  /** 目前視野內（不含緩衝）的站點 */
  StationsLayer.prototype.getVisibleStations = function () {
    var view = this.map.getBounds();
    return this.stations.filter(function (s) { return view.contains([s.lat, s.lng]); });
  };
  StationsLayer.prototype.visibleCount = function () { return this._visibleExact; };
  StationsLayer.prototype.markerCount = function () { return Object.keys(this.markers).length; };
  StationsLayer.prototype.markerColor = function (sno) {
    var m = this.markers[String(sno)];
    return m ? m.options.fillColor : null;
  };

  StationsLayer.STATUS = STATUS;
  StationsLayer.classify = classify;
  StationsLayer._util = { makeRequest: makeRequest_, callApi: callApi_, errMsg: errMsg_ };
  global.StationsLayer = StationsLayer;
})(window);
