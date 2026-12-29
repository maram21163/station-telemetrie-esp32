/* =========================================================
   Environmental Telemetry — dashboard logic
   ========================================================= */

const API_URL = 'http://127.0.0.1:5000/latest';
const POLL_MS = 2000;
const HISTORY_LEN = 90; // raw buffer for sparklines + live overview chart (~3 min)

const COLOR = { ok: '#23998a', warn: '#d9a20b', danger: '#d14343' };

const ICONS = {
  temperature: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a3.5 3.5 0 1 1-4 0Z"/>',
  humidity:    '<path d="M12 2s6 7 6 11a6 6 0 1 1-12 0c0-4 6-11 6-11Z"/>',
  light:       '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>',
  pressure:    '<path d="M4 15a8 8 0 1 1 16 0"/><path d="M12 15 15 9"/><circle cx="12" cy="15" r="1"/>',
  airquality:  '<path d="M3 8h9a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12h13a2.5 2.5 0 1 1-2.5 2.5"/><path d="M3 16h7"/>'
};

// Metric registry. `zones` double as the industrial-gauge colour bands and
// the source of truth for live status (ok / warn / danger).
const METRICS = {
  temperature: {
    sensor: 'DHT22',
    label: 'Température', unit: '°C', accentVar: '--accent-temperature',
    gaugeMin: 0, gaugeMax: 50,
    zones: [{ from: 0, to: 15, level: 'warn' }, { from: 15, to: 28, level: 'ok' }, { from: 28, to: 35, level: 'warn' }, { from: 35, to: 50, level: 'danger' }],
    demoStart: 22, demoStep: 0.4
  },
  humidity: {
    sensor: 'DHT22',
    label: 'Humidité', unit: '%', accentVar: '--accent-humidity',
    gaugeMin: 0, gaugeMax: 100,
    zones: [{ from: 0, to: 30, level: 'warn' }, { from: 30, to: 70, level: 'ok' }, { from: 70, to: 100, level: 'warn' }],
    demoStart: 48, demoStep: 1.5
  },
  light: {
    sensor: 'BH1750',
    label: 'Lumière', unit: 'lx', accentVar: '--accent-light',
    gaugeMin: 0, gaugeMax: 1000,
    zones: [{ from: 0, to: 50, level: 'warn' }, { from: 50, to: 750, level: 'ok' }, { from: 750, to: 1000, level: 'warn' }],
    demoStart: 400, demoStep: 40
  },
  pressure: {
    sensor: 'BMP280',
    label: 'Pression', unit: 'hPa', accentVar: '--accent-pressure',
    gaugeMin: 950, gaugeMax: 1050,
    zones: [{ from: 950, to: 980, level: 'danger' }, { from: 980, to: 1030, level: 'ok' }, { from: 1030, to: 1050, level: 'warn' }],
    demoStart: 1013, demoStep: 0.6
  },
  airquality: {
    sensor: 'MQ-135',
    // MQ-135 is read through the ESP32 12-bit ADC (0–4095): raw gas level, not a calibrated AQI
    label: "Qualité de l'air", unit: 'ADC', accentVar: '--accent-airquality',
    gaugeMin: 0, gaugeMax: 4095,
    zones: [{ from: 0, to: 1500, level: 'ok' }, { from: 1500, to: 2500, level: 'warn' }, { from: 2500, to: 4095, level: 'danger' }],
    demoStart: 1200, demoStep: 40
  }
};

/* ---------- FIX: alias de clés tolérants aux variations du backend ----------
   Le backend peut renvoyer des noms de champs différents de ceux attendus
   (ex: "lightIntensity" au lieu de "light", "aqi" au lieu de "airquality").
   On liste ici, pour chaque métrique interne, toutes les clés possibles
   côté API (déjà normalisées en minuscules par `normalised` dans poll()). */
const KEY_ALIASES = {
  temperature: ['temperature', 'temp'],
  humidity:    ['humidity', 'humid'],
  light:       ['light', 'lightintensity', 'lux', 'luminosity', 'brightness'],
  pressure:    ['pressure', 'airpressure', 'baro', 'barometricpressure'],
  airquality:  ['airquality', 'aqi', 'air_quality', 'airqualityindex', 'mq135']
};

