// ─── State ───────────────────────────────────────────────────────────────────

const AppState = (() => {
  const STORAGE_KEY = 'adoptimizer_v1';
  let _state = {
    selectedPlatforms: [],
    ecommercePlatform: '',
    uploadedFiles: {},       // { platformId: [{ name, dataUrl }] }
    analysisComplete: false,
    completedSteps: [],      // array of step IDs
    currentView: 'home'
  };

  function load() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) _state = Object.assign(_state, JSON.parse(saved));
    } catch (e) { /* ignore */ }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_state));
    } catch (e) { /* ignore quota errors */ }
  }

  function get(key) { return _state[key]; }

  function set(key, value) {
    _state[key] = value;
    save();
  }

  function reset() {
    localStorage.removeItem(STORAGE_KEY);
    _state = { selectedPlatforms:[], ecommercePlatform:'', uploadedFiles:{},
      analysisComplete:false, completedSteps:[], currentView:'home' };
  }

  return { load, save, get, set, reset };
})();

// ─── Router ───────────────────────────────────────────────────────────────────

const Router = (() => {
  const handlers = {};

  function on(viewId, fn) { handlers[viewId] = fn; }

  function navigate(viewId) {
    document.querySelectorAll('.view').forEach(v => {
      v.classList.remove('view--active');
      v.setAttribute('aria-hidden', 'true');
    });
    const target = document.getElementById('view-' + viewId);
    if (target) {
      target.classList.add('view--active');
      target.setAttribute('aria-hidden', 'false');
    }
    const nav = document.getElementById('main-nav');
    if (viewId === 'home') {
      nav.classList.add('nav--hidden');
    } else {
      nav.classList.remove('nav--hidden');
      document.querySelectorAll('.nav-link').forEach(l => {
        l.classList.toggle('nav-link--active', l.dataset.view === viewId);
      });
    }
    AppState.set('currentView', viewId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (handlers[viewId]) handlers[viewId]();
  }

  return { navigate, on };
})();

// ─── Score Engine ─────────────────────────────────────────────────────────────

const ScoreEngine = (() => {
  const PLATFORM_WEIGHTS = {
    google_ads: 0.40, ga4: 0.20, search_console: 0.20, merchant_centre: 0.20
  };

  function getPlatformSteps(platformId) {
    const rules = OPTIMIZATION_RULES[platformId];
    if (!rules) return [];
    return rules.categories.flatMap(c => c.steps);
  }

  function calculatePlatformScore(platformId) {
    const steps = getPlatformSteps(platformId);
    if (!steps.length) return 0;
    const completed = new Set(AppState.get('completedSteps'));

    // Split into priority tiers: critical+high = 60%, medium+low = 40%
    const tierA = steps.filter(s => s.priority === 'critical' || s.priority === 'high');
    const tierB = steps.filter(s => s.priority === 'medium' || s.priority === 'low');

    const totalA = tierA.reduce((s, x) => s + x.impactPoints, 0);
    const totalB = tierB.reduce((s, x) => s + x.impactPoints, 0);
    const doneA  = tierA.filter(s => completed.has(s.id)).reduce((s, x) => s + x.impactPoints, 0);
    const doneB  = tierB.filter(s => completed.has(s.id)).reduce((s, x) => s + x.impactPoints, 0);

    const scoreA = totalA > 0 ? (doneA / totalA) * 60 : 60;
    const scoreB = totalB > 0 ? (doneB / totalB) * 40 : 40;

    return Math.round(scoreA + scoreB);
  }

  function calculateOverallScore() {
    const platforms = AppState.get('selectedPlatforms');
    if (!platforms.length) return 0;
    let weightSum = 0, scoreSum = 0;
    platforms.forEach(p => {
      const w = PLATFORM_WEIGHTS[p] || (1 / platforms.length);
      scoreSum += calculatePlatformScore(p) * w;
      weightSum += w;
    });
    return Math.round(scoreSum / weightSum);
  }

  function getScoreColor(score) {
    if (score >= 75) return '#34A853';
    if (score >= 50) return '#FBBC05';
    return '#EA4335';
  }

  function getScoreLabel(score) {
    if (score >= 75) return 'Good';
    if (score >= 50) return 'Average';
    if (score >= 25) return 'Needs Work';
    return 'Poor';
  }

  return { calculatePlatformScore, calculateOverallScore, getScoreColor, getScoreLabel, getPlatformSteps };
})();

// ─── Prediction Engine ────────────────────────────────────────────────────────

const PredictionEngine = (() => {
  function getMaxDeltas(platforms) {
    const maxes = {};
    platforms.forEach(pid => {
      const steps = ScoreEngine.getPlatformSteps(pid);
      steps.forEach(s => {
        if (!s.predictionDeltas) return;
        Object.entries(s.predictionDeltas).forEach(([k, v]) => {
          maxes[k] = (maxes[k] || 0) + Math.abs(v);
        });
      });
    });
    return maxes;
  }

  function getCurrentDeltas(platforms) {
    const completed = new Set(AppState.get('completedSteps'));
    const totals = {};
    platforms.forEach(pid => {
      const steps = ScoreEngine.getPlatformSteps(pid);
      steps.filter(s => completed.has(s.id)).forEach(s => {
        if (!s.predictionDeltas) return;
        Object.entries(s.predictionDeltas).forEach(([k, v]) => {
          totals[k] = (totals[k] || 0) + v;
        });
      });
    });
    return totals;
  }

  function getPredictions(platforms) {
    const current = getCurrentDeltas(platforms);
    const maxes   = getMaxDeltas(platforms);

    // Collect which metrics are relevant for selected platforms
    const relevantMetrics = new Set();
    platforms.forEach(p => {
      (PLATFORM_PREDICTIONS[p] || []).forEach(m => relevantMetrics.add(m));
    });

    return Array.from(relevantMetrics).map(metricId => {
      const baseline = PREDICTION_BASELINES[metricId];
      if (!baseline) return null;
      const current_val = current[metricId] || 0;
      const max_val = maxes[metricId] || 1;
      const pct = Math.min(100, Math.round((Math.abs(current_val) / max_val) * 100));
      return {
        id: metricId,
        label: baseline.label,
        icon: baseline.icon,
        color: baseline.color,
        direction: baseline.direction,
        currentDelta: Math.abs(current_val),
        maxDelta: max_val,
        pct
      };
    }).filter(Boolean);
  }

  return { getPredictions };
})();

// ─── Predictions HTML builder ─────────────────────────────────────────────────

function buildPredictionsHTML(preds) {
  if (!preds.length) return '<p style="font-size:.8rem;color:var(--text-3)">Complete steps to see predictions.</p>';
  return preds.map(p => {
    const sign = p.direction === 'down' ? '−' : '+';
    const display = p.currentDelta > 0 ? `${sign}${Math.round(p.currentDelta)}%` : '—';
    const max_display = `${sign}${Math.round(p.maxDelta)}% potential`;
    return `
      <div class="pred-row">
        <span class="pred-icon">${p.icon}</span>
        <div class="pred-body">
          <div class="pred-top">
            <span class="pred-label">${p.label}</span>
            <span class="pred-value" style="color:${p.color}">${display}</span>
          </div>
          <div class="pred-track">
            <div class="pred-fill" style="width:${p.pct}%; background:${p.color}"></div>
          </div>
          <span class="pred-max">${max_display} when all steps done</span>
        </div>
      </div>`;
  }).join('');
}

// ─── SVG Gauge Helper ─────────────────────────────────────────────────────────

function buildGaugeSVG(score, color, size, labelText) {
  const R = size === 'lg' ? 46 : 32;
  const C = 2 * Math.PI * R;
  const vb = size === 'lg' ? 120 : 80;
  const cx = vb / 2, cy = vb / 2;
  const sw = size === 'lg' ? 8 : 6;
  const offset = C * (1 - score / 100);
  const scoreSize = size === 'lg' ? '1.5rem' : '1rem';
  const labelSize = size === 'lg' ? '0.6rem' : '0.5rem';

  return `<svg viewBox="0 0 ${vb} ${vb}" width="${vb}" height="${vb}" aria-hidden="true">
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#e8eaed" stroke-width="${sw}"/>
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${color}" stroke-width="${sw}"
      stroke-linecap="round"
      stroke-dasharray="${C}"
      stroke-dashoffset="${offset}"
      transform="rotate(-90 ${cx} ${cy})"
      style="transition: stroke-dashoffset 1s ease, stroke 0.5s ease"/>
    <text x="${cx}" y="${cy}" dominant-baseline="central" text-anchor="middle"
      fill="${color}" font-weight="700" font-size="${scoreSize}" font-family="Inter,sans-serif">${score}</text>
    ${labelText ? `<text x="${cx}" y="${cy + (size === 'lg' ? 16 : 11)}" dominant-baseline="central" text-anchor="middle"
      fill="#5f6368" font-size="${labelSize}" font-family="Inter,sans-serif">${labelText}</text>` : ''}
  </svg>`;
}

function animateCounter(el, from, to, duration) {
  const start = performance.now();
  function step(now) {
    const t = Math.min(1, (now - start) / duration);
    const ease = t < 0.5 ? 2*t*t : -1+(4-2*t)*t;
    el.textContent = Math.round(from + (to - from) * ease);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// ─── View: Home ───────────────────────────────────────────────────────────────

function renderHome() {
  // Static, nothing to render
}

// ─── View: Setup ─────────────────────────────────────────────────────────────

let _setupStep = 1;

function initSetup() {
  _setupStep = 1;
  showSetupStep(1);

  // Restore any previously selected platforms
  const saved = AppState.get('selectedPlatforms');
  document.querySelectorAll('.platform-card').forEach(card => {
    card.classList.toggle('platform-card--selected', saved.includes(card.dataset.platform));
  });
  updateSetupNext();

  const savedEcom = AppState.get('ecommercePlatform');
  document.querySelectorAll('.ecom-card').forEach(card => {
    card.classList.toggle('ecom-card--selected', card.dataset.ecom === savedEcom);
  });
  updateSetupFinish();
}

function showSetupStep(step) {
  _setupStep = step;
  document.querySelectorAll('.setup-step').forEach((el, i) => {
    el.classList.toggle('setup-step--active', i + 1 === step);
  });
  document.querySelectorAll('.progress-dot').forEach((el, i) => {
    el.classList.toggle('progress-dot--active', i + 1 === step);
    el.classList.toggle('progress-dot--done', i + 1 < step);
  });
}

function togglePlatform(el) {
  el.classList.toggle('platform-card--selected');
  const selected = Array.from(document.querySelectorAll('.platform-card--selected'))
    .map(c => c.dataset.platform);
  AppState.set('selectedPlatforms', selected);
  updateSetupNext();
}

function updateSetupNext() {
  const btn = document.getElementById('btn-next');
  if (btn) btn.disabled = AppState.get('selectedPlatforms').length === 0;
}

function selectEcom(el) {
  document.querySelectorAll('.ecom-card').forEach(c => c.classList.remove('ecom-card--selected'));
  el.classList.add('ecom-card--selected');
  AppState.set('ecommercePlatform', el.dataset.ecom);
  updateSetupFinish();
}

function updateSetupFinish() {
  const btn = document.getElementById('btn-finish');
  if (btn) btn.disabled = !AppState.get('ecommercePlatform');
}

function goSetupStep2() {
  if (!AppState.get('selectedPlatforms').length) return;
  showSetupStep(2);
}

function goSetupStep1() {
  showSetupStep(1);
}

function finishSetup() {
  if (!AppState.get('ecommercePlatform')) return;
  Router.navigate('upload');
}

// ─── View: Upload ─────────────────────────────────────────────────────────────

function renderUpload() {
  const platforms = AppState.get('selectedPlatforms');
  const ecom = AppState.get('ecommercePlatform');
  const uploads = AppState.get('uploadedFiles') || {};
  const container = document.getElementById('upload-zones');
  if (!container) return;

  container.innerHTML = platforms.map(pid => {
    const meta = PLATFORM_META[pid];
    if (!meta) return '';
    const hint = ECOMMERCE_HINTS[ecom] && ECOMMERCE_HINTS[ecom][pid] ? ECOMMERCE_HINTS[ecom][pid] : '';
    const files = uploads[pid] || [];
    const guide = (SCREENSHOT_GUIDES[pid] || []).map(g => `<li>${g}</li>`).join('');

    return `
      <div class="upload-card" id="ucard-${pid}">
        <div class="upload-card__header" style="border-left:4px solid ${meta.color}">
          <span class="upload-card__icon">${meta.icon}</span>
          <div>
            <h3 class="upload-card__title">${meta.label}</h3>
            <p class="upload-card__count" id="ucount-${pid}">${files.length > 0 ? files.length + ' screenshot' + (files.length > 1 ? 's' : '') + ' ready' : 'No screenshots yet'}</p>
          </div>
          ${files.length > 0 ? '<span class="upload-card__check">✓</span>' : ''}
        </div>
        ${hint ? `<div class="upload-tip"><span>💡</span><span>${hint}</span></div>` : ''}
        <details class="upload-guide">
          <summary>What screenshots to take</summary>
          <ul>${guide}</ul>
        </details>
        <div class="drop-zone" id="dz-${pid}"
             onclick="document.getElementById('fi-${pid}').click()"
             ondragover="event.preventDefault(); this.classList.add('drop-zone--over')"
             ondragleave="this.classList.remove('drop-zone--over')"
             ondrop="handleDrop(event,'${pid}')">
          <div class="drop-zone__icon">📸</div>
          <p class="drop-zone__label">Drop screenshots here or <span>browse files</span></p>
          <p class="drop-zone__sub">PNG · JPG · WEBP accepted</p>
          <input type="file" id="fi-${pid}" accept="image/*" multiple hidden
                 onchange="handleFileSelect(event,'${pid}')">
        </div>
        ${files.length > 0 ? `
          <div class="upload-previews" id="up-${pid}">
            ${files.map((f, i) => `
              <div class="preview-thumb">
                <img src="${f.dataUrl}" alt="Screenshot ${i+1}">
                <button class="preview-remove" onclick="removeFile('${pid}',${i})" aria-label="Remove">×</button>
              </div>`).join('')}
          </div>` : ''}
      </div>`;
  }).join('');

  updateAnalyzeBtn();
}

function updateAnalyzeBtn() {
  const btn = document.getElementById('btn-analyze');
  if (!btn) return;
  const uploads = AppState.get('uploadedFiles') || {};
  const hasAny = Object.values(uploads).some(arr => arr && arr.length > 0);
  btn.disabled = !hasAny;
}

function handleFileSelect(event, pid) {
  processFiles(Array.from(event.target.files), pid);
}

function handleDrop(event, pid) {
  event.preventDefault();
  document.getElementById('dz-' + pid).classList.remove('drop-zone--over');
  processFiles(Array.from(event.dataTransfer.files).filter(f => f.type.startsWith('image/')), pid);
}

function processFiles(files, pid) {
  const uploads = AppState.get('uploadedFiles') || {};
  if (!uploads[pid]) uploads[pid] = [];
  let pending = files.length;
  if (!pending) return;
  files.forEach(file => {
    const reader = new FileReader();
    reader.onload = e => {
      uploads[pid].push({ name: file.name, dataUrl: e.target.result });
      pending--;
      if (pending === 0) {
        AppState.set('uploadedFiles', uploads);
        renderUpload();
      }
    };
    reader.readAsDataURL(file);
  });
}

function removeFile(pid, idx) {
  const uploads = AppState.get('uploadedFiles') || {};
  if (uploads[pid]) {
    uploads[pid].splice(idx, 1);
    AppState.set('uploadedFiles', uploads);
    renderUpload();
  }
}

// ─── View: Analyzing ──────────────────────────────────────────────────────────

const ANALYZE_PHRASES = [
  'Reading campaign structure…',
  'Auditing conversion tracking…',
  'Scanning keyword performance…',
  'Checking ad extensions…',
  'Reviewing audience settings…',
  'Analysing feed quality…',
  'Checking Core Web Vitals…',
  'Evaluating search coverage…',
  'Calculating optimisation scores…',
  'Building your action plan…'
];

function startAnalysis() {
  Router.navigate('analyzing');
  const statusEl = document.getElementById('analyze-status');
  const barEl = document.getElementById('analyze-bar');
  let i = 0;
  const total = ANALYZE_PHRASES.length;

  function tick() {
    if (i < total) {
      if (statusEl) statusEl.textContent = ANALYZE_PHRASES[i];
      if (barEl) barEl.style.width = ((i + 1) / total * 100) + '%';
      i++;
      setTimeout(tick, 400 + Math.random() * 300);
    } else {
      AppState.set('analysisComplete', true);
      setTimeout(() => Router.navigate('dashboard'), 600);
    }
  }
  tick();
}

// ─── View: Dashboard ──────────────────────────────────────────────────────────

function renderDashboard() {
  const platforms = AppState.get('selectedPlatforms');
  if (!platforms.length) return;

  const overall = ScoreEngine.calculateOverallScore();
  const overallColor = ScoreEngine.getScoreColor(overall);

  // Overall gauge
  const overallGaugeEl = document.getElementById('overall-gauge');
  if (overallGaugeEl) {
    overallGaugeEl.innerHTML = buildGaugeSVG(overall, overallColor, 'lg', 'Overall');
  }

  // Overall score description
  const descEl = document.getElementById('overall-desc');
  if (descEl) {
    descEl.textContent =
      overall >= 75 ? 'Excellent optimisation! Keep maintaining and A/B testing to stay ahead.' :
      overall >= 50 ? 'Good progress — several high-impact items remain to push performance further.' :
      overall >= 25 ? 'Significant opportunities identified. Follow the action plan to unlock growth.' :
      'Your accounts need critical attention. Start with the high-priority items below.';
  }

  // Score breakdown bars
  const breakdownEl = document.getElementById('score-breakdown');
  if (breakdownEl) {
    breakdownEl.innerHTML = platforms.map(pid => {
      const score = ScoreEngine.calculatePlatformScore(pid);
      const meta = PLATFORM_META[pid];
      const color = ScoreEngine.getScoreColor(score);
      return `
        <div class="breakdown-row">
          <span class="breakdown-label">${meta.icon} ${meta.shortLabel}</span>
          <div class="breakdown-track">
            <div class="breakdown-fill" style="width:${score}%; background:${color}"></div>
          </div>
          <span class="breakdown-score" style="color:${color}">${score}</span>
        </div>`;
    }).join('');
  }

  // Platform cards
  const cardsEl = document.getElementById('platform-cards');
  if (cardsEl) {
    cardsEl.innerHTML = platforms.map(pid => {
      const score = ScoreEngine.calculatePlatformScore(pid);
      const meta = PLATFORM_META[pid];
      const color = ScoreEngine.getScoreColor(score);
      const label = ScoreEngine.getScoreLabel(score);
      const steps = ScoreEngine.getPlatformSteps(pid);
      const done = steps.filter(s => AppState.get('completedSteps').includes(s.id)).length;

      return `
        <div class="platform-card-dash" onclick="Router.navigate('report')" style="cursor:pointer">
          <div class="pcd-top" style="background:${meta.color}18; border-top:3px solid ${meta.color}">
            <span class="pcd-icon">${meta.icon}</span>
            <span class="pcd-name">${meta.label}</span>
          </div>
          <div class="pcd-gauge">${buildGaugeSVG(score, meta.color, 'sm', '')}</div>
          <div class="pcd-label" style="color:${color}">${label}</div>
          <div class="pcd-progress">${done}/${steps.length} steps done</div>
        </div>`;
    }).join('');
  }

  // Predictions
  renderPredictions(platforms);

  // Quick wins
  renderQuickWins(platforms);
}

function renderPredictions(platforms) {
  // Render to both the dashboard card and the report aside (whichever exist)
  const targets = [
    document.getElementById('predictions-list'),
    document.getElementById('report-predictions-list')
  ].filter(Boolean);
  if (!targets.length) return;
  const preds = PredictionEngine.getPredictions(platforms);

  const html = buildPredictionsHTML(preds);
  targets.forEach(el => { el.innerHTML = html; });
}

function renderQuickWins(platforms) {
  const el = document.getElementById('quick-wins');
  if (!el) return;
  const completed = new Set(AppState.get('completedSteps'));
  const wins = [];

  platforms.forEach(pid => {
    const meta = PLATFORM_META[pid];
    ScoreEngine.getPlatformSteps(pid).forEach(s => {
      if (!completed.has(s.id) && s.effort === 'quick' && (s.priority === 'critical' || s.priority === 'high')) {
        wins.push({ ...s, pid, platformName: meta.label, platformColor: meta.color, platformIcon: meta.icon });
      }
    });
  });

  const top = wins.sort((a, b) => b.impactPoints - a.impactPoints).slice(0, 4);

  if (!top.length) {
    el.innerHTML = '<p class="empty-wins">🎉 All quick wins completed! Check the full report for remaining steps.</p>';
    return;
  }

  el.innerHTML = top.map(s => `
    <div class="qw-item" id="qw-${s.id}">
      <div class="qw-left">
        <div class="qw-platform" style="color:${s.platformColor}">${s.platformIcon} ${s.platformName}</div>
        <div class="qw-title">${s.title}</div>
        <div class="qw-meta">
          <span class="badge badge--${s.priority}">${s.priority}</span>
          <span class="qw-time">⏱ ${s.timeToComplete}</span>
          <span class="qw-pts">+${s.impactPoints} pts</span>
        </div>
      </div>
      <button class="qw-btn" onclick="markQuickWin('${s.id}', '${s.pid}', this)">Mark Done</button>
    </div>`).join('');
}

function markQuickWin(stepId, pid, btn) {
  const steps = AppState.get('completedSteps');
  if (!steps.includes(stepId)) {
    steps.push(stepId);
    AppState.set('completedSteps', steps);
  }
  const item = document.getElementById('qw-' + stepId);
  if (item) item.classList.add('qw-item--done');
  setTimeout(() => renderDashboard(), 400);
}

// ─── View: Report ─────────────────────────────────────────────────────────────

let _reportPlatform = 'all';
let _priorityFilter = 'all';
let _statusFilter   = 'all';

function renderReport() {
  const platforms = AppState.get('selectedPlatforms');
  if (!platforms.length) return;

  renderReportScores(platforms);
  renderPlatformTabs(platforms);
  renderProgressBar(platforms);
  renderSteps(platforms);
  renderPredictions(platforms);
}

function renderReportScores(platforms) {
  const el = document.getElementById('report-scores');
  if (!el) return;
  el.innerHTML = platforms.map(pid => {
    const score = ScoreEngine.calculatePlatformScore(pid);
    const meta = PLATFORM_META[pid];
    const color = ScoreEngine.getScoreColor(score);
    return `<div class="rscore-badge" style="border:2px solid ${meta.color}">
      ${meta.icon} <strong style="color:${color}">${score}</strong>
    </div>`;
  }).join('');
}

function renderPlatformTabs(platforms) {
  const el = document.getElementById('platform-tabs');
  if (!el) return;
  el.innerHTML = `
    <button class="tab-btn ${_reportPlatform === 'all' ? 'tab-btn--active' : ''}"
      onclick="setReportPlatform('all')">All Platforms</button>
    ${platforms.map(pid => {
      const meta = PLATFORM_META[pid];
      const active = _reportPlatform === pid;
      return `<button class="tab-btn ${active ? 'tab-btn--active' : ''}"
        onclick="setReportPlatform('${pid}')"
        style="${active ? `background:${meta.color};border-color:${meta.color};color:#fff` : ''}"
        >${meta.icon} ${meta.shortLabel}</button>`;
    }).join('')}`;
}

function renderProgressBar(platforms) {
  const el = document.getElementById('progress-bar-wrap');
  if (!el) return;
  const completed = new Set(AppState.get('completedSteps'));
  const allSteps = platforms.flatMap(pid => ScoreEngine.getPlatformSteps(pid));
  const total = allSteps.length;
  const done  = allSteps.filter(s => completed.has(s.id)).length;
  const pct   = total > 0 ? Math.round((done / total) * 100) : 0;

  const high   = allSteps.filter(s => (s.priority === 'critical' || s.priority === 'high') && !completed.has(s.id)).length;
  const medium = allSteps.filter(s => s.priority === 'medium' && !completed.has(s.id)).length;
  const low    = allSteps.filter(s => s.priority === 'low' && !completed.has(s.id)).length;

  el.innerHTML = `
    <div class="prog-stats">
      <div class="prog-stat"><span class="prog-num">${done}/${total}</span><span class="prog-lbl">Steps Done</span></div>
      <div class="prog-stat"><span class="prog-num prog-num--red">${high}</span><span class="prog-lbl">Critical/High Left</span></div>
      <div class="prog-stat"><span class="prog-num prog-num--yellow">${medium}</span><span class="prog-lbl">Medium Left</span></div>
      <div class="prog-stat"><span class="prog-num prog-num--blue">${low}</span><span class="prog-lbl">Low Left</span></div>
    </div>
    <div class="prog-track">
      <div class="prog-fill" style="width:${pct}%"></div>
      <span class="prog-pct">${pct}% Complete</span>
    </div>`;
}

function setReportPlatform(pid) {
  _reportPlatform = pid;
  document.getElementById('priority-filter').value = 'all';
  document.getElementById('status-filter').value   = 'all';
  _priorityFilter = 'all';
  _statusFilter   = 'all';
  renderReport();
}

function applyFilters() {
  _priorityFilter = document.getElementById('priority-filter').value;
  _statusFilter   = document.getElementById('status-filter').value;
  renderSteps(AppState.get('selectedPlatforms'));
}

function renderSteps(platforms) {
  const el = document.getElementById('steps-list');
  if (!el) return;
  const completed = new Set(AppState.get('completedSteps'));
  const show = _reportPlatform === 'all' ? platforms : [_reportPlatform];
  let html = '';

  show.forEach(pid => {
    const meta = PLATFORM_META[pid];
    const rules = OPTIMIZATION_RULES[pid];
    if (!rules) return;

    rules.categories.forEach(cat => {
      const filtered = cat.steps.filter(s => {
        const isDone = completed.has(s.id);
        if (_priorityFilter !== 'all') {
          if (_priorityFilter === 'high' && s.priority !== 'critical' && s.priority !== 'high') return false;
          if (_priorityFilter === 'medium' && s.priority !== 'medium') return false;
          if (_priorityFilter === 'low' && s.priority !== 'low') return false;
        }
        if (_statusFilter === 'pending' && isDone) return false;
        if (_statusFilter === 'complete' && !isDone) return false;
        return true;
      });
      if (!filtered.length) return;

      html += `<div class="cat-header" style="border-left:4px solid ${meta.color}">
        <span>${meta.icon}</span>
        <span><strong>${meta.label}</strong> &mdash; ${cat.label}</span>
      </div>`;

      filtered.forEach(s => {
        const done = completed.has(s.id);
        html += renderStep(s, pid, done);
      });
    });
  });

  if (!html) {
    html = '<div class="steps-empty">No steps match the current filters.</div>';
  }
  el.innerHTML = html;
}

function renderStep(step, pid, isDone) {
  const priorityClass = step.priority === 'critical' ? 'badge--critical' :
                        step.priority === 'high' ? 'badge--high' :
                        step.priority === 'medium' ? 'badge--medium' : 'badge--low';
  const effortLabel = step.effort === 'quick' ? '⚡ Quick win' :
                      step.effort === 'moderate' ? '🔧 Moderate' : '⛏️ Involved';
  return `
    <div class="step-card ${isDone ? 'step-card--done' : ''}" id="step-${step.id}">
      <button class="step-check ${isDone ? 'step-check--done' : ''}"
              onclick="toggleStep('${step.id}','${pid}')"
              aria-label="${isDone ? 'Mark incomplete' : 'Mark complete'}">
        ${isDone ? '✓' : ''}
      </button>
      <div class="step-body">
        <div class="step-title-row">
          <h4 class="step-title ${isDone ? 'step-title--done' : ''}">${step.title}</h4>
          <div class="step-badges">
            <span class="badge ${priorityClass}">${step.priority}</span>
            <span class="badge badge--effort">${effortLabel}</span>
          </div>
        </div>
        <p class="step-desc">${step.description}</p>
        <div class="step-footer">
          <span class="step-impact">⚡ +${step.impactPoints} pts impact</span>
          <span class="step-time">⏱ ${step.timeToComplete}</span>
          ${isDone ? '<span class="step-done-tag">✅ Completed</span>' : ''}
        </div>
      </div>
    </div>`;
}

function toggleStep(stepId, pid) {
  const steps = AppState.get('completedSteps');
  const idx = steps.indexOf(stepId);
  if (idx > -1) {
    steps.splice(idx, 1);
  } else {
    steps.push(stepId);
  }
  AppState.set('completedSteps', steps);

  // Re-render just this step
  const isDone = steps.includes(stepId);
  const allSteps = ScoreEngine.getPlatformSteps(pid);
  const step = allSteps.find(s => s.id === stepId);
  if (step) {
    const el = document.getElementById('step-' + stepId);
    if (el) el.outerHTML = renderStep(step, pid, isDone);
  }

  // Update scores and progress
  const platforms = AppState.get('selectedPlatforms');
  renderReportScores(platforms);
  renderProgressBar(platforms);
  renderPredictions(platforms);

  // Celebrate if just completed
  if (isDone) {
    const newEl = document.getElementById('step-' + stepId);
    if (newEl) {
      newEl.classList.add('step-card--flash');
      setTimeout(() => newEl.classList.remove('step-card--flash'), 700);
    }
  }
}

// ─── Reset ─────────────────────────────────────────────────────────────────────

function resetApp() {
  if (!confirm('Reset all progress and start over?')) return;
  AppState.reset();
  _reportPlatform = 'all';
  _priorityFilter = 'all';
  _statusFilter   = 'all';
  Router.navigate('home');
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  AppState.load();

  Router.on('home',      renderHome);
  Router.on('setup',     initSetup);
  Router.on('upload',    renderUpload);
  Router.on('dashboard', renderDashboard);
  Router.on('report',    renderReport);

  const startView = AppState.get('analysisComplete') ? 'dashboard' : 'home';
  Router.navigate(startView);
});
