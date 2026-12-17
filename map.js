/**
 * map.js —— 地圖本體
 * 功能：點地圖設起點／終點（可拖曳、清除、交換）、速度比值拉桿、
 *       「規劃路線」呼叫 GAS action=route 並畫線，成功後發出 'youbike:routecreated'。
 *
 * route API（Web.gs）：
 *   請求  {action:'route', origin:{lat,lng}, dest:{lat,lng}, speedRatio}
 *   回應  {ok:true, coords:[[緯度,經度],...], km, apiMinutes, personalMinutes, speedRatio}
 *         {ok:false, error, code}
 * 以 text/plain 送出，避免 CORS 預檢請求。
 */
(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var LIMIT = { LAT: [20, 27], LNG: [118, 123], MIN_M: 10, MAX_M: 50000 };   // 與 Web.gs 一致

  // ---------- 地圖 ----------
  var map = L.map('map').setView(CFG.MAP_CENTER || [25.033, 121.5654], CFG.MAP_ZOOM || 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' +
      ' | 路線 <a href="https://openrouteservice.org/" target="_blank" rel="noopener">openrouteservice</a>'
  }).addTo(map);

  // ---------- 狀態 ----------
  var state = {
    origin: null,      // L.Marker
    dest: null,        // L.Marker
    line: null,        // L.Polyline
    route: null,       // 目前路線（與事件 payload 相同）
    loading: false,
    reqId: 0,          // 每次規劃或失效就 +1，用來忽略過期回應
    abort: null        // AbortController
  };

  // ---------- DOM ----------
  function $(id) { return document.getElementById(id); }
  var el = {
    originText: $('origin-text'), destText: $('dest-text'),
    swap: $('swap-btn'), clear: $('clear-btn'), plan: $('plan-btn'),
    ratio: $('ratio'), ratioText: $('ratio-text'), status: $('status'),
    summary: $('summary'), sumKm: $('sum-km'), sumApi: $('sum-api'), sumPersonal: $('sum-personal')
  };

  function setStatus(text, type) {
    el.status.textContent = text || '';
    el.status.className = type || '';
  }

  function fmtLL(ll) { return ll.lat.toFixed(5) + ', ' + ll.lng.toFixed(5); }

  function inTaiwan(ll) {
    return ll.lat >= LIMIT.LAT[0] && ll.lat <= LIMIT.LAT[1] &&
           ll.lng >= LIMIT.LNG[0] && ll.lng <= LIMIT.LNG[1];
  }

  function round5(n) { return Math.round(n * 1e5) / 1e5; }

  function updateUi() {
    el.originText.textContent = state.origin ? fmtLL(state.origin.getLatLng()) : '尚未設定';
    el.destText.textContent = state.dest ? fmtLL(state.dest.getLatLng()) : '尚未設定';
    var any = !!(state.origin || state.dest);
    el.swap.disabled = !any;
    el.clear.disabled = !any;
    el.plan.disabled = !(state.origin && state.dest) || state.loading;
    el.plan.textContent = state.loading ? '規劃中…' : '規劃路線';
  }

  // ---------- 標記 ----------
  function createMarker(role, ll) {
    var isOrigin = role === 'origin';
    var marker = L.marker(ll, {
      draggable: true,
      title: isOrigin ? '起點（可拖曳）' : '終點（可拖曳）',
      icon: L.divIcon({
        className: 'pin pin-' + role,
        html: '<span>' + (isOrigin ? '起' : '終') + '</span>',
        iconSize: [30, 30], iconAnchor: [15, 15]
      })
    }).addTo(map);
    marker.on('dragend', function () {
      var p = marker.getLatLng();
      if (!inTaiwan(p)) {                       // 拖到台灣以外就拉回原位附近的合法範圍
        marker.setLatLng([
          Math.min(Math.max(p.lat, LIMIT.LAT[0]), LIMIT.LAT[1]),
          Math.min(Math.max(p.lng, LIMIT.LNG[0]), LIMIT.LNG[1])
        ]);
        setStatus('座標必須在台灣範圍內，已調整。', 'error');
      }
      onPointsChanged();
    });
    return marker;
  }

  /** 放置（或移動）標記，不觸發後續更新 */
  function placeMarker(role, ll) {
    if (state[role]) state[role].setLatLng(ll);
    else state[role] = createMarker(role, ll);
  }

  function removeMarker(role) {
    if (state[role]) { map.removeLayer(state[role]); state[role] = null; }
  }

  /** 起終點有任何變動 → 舊路線失效 */
  function onPointsChanged() {
    clearRoute();
    updateUi();
  }

  /** 設定起點或終點。成功回傳 true */
  function setPoint(role, ll) {
    var p = { lat: Number(ll.lat), lng: Number(ll.lng) };
    if (!isFinite(p.lat) || !isFinite(p.lng) || !inTaiwan(p)) {
      setStatus('座標不在台灣範圍內，請重新選擇。', 'error');
      return false;
    }
    placeMarker(role, p);
    setStatus('', '');
    onPointsChanged();
    return true;
  }

  // ---------- 路線 ----------
  /** 移除路線並讓進行中的請求失效；原本有路線才發出 cleared 事件 */
  function clearRoute() {
    state.reqId++;
    if (state.abort) { state.abort.abort(); state.abort = null; }
    state.loading = false;
    if (state.line) { map.removeLayer(state.line); state.line = null; }
    el.summary.hidden = true;
    if (state.route) {
      state.route = null;
      map.fire('youbike:routecleared');
    }
  }

  function clearAll() {
    removeMarker('origin');
    removeMarker('dest');
    clearRoute();
    setStatus('', '');
    updateUi();
  }

  function swapPoints() {
    var a = state.origin ? state.origin.getLatLng() : null;
    var b = state.dest ? state.dest.getLatLng() : null;
    removeMarker('origin');
    removeMarker('dest');
    if (b) placeMarker('origin', b);
    if (a) placeMarker('dest', a);
    setStatus('', '');
    onPointsChanged();
  }

  function showSummary(r) {
    el.sumKm.textContent = r.km + ' 公里';
    el.sumApi.textContent = r.apiMinutes + ' 分鐘';
    el.sumPersonal.textContent = r.personalMinutes + ' 分鐘（比值 ' + Number(r.speedRatio).toFixed(2) + '）';
    el.summary.hidden = false;
  }

  /** 規劃路線；回傳 Promise<boolean>（是否成功），方便測試等待 */
  function plan() {
    if (!state.origin || !state.dest) { setStatus('請先設定起點與終點。', 'error'); return Promise.resolve(false); }
    if (state.loading) return Promise.resolve(false);
    if (!CFG.GAS_URL || /請貼上/.test(CFG.GAS_URL)) {
      setStatus('尚未設定 GAS 網址，請編輯 config.js。', 'error');
      return Promise.resolve(false);
    }

    var o = state.origin.getLatLng(), d = state.dest.getLatLng();
    var meters = o.distanceTo(d);
    if (meters < LIMIT.MIN_M) { setStatus('起點與終點太近。', 'error'); return Promise.resolve(false); }
    if (meters > LIMIT.MAX_M) {
      setStatus('起點與終點距離過遠（上限 ' + (LIMIT.MAX_M / 1000) + ' 公里）。', 'error');
      return Promise.resolve(false);
    }

    clearRoute();                                  // 清掉舊路線並讓舊請求失效
    var myId = state.reqId;
    var ctrl = new AbortController();
    state.abort = ctrl;
    state.loading = true;
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; ctrl.abort(); }, CFG.FETCH_TIMEOUT_MS || 40000);
    setStatus('正在規劃路線…', 'info');
    updateUi();

    var body = JSON.stringify({
      action: 'route',
      origin: { lat: round5(o.lat), lng: round5(o.lng) },
      dest: { lat: round5(d.lat), lng: round5(d.lng) },
      speedRatio: Number(el.ratio.value)
    });

    return fetch(CFG.GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // 不觸發 CORS 預檢
      body: body,
      signal: ctrl.signal
    })
      .then(function (res) {
        return res.json().catch(function () {
          throw new Error('伺服器回應格式錯誤，請確認 GAS 部署的存取權為「任何人」。');
        });
      })
      .then(function (data) {
        if (myId !== state.reqId) return false;            // 期間已被清除或改動，忽略
        if (!data || data.ok !== true) throw new Error((data && data.error) || '規劃失敗');
        if (!Array.isArray(data.coords) || data.coords.length < 2) throw new Error('回應缺少路線座標');

        state.line = L.polyline(data.coords, { color: '#1a73e8', weight: 5, opacity: 0.85 }).addTo(map);
        map.fitBounds(state.line.getBounds(), { padding: [40, 40] });
        state.route = {
          origin: { lat: round5(o.lat), lng: round5(o.lng) },
          dest: { lat: round5(d.lat), lng: round5(d.lng) },
          speedRatio: data.speedRatio,
          coords: data.coords,
          km: data.km,
          apiMinutes: data.apiMinutes,
          personalMinutes: data.personalMinutes
        };
        showSummary(state.route);
        setStatus('路線規劃完成。', 'ok');
        map.fire('youbike:routecreated', { route: state.route });
        return true;
      })
      .catch(function (err) {
        if (myId !== state.reqId) return false;
        var msg = (err && err.name === 'AbortError')
          ? (timedOut ? '伺服器回應逾時，請稍後再試。' : '已取消。')
          : (err && err.message ? err.message : '規劃失敗');
        if (err instanceof TypeError) msg = '無法連線到伺服器，請檢查網路或 GAS 網址。';
        setStatus(msg, 'error');
        return false;
      })
      .then(function (ok) {
        clearTimeout(timer);
        if (myId === state.reqId) { state.loading = false; state.abort = null; updateUi(); }
        return ok;
      });
  }

  // ---------- 事件綁定 ----------
  map.on('click', function (e) {
    if (state.loading) return;
    if (!state.origin) setPoint('origin', e.latlng);
    else if (!state.dest) setPoint('dest', e.latlng);
    else setStatus('起終點都已設定：可拖曳標記調整，或按「清除」重設。', 'info');
  });

  el.swap.addEventListener('click', swapPoints);
  el.clear.addEventListener('click', clearAll);
  el.plan.addEventListener('click', plan);

  el.ratio.addEventListener('input', function () {
    el.ratioText.textContent = Number(el.ratio.value).toFixed(2);
  });
  el.ratio.addEventListener('change', function () {   // 放開拉桿才處理，避免拖曳過程連續觸發
    if (state.route) {
      clearRoute();
      updateUi();
      setStatus('速度比值已變更，請重新按「規劃路線」。', 'info');
    }
  });

  // 版面改變（手機轉向、嵌入 iframe 縮放）時重算地圖尺寸
  window.addEventListener('resize', function () { map.invalidateSize(); });
  if (window.ResizeObserver) new ResizeObserver(function () { map.invalidateSize(); }).observe($('map'));

  // ---------- 外掛 ----------
  var plugin = null;
  try {
    plugin = new YouBikePlugin(map, { apiUrl: CFG.GAS_URL, container: '#plugin-root' });
  } catch (e) {
    console.error('YouBikePlugin 初始化失敗：', e);
  }

  updateUi();

  // 供 test.js 與後續步驟使用
  window.YouBikeApp = {
    map: map,
    plugin: plugin,
    setPoint: setPoint,
    swap: swapPoints,
    clearAll: clearAll,
    plan: plan,
    getRoute: function () { return state.route; },
    getPoints: function () {
      return {
        origin: state.origin ? state.origin.getLatLng() : null,
        dest: state.dest ? state.dest.getLatLng() : null
      };
    }
  };
})();