function findValue(normalised, key) {
  for (const alias of KEY_ALIASES[key]) {
    if (normalised[alias] !== undefined) return normalised[alias];
  }
  return undefined;
}

// History is kept at three resolutions per metric, mirroring how a real
// telemetry backend would downsample old data: 1h at 1-minute buckets,
// 24h at 5-minute buckets, 7d at 1-hour buckets.
const RANGE_CONFIGS = {
  '1h':  { bucketMs: 60 * 1000, count: 60 },
  '24h': { bucketMs: 5 * 60 * 1000, count: 288 },
  '7d':  { bucketMs: 60 * 60 * 1000, count: 168 }
};

const state = {
  history: {},         // key -> [{t, v}]  (raw, short window — sparklines + overview)
  buckets: {},          // key -> range -> [{t, v, _sum, _count}]
  status: {},          // key -> 'ok' | 'warn' | 'danger'
  activeKey: null,
  activeRange: '1h',
  detailChart: null,
  overviewChart: null,
  offlineStrikes: 0,
  demoMode: false,
  paused: false,
  dismissedSignature: null,
  lastSyncTime: null,
  saveCounter: 0
};

Object.keys(METRICS).forEach(key => { state.history[key] = []; ensureBuckets(key); });

function ensureBuckets(key) {
  if (!state.buckets[key]) state.buckets[key] = { '1h': [], '24h': [], '7d': [] };
}

/* ---------- deterministic synthetic seed (used only to pre-fill empty history) ---------- */
function smallNoise(t, amplitude) {
  const x = Math.sin(t * 0.0001) * 10000;
  return ((x - Math.floor(x)) - 0.5) * 2 * amplitude;
}
function syntheticValue(key, timestamp) {
  const hour = new Date(timestamp).getHours() + new Date(timestamp).getMinutes() / 60;
  const dayPhase = Math.sin(((hour - 6) / 24) * 2 * Math.PI); // peaks around midday
  switch (key) {
    case 'temperature': return 22 + dayPhase * 6 + smallNoise(timestamp, 1);
    case 'humidity':    return 55 - dayPhase * 15 + smallNoise(timestamp, 3);
    case 'light':       return Math.max(0, 500 + dayPhase * 480 + smallNoise(timestamp, 25));
    case 'pressure':    return 1013 + Math.sin(timestamp / (1000 * 60 * 60 * 13)) * 8 + smallNoise(timestamp, 1);
    case 'airquality':  return 1200 + Math.max(0, dayPhase) * 300 + smallNoise(timestamp, 60);
    default: return 0;
  }
}

function seedBucketsIfEmpty(key) {
  ensureBuckets(key);
  Object.entries(RANGE_CONFIGS).forEach(([range, cfg]) => {
    const arr = state.buckets[key][range];
    if (arr.length > 0) return;
    const now = Date.now();
    for (let i = cfg.count - 1; i >= 0; i--) {
      const t = Math.floor((now - i * cfg.bucketMs) / cfg.bucketMs) * cfg.bucketMs;
      const v = syntheticValue(key, t);
      arr.push({ t, v, _sum: v, _count: 1 });
    }
  });
}

function updateBuckets(key, value, timestamp) {
  ensureBuckets(key);
  Object.entries(RANGE_CONFIGS).forEach(([range, cfg]) => {
    const arr = state.buckets[key][range];
    const bucketStart = Math.floor(timestamp / cfg.bucketMs) * cfg.bucketMs;
    const last = arr[arr.length - 1];
    if (last && last.t === bucketStart) {
      last._sum += value;
      last._count += 1;
      last.v = last._sum / last._count;
    } else {
      arr.push({ t: bucketStart, v: value, _sum: value, _count: 1 });
      if (arr.length > cfg.count) arr.shift();
    }
  });
}

/* ---------- persistence ---------- */
const HISTORY_KEY = 'telemetry-history-v2';
const BUCKETS_KEY = 'telemetry-buckets-v2';

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    Object.keys(METRICS).forEach(key => {
      if (Array.isArray(parsed[key])) {
        state.history[key] = parsed[key].map(p => ({ t: new Date(p.t), v: p.v })).slice(-HISTORY_LEN);
      }
    });
  } catch (e) { /* corrupt or unavailable storage: start fresh */ }
}
function saveHistory() {
  try {
    const out = {};
    Object.keys(state.history).forEach(key => {
      out[key] = state.history[key].map(p => ({ t: p.t.toISOString(), v: p.v }));
    });
    localStorage.setItem(HISTORY_KEY, JSON.stringify(out));
  } catch (e) { /* storage full or unavailable: skip silently */ }
}

function loadBuckets() {
  try {
    const raw = localStorage.getItem(BUCKETS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    Object.keys(METRICS).forEach(key => {
      ensureBuckets(key);
      if (!parsed[key]) return;
      Object.keys(RANGE_CONFIGS).forEach(range => {
        if (Array.isArray(parsed[key][range])) {
          state.buckets[key][range] = parsed[key][range].map(p => ({ t: p.t, v: p.v, _sum: p.v, _count: 1 }));
        }
      });
    });
  } catch (e) { /* corrupt or unavailable storage: fall back to synthetic seed */ }
}
function saveBuckets() {
  try {
    const out = {};
    Object.keys(state.buckets).forEach(key => {
      out[key] = {};
      Object.keys(RANGE_CONFIGS).forEach(range => {
        out[key][range] = state.buckets[key][range].map(p => ({ t: p.t, v: round1(p.v) }));
      });
    });
    localStorage.setItem(BUCKETS_KEY, JSON.stringify(out));
  } catch (e) { /* storage full or unavailable: skip silently */ }
}

/* ---------- alert banner for sensors reading outside normal range ---------- */
function refreshAlertBanner() {
  const banner = document.getElementById('alertBanner');
  const text = document.getElementById('alertText');
  const dangerKeys = Object.entries(state.status).filter(([, s]) => s === 'danger').map(([k]) => k).sort();

  if (dangerKeys.length === 0) {
    banner.hidden = true;
    state.dismissedSignature = null;
    return;
  }
  const signature = dangerKeys.join(',');
  if (state.dismissedSignature === signature) { banner.hidden = true; return; }

  const names = dangerKeys.map(k => METRICS[k].label).join(', ');
  text.textContent = dangerKeys.length > 1
    ? `${names} sont en dehors de la plage normale.`
    : `${names} est en dehors de la plage normale.`;
  banner.hidden = false;
}

document.getElementById('alertDismiss').addEventListener('click', () => {
  const dangerKeys = Object.entries(state.status).filter(([, s]) => s === 'danger').map(([k]) => k).sort();
  state.dismissedSignature = dangerKeys.join(',');
  document.getElementById('alertBanner').hidden = true;
});

/* ---------- clock ---------- */
function updateDateTime() {
  const el = document.getElementById('date');
  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  const timeStr = now.toTimeString().split(' ')[0];
  el.textContent = `${dateStr} · ${timeStr}`;
}
setInterval(updateDateTime, 1000);
updateDateTime();

/* ---------- system status bar ---------- */
const STARTED_AT = Date.now();

function updateUptime() {
  const diff = Date.now() - STARTED_AT;
  const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
  const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
  document.getElementById('sysUptime').textContent = `${h}:${m}:${s}`;
}
setInterval(updateUptime, 1000);
updateUptime();

function updateSystemStatus() {
  const levels = Object.values(state.status);
  const overall = levels.includes('danger') ? 'danger' : levels.includes('warn') ? 'warn' : 'ok';
  const overallEl = document.getElementById('sysOverall');
  overallEl.className = `sys-value ${overall === 'ok' ? '' : overall}`;
  overallEl.innerHTML = `<span class="badge-dot"></span>${overall === 'ok' ? 'Opérationnel' : overall === 'warn' ? 'À surveiller' : 'Hors limites'}`;

  document.getElementById('sysSource').textContent = state.demoMode ? 'Simulation' : 'ESP32';
  document.getElementById('sysSensors').textContent = `${Object.keys(state.status).length} / ${Object.keys(METRICS).length}`;
  if (state.lastSyncTime) {
    document.getElementById('sysLastSync').textContent = state.lastSyncTime.toTimeString().split(' ')[0];
  }
}

/* ---------- industrial semi-circle gauge (pure SVG, redrawn on each update) ---------- */
function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}
function describeArc(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArcFlag = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x} ${end.y}`;
}
function valueToAngle(cfg, v) {
  const clamped = Math.max(cfg.gaugeMin, Math.min(cfg.gaugeMax, v));
  const frac = (clamped - cfg.gaugeMin) / (cfg.gaugeMax - cfg.gaugeMin);
  return -90 + frac * 180;
}
function statusForValue(cfg, v) {
  const zone = cfg.zones.find(z => v >= z.from && v <= z.to);
  return zone ? zone.level : 'ok';
}

function renderGaugeSVG(key, value) {
  const cfg = METRICS[key];
  const cx = 100, cy = 88, r = 64;

  const track = describeArc(cx, cy, r, -90, 90);
  const zones = cfg.zones.map(z => {
    const a1 = valueToAngle(cfg, z.from), a2 = valueToAngle(cfg, z.to);
    return `<path d="${describeArc(cx, cy, r, a1, a2)}" fill="none" stroke="${COLOR[z.level]}" stroke-width="8" opacity="0.9" stroke-linecap="butt"/>`;
  }).join('');

  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const v = cfg.gaugeMin + f * (cfg.gaugeMax - cfg.gaugeMin);
    const a = valueToAngle(cfg, v);
    const p1 = polarToCartesian(cx, cy, r + 9, a);
    const p2 = polarToCartesian(cx, cy, r + 1, a);
    return `<line class="gauge-tick" x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}"/>`;
  }).join('');

  const labelMin = polarToCartesian(cx, cy, r + 20, -90);
  const labelMax = polarToCartesian(cx, cy, r + 20, 90);
  const needleAngle = valueToAngle(cfg, value);
  const needleTip = polarToCartesian(cx, cy, r - 10, needleAngle);
  const statusColor = getComputedStyle(document.documentElement).getPropertyValue(cfg.accentVar).trim();

  return `
    <svg viewBox="0 0 200 116" preserveAspectRatio="xMidYMid meet">
      <path d="${track}" fill="none" stroke="#edf0f3" stroke-width="9"/>
      ${zones}
      ${ticks}
      <text class="gauge-tick-label" x="${labelMin.x.toFixed(1)}" y="${(labelMin.y + 14).toFixed(1)}" text-anchor="middle">${cfg.gaugeMin}</text>
      <text class="gauge-tick-label" x="${labelMax.x.toFixed(1)}" y="${(labelMax.y + 14).toFixed(1)}" text-anchor="middle">${cfg.gaugeMax}</text>
      <line class="gauge-needle" x1="${cx}" y1="${cy}" x2="${needleTip.x.toFixed(1)}" y2="${needleTip.y.toFixed(1)}"/>
      <circle class="gauge-hub" cx="${cx}" cy="${cy}" r="6" fill="${statusColor}"/>
    </svg>
  `;
}

/* ---------- build the sensor cards ---------- */
function buildCards() {
  const grid = document.getElementById('grid');
  grid.innerHTML = '';

  Object.entries(METRICS).forEach(([key, cfg]) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.key = key;
    card.style.setProperty('--card-accent', `var(${cfg.accentVar})`);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Voir l'historique : ${cfg.label}`);

    card.innerHTML = `
      <div class="card-head">
        <span class="card-icon"><svg viewBox="0 0 24 24">${ICONS[key]}</svg></span>
        <span class="card-title">
          <span class="card-label">${cfg.label}</span>
          <span class="card-chip">${cfg.sensor}</span>
        </span>
      </div>
      <div class="gauge-row">
        <div class="gauge" id="gauge-${key}"></div>
        <div class="readout">
          <div class="value-row">
            <div class="value" id="value-${key}">–<span class="unit">${cfg.unit}</span></div>
            <span class="trend" id="trend-${key}" aria-hidden="true"></span>
          </div>
          <div class="range" id="range-${key}">min – / max –</div>
        </div>
      </div>
      <div class="spark" id="spark-${key}">
        <svg viewBox="0 0 100 26" preserveAspectRatio="none">
          <polyline id="spark-line-${key}" points="" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </div>
    `;

    card.addEventListener('click', () => showDetail(key));
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(key); }
    });

    grid.appendChild(card);
    document.getElementById(`gauge-${key}`).innerHTML = renderGaugeSVG(key, cfg.gaugeMin);
  });
}

/* ---------- update a single metric ---------- */
function round1(n) { return Math.round(n * 10) / 10; }

function updateMetric(key, rawValue) {
  const cfg = METRICS[key];
  if (!cfg) return;
  let value = parseFloat(rawValue);
  if (Number.isNaN(value)) return;

  /* FIX: normalisation d'unité pour la pression.
     Si le backend envoie la pression en Pascals (ex: 101325) au lieu
     d'hectopascals (1013.25), on la convertit avant de l'utiliser.
     Un capteur qui renvoie une valeur bien au-dessus de l'échelle du
     gauge (950-1050 hPa) est un signe quasi certain d'unité différente. */
  if (key === 'pressure' && value > cfg.gaugeMax * 2) {
    value = value / 100; // Pa -> hPa
  }

  const status = statusForValue(cfg, value);
  state.status[key] = status;

  document.getElementById(`gauge-${key}`).innerHTML = renderGaugeSVG(key, value);
  document.getElementById(`value-${key}`).innerHTML = `${round1(value)}<span class="unit">${cfg.unit}</span>`;

  const hist = state.history[key];
  const previous = hist.length ? hist[hist.length - 1].v : value;
  const now = new Date();
  hist.push({ t: now, v: value });
  if (hist.length > HISTORY_LEN) hist.shift();
  updateBuckets(key, value, now.getTime());

  const values = hist.map(p => p.v);
  const min = Math.min(...values), max = Math.max(...values);
  document.getElementById(`range-${key}`).textContent = `min ${round1(min)} / max ${round1(max)}`;

  updateTrend(key, value, previous);
  updateSparkline(key, values, status);
  refreshAlertBanner();

  if (state.activeKey === key) refreshDetail(key);
}

function updateTrend(key, value, previous) {
  const el = document.getElementById(`trend-${key}`);
  const delta = value - previous;
  const epsilon = Math.abs(previous) * 0.002 + 0.01; // ignore noise-level change
  if (delta > epsilon) { el.textContent = '▲'; el.className = 'trend up'; }
  else if (delta < -epsilon) { el.textContent = '▼'; el.className = 'trend down'; }
  else { el.textContent = '–'; el.className = 'trend flat'; }
}

function updateSparkline(key, values, status) {
  const line = document.getElementById(`spark-line-${key}`);
  if (!line) return;
  const recent = values.slice(-24);
  const min = Math.min(...recent), max = Math.max(...recent);
  const span = max - min || 1;
  const stepX = 100 / Math.max(recent.length - 1, 1);
  const points = recent.map((v, i) => {
    const x = i * stepX;
    const y = 24 - ((v - min) / span) * 22 - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  line.setAttribute('points', points);
  line.setAttribute('stroke', getComputedStyle(document.documentElement).getPropertyValue(METRICS[key].accentVar).trim());
}

/* ---------- live overview chart (all sensors, normalised, real time) ---------- */
function buildOverviewChart() {
  const ctx = document.getElementById('overviewChart').getContext('2d');
  const datasets = Object.entries(METRICS).map(([key, cfg]) => ({
    key,
    label: cfg.label,
    data: [],
    borderColor: getComputedStyle(document.documentElement).getPropertyValue(cfg.accentVar).trim(),
    backgroundColor: 'transparent',
    borderWidth: 2,
    pointRadius: 0,
    tension: 0.3
  }));

  state.overviewChart = new Chart(ctx, {
    type: 'line',
    data: { labels: [], datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: { ticks: { color: '#8a94a1', maxTicksLimit: 6 }, grid: { color: 'rgba(16,24,40,0.07)' } },
        y: { min: 0, max: 100, ticks: { color: '#8a94a1', callback: v => v + '%' }, grid: { color: 'rgba(16,24,40,0.07)' } }
      },
      plugins: {
        legend: { position: 'bottom', labels: { color: '#5b6573', usePointStyle: true, pointStyle: 'circle', boxWidth: 10, font: { size: 11 } } },
        tooltip: { mode: 'index', intersect: false }
      }
    }
  });
}

function refreshOverviewChart() {
  if (!state.overviewChart) return;
  const anyKey = Object.keys(METRICS)[0];
  state.overviewChart.data.labels = state.history[anyKey].map(p => p.t.toTimeString().split(' ')[0]);
  state.overviewChart.data.datasets.forEach(ds => {
    const cfg = METRICS[ds.key];
    ds.data = state.history[ds.key].map(p => ((p.v - cfg.gaugeMin) / (cfg.gaugeMax - cfg.gaugeMin)) * 100);
  });
  state.overviewChart.update('none');
}

/* ---------- detail panel: 1h / 24h / 7d history ---------- */
function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const bigint = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  const r = (bigint >> 16) & 255, g = (bigint >> 8) & 255, b = bigint & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function formatterForRange(range) {
  if (range === '7d') return d => `${d.toLocaleDateString('fr-FR', { weekday: 'short' })} ${String(d.getHours()).padStart(2, '0')}:00`;
  return d => d.toTimeString().split(' ')[0].slice(0, 5);
}

/* ---------- prediction: naive linear-trend forecast over the visible window ----------
   This is a simple least-squares fit over the currently displayed bucket
   history, extrapolated a short distance forward. It is intentionally
   labelled as an "estimate" rather than a real forecasting model — it is
   meant to show the direction and rough magnitude of where a metric is
   heading, not to replace a proper time-series model on a real backend. */
function linearRegression(values) {
  const n = values.length;
  const sumX = (n * (n - 1)) / 2;
  const sumXX = values.reduce((a, _, i) => a + i * i, 0);
  const sumY = values.reduce((a, v) => a + v, 0);
  const sumXY = values.reduce((a, v, i) => a + i * v, 0);
  const denom = (n * sumXX - sumX * sumX) || 1;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;

  const meanY = sumY / n;
  const ssTot = values.reduce((a, v) => a + (v - meanY) ** 2, 0);
  const ssRes = values.reduce((a, v, i) => a + (v - (slope * i + intercept)) ** 2, 0);
  const r2 = ssTot === 0 ? 1 : Math.max(0, 1 - ssRes / ssTot);
  return { slope, intercept, r2 };
}

function computeForecast(arr, range) {
  const values = arr.map(p => p.v);
  const { slope, intercept, r2 } = linearRegression(values);
  const bucketMs = RANGE_CONFIGS[range].bucketMs;
  const lastT = arr[arr.length - 1].t;
  const steps = Math.max(5, Math.round(arr.length * 0.2));
  const points = [];
  for (let i = 1; i <= steps; i++) {
    const idx = values.length - 1 + i;
    points.push({ t: lastT + i * bucketMs, v: slope * idx + intercept });
  }
  return { points, slope, r2, horizonMs: steps * bucketMs };
}

function formatHorizon(ms) {
  const mins = ms / 60000;
  if (mins < 60) return `+${Math.round(mins)}m`;
  const hours = mins / 60;
  if (hours < 48) return `+${Math.round(hours)}h`;
  return `+${Math.round(hours / 24)}d`;
}

function showDetail(key) {
  state.activeKey = key;
  document.querySelectorAll('.card').forEach(c => c.classList.toggle('active', c.dataset.key === key));

  const panel = document.getElementById('detail');
  panel.classList.add('open');
  panel.setAttribute('aria-hidden', 'false');

  const cfg = METRICS[key];
  document.getElementById('detailEyebrow').textContent = `Historique · ${cfg.unit}`;
  document.getElementById('detailTitle').textContent = cfg.label;

  const ctx = document.getElementById('historyChart').getContext('2d');
  if (state.detailChart) state.detailChart.destroy();

  const accentColor = getComputedStyle(document.documentElement).getPropertyValue(cfg.accentVar).trim();

  state.detailChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Historique',
          data: [],
          borderColor: accentColor,
          backgroundColor: hexToRgba(accentColor, 0.15),
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.3,
          fill: true
        },
        {
          label: 'Prévision',
          data: [],
          borderColor: hexToRgba(accentColor, 0.8),
          backgroundColor: 'transparent',
          borderWidth: 2,
          borderDash: [6, 4],
          pointRadius: 0,
          tension: 0.3,
          fill: false
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: { ticks: { color: '#8a94a1', maxTicksLimit: 6 }, grid: { color: 'rgba(16,24,40,0.07)' } },
        y: { ticks: { color: '#8a94a1' }, grid: { color: 'rgba(16,24,40,0.07)' } }
      },
      plugins: {
        legend: {
          display: true, position: 'top', align: 'end',
          labels: { color: '#5b6573', usePointStyle: true, pointStyle: 'circle', boxWidth: 16, font: { size: 11 } }
        },
        tooltip: { intersect: false, mode: 'index' }
      }
    }
  });

  refreshDetail(key);
}

function refreshDetail(key) {
  const range = state.activeRange || '1h';
  const arr = (state.buckets[key] && state.buckets[key][range]) || [];
  if (!state.detailChart || arr.length === 0) return;

  const fmt = formatterForRange(range);
  const forecast = computeForecast(arr, range);

  const historyLabels = arr.map(p => fmt(new Date(p.t)));
  const forecastLabels = forecast.points.map(p => fmt(new Date(p.t)));
  state.detailChart.data.labels = [...historyLabels, ...forecastLabels];

  const historyData = [...arr.map(p => p.v), ...forecast.points.map(() => null)];
  const forecastData = arr.map(() => null);
  forecastData[arr.length - 1] = arr[arr.length - 1].v; // bridge the two lines
  forecast.points.forEach(p => forecastData.push(p.v));

  state.detailChart.data.datasets[0].data = historyData;
  state.detailChart.data.datasets[1].data = forecastData;
  state.detailChart.update('none');

  const values = arr.map(p => p.v);
  const cfg = METRICS[key];
  const current = values[values.length - 1];
  const min = Math.min(...values), max = Math.max(...values);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;

  document.getElementById('statCurrent').textContent = `${round1(current)} ${cfg.unit}`;
  document.getElementById('statMin').textContent = `${round1(min)} ${cfg.unit}`;
  document.getElementById('statMax').textContent = `${round1(max)} ${cfg.unit}`;
  document.getElementById('statAvg').textContent = `${round1(avg)} ${cfg.unit}`;

  const predicted = forecast.points[forecast.points.length - 1].v;
  const trendClass = forecast.slope > 0.001 ? 'up' : forecast.slope < -0.001 ? 'down' : 'flat';
  const trendArrow = trendClass === 'up' ? '▲' : trendClass === 'down' ? '▼' : '–';
  const forecastEl = document.getElementById('statForecast');
  forecastEl.textContent = `${round1(predicted)} ${cfg.unit} ${trendArrow}`;
  forecastEl.className = `stat-value ${trendClass}`;
  document.getElementById('statForecastLabel').textContent = `Prévision ${formatHorizon(forecast.horizonMs)}`;
  const confidence = forecast.r2 > 0.5 ? 'tendance nette' : forecast.r2 > 0.15 ? 'tendance faible' : 'surtout du bruit';
  document.getElementById('statForecastSub').textContent = `estimation linéaire · ${confidence}`;
}

function closeDetail() {
  state.activeKey = null;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  const panel = document.getElementById('detail');
  panel.classList.remove('open');
  panel.setAttribute('aria-hidden', 'true');
}
document.getElementById('closeDetail').addEventListener('click', closeDetail);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && state.activeKey) closeDetail();
});

document.querySelectorAll('.range-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    state.activeRange = btn.dataset.range;
    document.querySelectorAll('.range-tab').forEach(b => b.classList.toggle('active', b === btn));
    if (state.activeKey) refreshDetail(state.activeKey);
  });
});

/* ---------- CSV export for the metric + range currently in view ---------- */
document.getElementById('exportCsv').addEventListener('click', () => {
  const key = state.activeKey;
  if (!key) return;
  const cfg = METRICS[key];
  const range = state.activeRange || '1h';
  const arr = (state.buckets[key] && state.buckets[key][range]) || [];
  const rows = [['timestamp', `${cfg.label} (${cfg.unit})`, `range:${range}`]];
  arr.forEach(p => rows.push([new Date(p.t).toISOString(), round1(p.v)]));
  const csv = rows.map(r => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${key}-${range}-history.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

/* ---------- connection status ---------- */
function setConnStatus(online) {
  const el = document.getElementById('connStatus');
  const label = document.getElementById('connLabel');
  el.classList.toggle('online', online && !state.demoMode);
  el.classList.toggle('offline', !online);
  label.textContent = state.demoMode ? 'Données simulées' : online ? 'En direct' : 'Reconnexion…';
  document.getElementById('footerNote').textContent = state.demoMode
    ? 'ESP32 non connecté : valeurs simulées'
    : 'Mise à jour toutes les 2 s';
  document.getElementById('pipeline').classList.toggle('idle', !online && !state.demoMode);
}

/* ---------- live polling, with a graceful simulated fallback ---------- */
let demoValues = {};
Object.entries(METRICS).forEach(([key, cfg]) => { demoValues[key] = cfg.demoStart; });

function nextDemoValue(key) {
  const cfg = METRICS[key];
  const drift = (Math.random() - 0.5) * cfg.demoStep;
  demoValues[key] = Math.max(0, demoValues[key] + drift);
  return demoValues[key];
}

function finishPollCycle() {
  state.lastSyncTime = new Date();
  refreshOverviewChart();
  updateSystemStatus();
  saveHistory();
  state.saveCounter += 1;
  if (state.saveCounter % 15 === 0) saveBuckets(); // ~ every 30s
}

async function poll() {
  try {
    const res = await fetch(API_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    // normalise incoming keys (backend may send airQuality, AirQuality, etc.)
    const normalised = {};
    Object.entries(data).forEach(([k, v]) => { normalised[k.toLowerCase()] = v; });

    state.offlineStrikes = 0;
    state.demoMode = false;
    setConnStatus(true);

    /* FIX: on utilise findValue() (alias) au lieu d'une correspondance
       exacte de clé, et on log un avertissement clair si une métrique
       reste introuvable dans la réponse — plus de capteur figé en
       silence sur "-". */
    Object.keys(METRICS).forEach(key => {
      const value = findValue(normalised, key);
      if (value === undefined) {
        console.warn(`[telemetry] Aucune clé correspondante pour "${key}" dans la réponse API.`, 'Clés reçues:', Object.keys(normalised));
        return;
      }
      updateMetric(key, value);
    });

    finishPollCycle();
  } catch (err) {
    state.offlineStrikes += 1;
    setConnStatus(false);
    // after a couple of failed attempts, fall back to simulated data so the
    // dashboard stays demonstrable even without the Flask bridge running
    if (state.offlineStrikes >= 2) {
      state.demoMode = true;
      setConnStatus(false);
      Object.keys(METRICS).forEach(key => updateMetric(key, nextDemoValue(key)));
      finishPollCycle();
    }
  }
}

/* ---------- pause / resume live polling ---------- */
let pollTimer = null;

function startPolling() {
  poll();
  pollTimer = setInterval(poll, POLL_MS);
}

document.getElementById('pauseBtn').addEventListener('click', () => {
  state.paused = !state.paused;
  const btn = document.getElementById('pauseBtn');
  const label = document.getElementById('pauseLabel');
  const icon = document.getElementById('pauseIcon');

  document.getElementById('pipeline').classList.toggle('idle', state.paused);
  if (state.paused) {
    clearInterval(pollTimer);
    label.textContent = 'Reprendre';
    icon.innerHTML = '<path d="M7 5l12 7-12 7V5Z"/>';
    btn.setAttribute('aria-pressed', 'true');
  } else {
    label.textContent = 'Pause';
    icon.innerHTML = '<path d="M8 5v14M16 5v14" stroke-width="2.4" stroke-linecap="round"/>';
    btn.setAttribute('aria-pressed', 'false');
    startPolling();
  }
});

/* ---------- boot ---------- */
Chart.defaults.font.family = "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif";
loadHistory();
loadBuckets();
Object.keys(METRICS).forEach(seedBucketsIfEmpty);
buildCards();
buildOverviewChart();
startPolling();