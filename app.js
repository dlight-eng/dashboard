// ═══════════════════════════════════════════════════
const SUPA_URL = 'https://ejljwgxdgoaejwaffxdv.supabase.co';
const SUPA_KEY = 'sb_publishable_0PZhEVmTnywUa11GNgW9NQ_QkEaCYcE';
// Worker використовується тільки для B24 фото і синхронізації
const API_URL  = 'https://dlight-dashboard.romashykhin.workers.dev';
const TEAMS_LIST = ['Беркут','Бухгалтерія','Диспетчерська','Ефективність','Кулібіни','Локомотив','Майстри ланцюгів','Маркетинг','Портал знань','Ремкоплект','Синергія','Склад','Техкомпас','Тестова','Тойота','Фіксики'];

// Supabase REST API хелпер
async function supa(table, params = '', method = 'GET', body = null) {
  const url = `${SUPA_URL}/rest/v1/${table}${params ? '?' + params : ''}`;
  // Для PATCH і DELETE теж просимо return=representation щоб перевірити що оновлення реально відбулось
  const prefer = (method === 'POST' || method === 'PATCH' || method === 'DELETE')
    ? 'return=representation' : 'return=minimal';
  const opts = {
    method,
    headers: {
      'apikey': SUPA_KEY,
      'Authorization': 'Bearer ' + SUPA_KEY,
      'Content-Type': 'application/json',
      'Prefer': prefer,
    },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Supabase ${method} ${table}: ${err}`);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  // Для PATCH/DELETE — якщо повернувся порожній масив, значить запис не знайдено
  if ((method === 'PATCH' || method === 'DELETE') && Array.isArray(data) && data.length === 0) {
    console.warn(`Supabase ${method} ${table}: 0 rows affected (filter: ${params})`);
    throw new Error('Запис не знайдено або не оновлено — можливо дані застарілі. Перезавантажте сторінку.');
  }
  return data;
}

async function supaGet(table, params = '') { return supa(table, params); }
async function supaPost(table, body) { return supa(table, '', 'POST', body); }
async function supaPatch(table, params, body) { return supa(table, params, 'PATCH', body); }
async function supaDelete(table, params) { return supa(table, params, 'DELETE'); }
async function supaUpsert(table, body, onConflict) {
  const conflictParam = onConflict ? `?on_conflict=${onConflict}` : '';
  const url = `${SUPA_URL}/rest/v1/${table}${conflictParam}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'apikey': SUPA_KEY,
      'Authorization': 'Bearer ' + SUPA_KEY,
      'Content-Type': 'application/json',
      'Prefer': `resolution=merge-duplicates,return=representation`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Supabase upsert ${table}: ${err}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
// ═══════════════════════════════════════════════════

const REFRESH_INTERVAL = 5 * 60 * 1000;
const DAYS_UK = ['Пн','Вт','Ср','Чт','Пт','Сб'];
const STATUS_LABELS = { done:'Вирішено', wip:'В роботі', over:'Прострочено', wait:'Очікує' };

let allProblems = [], allEscalations = [], allCorrective = [], allComments = [];
let currentTab = 'data', currentSubtype = 'problem';
let refreshTimer = null;
let charts = {};

// ── КОМАНДИ ───────────────────────────────────
function getSelectedTeam() {
  return document.getElementById('teamSelect')?.value || TEAMS_LIST[0];
}

function onTeamChange() {
  try { sessionStorage.setItem('selected_team', getSelectedTeam()); } catch(e) {}
  // Повністю очищаємо дані попередньої команди
  chartConfigs = JSON.parse(JSON.stringify(getDefaultCharts(getSelectedTeam())));
  fullData = null;
  cachedFullData = null;
  allProblems = [];
  allEscalations = [];
  allCorrective = [];
  allComments = [];
  // Перебудовуємо сітку графіків для нової команди
  buildChartsGrid(getSelectedTeam());
  // Скасовуємо попередній refreshTimer
  clearTimeout(refreshTimer);
  // Скидаємо фільтри року/місяця
  const yearSel = document.getElementById('yearSelect');
  const monthSel = document.getElementById('monthSelect');
  if (yearSel) { yearSel.innerHTML = '<option value="">Всі роки</option>'; yearSel.value = ''; }
  if (monthSel) { monthSel.innerHTML = '<option value="">Всі місяці</option>'; monthSel.value = ''; }
  // Завантажуємо дані ПРИМУСОВО
  loadData(true);
  if (typeof renderTeamProposals === 'function' && allProposals && allProposals.length !== undefined) {
    renderTeamProposals();
  }
  // 🔔 Повністю скидаємо старі сповіщення і скасовуємо їхній результат
  notifRequestId++;
  notifData = [];
  updateNotifBadge();
  if (notifVisible) renderNotifList();
  loadNotifications();
}


// ════════════════════════════════════════════════
// ЛІДЕРБОРД "ПЛЮШКА"
// ════════════════════════════════════════════════
let lbVisible = false;
let lbData = null;
let lbRawData = null; // всі рядки з таблиці (усі місяці)


// ── ПРАВИЛА ПЛЮШКИ ────────────────────────────
function openRules() {
  document.getElementById('rulesModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeRules() {
  document.getElementById('rulesModal').classList.remove('open');
  document.body.style.overflow = '';
}
function closeRulesOutside(e) {
  if (e.target === document.getElementById('rulesModal')) closeRules();
}
function openCalc() {
  document.getElementById('calcModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeCalc() {
  document.getElementById('calcModal').classList.remove('open');
  document.body.style.overflow = '';
}
function openAlgorithm() {
  document.getElementById('algorithmModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeAlgorithm() {
  document.getElementById('algorithmModal').classList.remove('open');
  document.body.style.overflow = '';
}
let lbSelectedPeriod = 'total'; // 'total' | 'Червень' | 'Липень' | ...

function toggleLeaderboard() {
  lbVisible = !lbVisible;
  document.getElementById('leaderboardPanel').style.display = lbVisible ? 'block' : 'none';
  document.getElementById('mainDash').style.display = lbVisible ? 'none' : 'block';
  document.getElementById('lbTabBtn').classList.toggle('lb-active', lbVisible);
  if (lbVisible && !lbRawData) loadLeaderboard();
}

function changeLbPeriod(period) {
  lbSelectedPeriod = period;
  if (lbRawData) renderLeaderboard(lbRawData);
}

// Знаходить унікальні місяці з даних, повертає у порядку появи
function lbGetAvailableMonths(raw) {
  const seen = new Set();
  const months = [];
  raw.forEach(r => {
    if (r.month && !seen.has(r.month)) {
      seen.add(r.month);
      months.push(r.month);
    }
  });
  return months;
}

// Агрегує (сумує) значення для команди за всі місяці
function lbAggregateAll(raw) {
  const byTeam = new Map();
  raw.forEach(r => {
    if (!r.name) return;
    let t = byTeam.get(r.name);
    if (!t) {
      t = {
        name: r.name,
        tasksGreen: 0, partnerAgreements: 0, reactionViol: 0,
        dashboardData: 0, proposals: 0, totalScore: 0,
        likes: 0, money: 0, members: 0, totalMoney: 0,
        month: 'Всього',
      };
      byTeam.set(r.name, t);
    }
    t.tasksGreen        += r.tasksGreen;
    t.partnerAgreements += r.partnerAgreements;
    t.reactionViol      += r.reactionViol;
    t.dashboardData     += r.dashboardData;
    t.proposals         += r.proposals;
    t.totalScore        += r.totalScore;
    t.likes             += r.likes;
    t.money             += r.money;
    t.totalMoney        += r.totalMoney;
    // Кількість учасників беремо максимальну (не сумуємо, бо це одні й ті самі люди)
    if (r.members > t.members) t.members = r.members;
  });
  // Округлимо лайти до 1 знака
  return Array.from(byTeam.values()).map(t => ({ ...t, likes: Math.round(t.likes * 10) / 10 }));
}

async function loadLeaderboard() {
  document.getElementById('lbContent').innerHTML = `
    <div style="text-align:center;padding:40px;color:var(--c-muted);font-family:var(--mono)">
      <div style="width:32px;height:32px;border:3px solid var(--c-border);border-top-color:#1a1f36;border-radius:50%;animation:spin .8s linear infinite;margin:0 auto 12px"></div>
      Завантаження лідерборду...
    </div>`;
  try {
    const SHEET_ID = '1OzcA_9PA_YI6owQy-zuLFgv0vTVCCF6GCK95527COhE';
    const GID      = '599275599';
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&gid=${GID}`;

    const res  = await fetch(url);
    const text = await res.text();
    // Google Sheets JSONP: /*O_o*/\ngoogle.visualization.Query.setResponse({...});
    let jsonStr = text;
    // Прибираємо все до першої {
    const start = text.indexOf('{');
    // Прибираємо все після останньої }
    const end = text.lastIndexOf('}');
    if (start === -1 || end === -1) throw new Error('Невірний формат відповіді Google Sheets');
    jsonStr = text.substring(start, end + 1);
    const json = JSON.parse(jsonStr);
    const rows = json.table.rows;
    if (rows.length > 0) {
    }

    const teams = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i].c;
      if (!row) continue;
      // C(idx=2) = назва команди
      const nameCell = row[2];
      if (!nameCell || nameCell.v === null || nameCell.v === undefined) continue;
      const name = String(nameCell.v||'').trim();
      if (!name || name.length < 2) continue;
      if (['команди','команда','#','№'].includes(name.toLowerCase())) continue;

      const get = (idx) => {
        if (!row[idx] || row[idx].v === null || row[idx].v === undefined) return 0;
        return parseFloat(row[idx].v) || 0;
      };
      const getStr = (idx) => {
        if (!row[idx] || row[idx].v === null) return '';
        return String(row[idx].v||'').trim();
      };

      teams.push({
        name,
        tasksGreen:        get(3),   // D
        partnerAgreements: get(4),   // E
        reactionViol:      get(5),   // F
        dashboardData:     get(6),   // G
        proposals:         get(7),   // H
        totalScore:        get(8),   // I
        likes:             get(9),   // J
        money:             get(10),  // K
        members:           get(11),  // L
        totalMoney:        get(12),  // M
        month:             getStr(13), // N — місяць рядка
      });
    }

    // Зберігаємо СИРІ дані (всі рядки за всі місяці) для фільтрації
    lbRawData = teams;
    lbData = teams; // для сумісності зі старим кодом
    renderLeaderboard(teams);
  } catch(e) {
    document.getElementById('lbContent').innerHTML = `
      <div style="text-align:center;padding:40px;color:var(--c-red);font-family:var(--mono)">
        Помилка: ${e.message}<br>
        <small style="color:var(--c-muted)">Переконайся що таблиця публічна (Переглядач)</small><br>
        <button onclick="loadLeaderboard()" style="margin-top:12px;font-family:var(--mono);padding:6px 16px;border:1px solid var(--c-red);background:transparent;color:var(--c-red);border-radius:4px;cursor:pointer">Повторити</button>
      </div>`;
  }
}

function renderLeaderboard(rawTeams) {
  if (!rawTeams || !rawTeams.length) {
    document.getElementById('lbContent').innerHTML = '<div style="text-align:center;padding:40px;color:var(--c-muted)">Немає даних</div>';
    return;
  }

  // Фільтруємо/агрегуємо залежно від обраного періоду
  const isTotal = lbSelectedPeriod === 'total';
  let teams;
  if (isTotal) {
    teams = lbAggregateAll(rawTeams);
  } else {
    teams = rawTeams.filter(t => t.month === lbSelectedPeriod);
  }
  teams.sort((a,b) => b.totalScore - a.totalScore);

  if (!teams.length) {
    // На випадок якщо для обраного місяця немає даних
    const availableMonths = lbGetAvailableMonths(rawTeams);
    const monthOptions = availableMonths.map(m =>
      `<option value="${escHtmlAttr(m)}" ${lbSelectedPeriod === m ? 'selected' : ''}>${escHtml(m)} 2026</option>`
    ).join('');
    document.getElementById('lbContent').innerHTML = `
      <div class="lb-hero">
        <div class="lb-hero-title">🏆 ЛІДЕРБОРД «ПЛЮШКА»</div>
        <div style="margin-top:12px;display:flex;justify-content:center;gap:8px;align-items:center">
          <span style="font-family:var(--mono);font-size:11px;color:rgba(245,197,24,.75)">Період:</span>
          <select onchange="changeLbPeriod(this.value)" style="font-family:var(--mono);font-size:12px;padding:6px 12px;border-radius:6px;border:1px solid rgba(245,197,24,.35);background:rgba(255,255,255,.08);color:#f5c518;cursor:pointer;outline:none">
            <option value="total">📊 Загальні показники</option>
            ${monthOptions}
          </select>
        </div>
      </div>
      <div style="text-align:center;padding:40px;color:var(--c-muted)">Немає даних за обраний період</div>`;
    return;
  }

  const maxScore   = Math.max(...teams.map(t => t.totalScore), 1);
  const totalMoney = teams.reduce((s,t) => s + t.totalMoney, 0);
  const totalLikes = teams.reduce((s,t) => s + t.likes, 0);
  const activeTeams = teams.length;
  const medals = ['🥇','🥈','🥉'];
  const barColors = ['#f5c518','#1a9e5c','#1a6fb5','#c0392b','#8e44ad','#e67e22','#27ae60','#2980b9','#e74c3c','#9b59b6','#f39c12','#16a085','#2c3e50','#d35400','#7f8c8d','#1abc9c'];

  // Побудова динамічного дропдауна місяців
  const availableMonths = lbGetAvailableMonths(rawTeams);
  const monthOptions = availableMonths.map(m =>
    `<option value="${escHtmlAttr(m)}" ${lbSelectedPeriod === m ? 'selected' : ''}>${escHtml(m)} 2026</option>`
  ).join('');

  const periodLabel = isTotal ? 'Загальні показники' : `${lbSelectedPeriod} 2026`;
  const periodSub   = isTotal
    ? 'Рейтинг команд за весь період змагання (сума за всі місяці)'
    : `Рейтинг команд за ${lbSelectedPeriod.toLowerCase()} 2026`;

  let html = `
    <div class="lb-hero">
      <div class="lb-hero-title">🏆 ЛІДЕРБОРД «ПЛЮШКА» — ${periodLabel}</div>
      <div class="lb-hero-sub">${periodSub}</div>
      <div style="margin-top:12px;display:flex;justify-content:center;gap:8px;align-items:center">
        <span style="font-family:var(--mono);font-size:11px;color:rgba(245,197,24,.75)">Період:</span>
        <select onchange="changeLbPeriod(this.value)"
                style="font-family:var(--mono);font-size:12px;padding:6px 12px;border-radius:6px;border:1px solid rgba(245,197,24,.35);background:rgba(255,255,255,.08);color:#f5c518;cursor:pointer;outline:none">
          <option value="total" ${isTotal ? 'selected' : ''}>📊 Загальні показники</option>
          ${monthOptions}
        </select>
      </div>
    </div>

    <div class="lb-stats">
      <div class="lb-stat">
        <div class="lb-stat-val" style="color:var(--c-green)">₴${totalMoney.toLocaleString('uk-UA')}</div>
        <div class="lb-stat-lbl">Загальний призовий фонд</div>
      </div>
      <div class="lb-stat">
        <div class="lb-stat-val" style="color:#d4a017">${totalLikes.toLocaleString('uk-UA')}</div>
        <div class="lb-stat-lbl">Всього лайтів</div>
      </div>
      <div class="lb-stat">
        <div class="lb-stat-val">${activeTeams}</div>
        <div class="lb-stat-lbl">Команд у грі</div>
      </div>
    </div>
    <div class="lb-table-wrap">
      <table class="lb-table">
        <thead><tr>
          <th style="width:44px">#</th>
          <th class="th-left">Команда</th>
          ${isTotal ? '' : `
          <th>Задачі<br><span style="font-size:9px;opacity:.7">/30</span></th>
          <th>Угоди<br><span style="font-size:9px;opacity:.7">/5</span></th>
          <th>Реакція<br><span style="font-size:9px;opacity:.7">/25</span></th>
          <th>Дашборд<br><span style="font-size:9px;opacity:.7">/20</span></th>
          <th>Пропозиції<br><span style="font-size:9px;opacity:.7">/20</span></th>
          <th>Бали</th>`}
          <th title="Всього лайтів у команди — сума нарахованих балів у вигляді лайтів (1 бал = 0,1 лайта)">👍</th>
          <th title="Грошей на кожного учасника команди (розрахунок індивідуального виграшу)">₴/ос</th>
          <th title="Всього грошовий фонд команди — сума грошей за всіх учасників (₴/ос × кількість учасників)">Всього ₴</th>
        </tr></thead>
        <tbody>`;

  teams.forEach((t, i) => {
    const rank = i + 1;
    const pct  = maxScore > 0 ? Math.round(t.totalScore / maxScore * 100) : 0;
    const col  = barColors[i % barColors.length];
    const rankEl = rank <= 2
      ? `<span class="lb-rank lb-rank-${rank}" style="font-size:22px;font-weight:800">${rank}</span>`
      : `<span class="lb-rank lb-rank-n">${rank}</span>`;
    const rowBg = rank===1 ? 'background:linear-gradient(90deg,#fffbeb,#fff)' :
                  rank===2 ? 'background:linear-gradient(90deg,#f8f8f8,#fff)' : '';
    const note = t.note ? `<br><span class="lb-note">⭐ ${t.note}</span>` : '';
    // Показуємо всі значення: >0 зелений, 0 чорний, <0 червоний
    const v = x => {
      if (x === null || x === undefined) return `<span style="color:var(--c-border)">—</span>`;
      let cls = 'lb-val';
      if (x > 0)      cls += ' lb-val-pos';
      else if (x < 0) cls += ' lb-val-neg';
      else            cls += ' lb-val-zero';
      return `<span class="${cls}">${x}</span>`;
    };

    html += `<tr style="${rowBg}">
      <td style="text-align:center">${rankEl}</td>
      <td class="lb-team">${t.name}${note}</td>
      ${isTotal ? '' : `
      <td>${v(t.tasksGreen)}</td>
      <td>${v(t.partnerAgreements)}</td>
      <td>${v(t.reactionViol)}</td>
      <td>${v(t.dashboardData)}</td>
      <td>${v(t.proposals)}</td>
      <td>
        <span class="lb-score">${t.totalScore}</span>
        <div class="lb-bar-bg"><div class="lb-bar" style="width:${pct}%;background:${col}"></div></div>
      </td>`}
      <td>${v(t.likes)}</td>
      <td>${v(t.money)}</td>
      <td>${t.totalMoney !== null && t.totalMoney !== undefined ? `<span class="lb-money ${t.totalMoney > 0 ? 'lb-val-pos' : t.totalMoney < 0 ? 'lb-val-neg' : 'lb-val-zero'}">₴${t.totalMoney.toLocaleString('uk-UA')}</span>` : '<span style="color:var(--c-border)">—</span>'}</td>
    </tr>`;
  });

  html += '</tbody></table></div>';
  document.getElementById('lbContent').innerHTML = html;
}

// ════════════════════════════════════════════════
// УЧАСНИКИ КОМАНДИ
// ════════════════════════════════════════════════
let teamMembers  = [];  // поточні учасники команди
let teamMembersRequestId = 0;
let allB24Users  = [];  // всі співробітники з B24
let b24Loaded    = false;

async function loadTeamMembers() {
  const requestId = ++teamMembersRequestId;
  try {
    const team = getSelectedTeam();
    const CACHE_KEY = 'members_' + team;
    const CACHE_TTL = 5 * 60 * 1000;

    // sessionStorage кеш
    try {
      const cached = sessionStorage.getItem(CACHE_KEY);
      if (cached) {
        const { data, ts } = JSON.parse(cached);
        if (Date.now() - ts < CACHE_TTL) {
          if (requestId !== teamMembersRequestId || getSelectedTeam() !== team) return;
          teamMembers = data.members || [];
          renderTeamMembers();
          const cnt = teamMembers.length;
          setText('kpiMV', cnt || '—');
          setDelta('kpiMVDelta', cnt ? cnt + ' осіб у команді' : 'ще не додано', cnt ? 'up' : '');
          return;
        }
      }
    } catch(e) {}

    const rows = await supaGet('team_members', `team=eq.${encodeURIComponent(team)}&select=b24_id,name,position,photo`);
    if (requestId !== teamMembersRequestId || getSelectedTeam() !== team) return;
    const data = { members: (rows||[]).map(r => ({ id: r.b24_id, name: r.name, position: r.position, photo: r.photo })) };
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ data, ts: Date.now() })); } catch(e) {}

    if (requestId !== teamMembersRequestId || getSelectedTeam() !== team) return;
    teamMembers = data.members || [];
    renderTeamMembers();
    const cnt = teamMembers.length;
    setText('kpiMV', cnt || '—');
    setDelta('kpiMVDelta', cnt ? cnt + ' осіб у команді' : 'ще не додано', cnt ? 'up' : '');
  } catch(e) {
    console.warn('Учасники:', e.message);
  }
}

// Стискаємо фото через Cloudflare Worker (webp 100px)
function thumbUrl(url, size) {
  if (!url) return '';
  // Проксіюємо через наш Worker який стискає до webp
  return `${API_URL}?action=photo&url=${encodeURIComponent(url)}`;
}

function renderTeamMembers() {
  const grid = document.getElementById('membersGrid');
  const count = document.getElementById('memberCount');
  if (!grid) return;

  if (count) count.textContent = teamMembers.length ? `${teamMembers.length} осіб` : '';

  if (!teamMembers.length) {
    grid.innerHTML = `<div style="color:var(--c-muted);font-size:12px;font-family:var(--mono);padding:8px">
      Учасників ще не додано — натисни "+ Додати учасника"</div>`;
    return;
  }

  grid.innerHTML = teamMembers.map((m, i) => {
    const initials = (m.name||'').split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase();
    const photoUrl = m.photo ? thumbUrl(m.photo, 100) : '';
    const avatar = photoUrl
      ? `<img class="member-avatar" src="${photoUrl}" loading="lazy" decoding="async" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" alt="" width="52" height="52">`
      : '';
    const placeholder = `<div class="member-avatar-placeholder" ${m.photo?'style="display:none"':''}>${initials}</div>`;
    return `<div class="member-card">
      <button class="member-remove" onclick="removeMember(${i})" title="Видалити">×</button>
      ${avatar}${placeholder}
      <div class="member-name">${m.name||'—'}</div>
      <div class="member-pos">${m.position||''}</div>
    </div>`;
  }).join('');
}

function removeMember(i) {
  teamMembers.splice(i, 1);
  renderTeamMembers();
  saveTeamMembersToSheets();
}

async function saveTeamMembersToSheets() {
  const team = getSelectedTeam();
  const cacheKey = 'members_' + team;
  try {
    sessionStorage.removeItem(cacheKey);
    const encTeam = encodeURIComponent(team);
    const existing = await supaGet('team_members', `team=eq.${encTeam}&select=b24_id`);
    const wantedIds = new Set(teamMembers.map(m => String(m.id)));
    const removedIds = (existing || [])
      .map(r => String(r.b24_id))
      .filter(id => !wantedIds.has(id));

    // Спочатку додаємо/оновлюємо актуальних учасників, і лише потім видаляємо прибраних.
    // Це не дає отримати порожню команду через помилку INSERT.
    if (teamMembers.length) {
      await supaUpsert(
        'team_members',
        teamMembers.map(m => ({ team, b24_id: m.id, name: m.name, position: m.position, photo: m.photo })),
        'team,b24_id'
      );
    }
    for (const id of removedIds) {
      await supaDelete('team_members', `team=eq.${encTeam}&b24_id=eq.${encodeURIComponent(id)}`);
    }

    showToast('Учасників збережено', 'success');
  } catch(e) {
    showToast('Помилка збереження: ' + e.message, 'error');
  }
}

// ── ПАНЕЛЬ ДОДАВАННЯ ─────────────────────────
function openMembersPanel() {
  document.getElementById('membersPanel').style.display = 'block';
  document.getElementById('membersSearch').focus();
  if (!b24Loaded) loadB24Users();
}

function closeMembersPanel() {
  document.getElementById('membersPanel').style.display = 'none';
  document.getElementById('membersDropdown').classList.remove('open');
}

async function loadB24Users() {
  const drop = document.getElementById('membersDropdown');
  drop.innerHTML = '<div style="padding:10px 12px;color:var(--c-muted);font-size:12px">Завантаження...</div>';
  drop.classList.add('open');
  try {
    const res  = await fetch(`${API_URL}?action=getB24Users`);
    const data = await res.json();
    allB24Users = data.users || [];
    b24Loaded = true;
    filterB24Users('');
  } catch(e) {
    drop.innerHTML = `<div style="padding:10px 12px;color:var(--c-red);font-size:12px">Помилка: ${e.message}</div>`;
  }
}

async function syncB24Users() {
  showToast('Синхронізація з Bitrix24...', '');
  b24Loaded = false;
  allB24Users = [];
  await loadB24Users();
  showToast('Список оновлено', 'success');
}

function openMembersDropdown() {
  if (allB24Users.length) {
    document.getElementById('membersDropdown').classList.add('open');
    filterB24Users(document.getElementById('membersSearch').value);
  } else {
    loadB24Users();
  }
}

function filterB24Users(query) {
  const drop = document.getElementById('membersDropdown');
  if (!allB24Users.length) return;
  drop.classList.add('open');

  const q = query.toLowerCase().trim();
  const existing = new Set(teamMembers.map(m => m.id));
  const filtered = allB24Users
    .filter(u => !existing.has(u.id))
    .filter(u => !q || u.name.toLowerCase().includes(q) || (u.position||'').toLowerCase().includes(q))
    .slice(0, 20);

  if (!filtered.length) {
    drop.innerHTML = '<div style="padding:10px 12px;color:var(--c-muted);font-size:12px">Не знайдено</div>';
    return;
  }

  drop.innerHTML = filtered.map((u, idx) => {
    const initials = u.name.split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase();
    const avatarEl = u.photo
      ? `<img src="${u.photo}" onerror="this.style.display='none'" style="width:28px;height:28px;border-radius:50%;object-fit:cover">`
      : `<div style="width:28px;height:28px;border-radius:50%;background:#1a1f36;color:#f5c518;display:flex;align-items:center;justify-content:center;font-size:11px;font-family:var(--mono)">${initials}</div>`;
    return `<div class="members-option" data-idx="${idx}" style="cursor:pointer">
      ${avatarEl}
      <div class="members-option-info">
        <div class="members-option-name">${u.name}</div>
        <div class="members-option-pos">${u.position||'—'}</div>
      </div>
    </div>`;
  }).join('');

  // Зберігаємо відфільтрований список для кліку
  drop._filtered = filtered;

  // Обробник кліку через делегування
  drop.onclick = (e) => {
    const opt = e.target.closest('.members-option');
    if (!opt) return;
    const idx = +opt.dataset.idx;
    const u = drop._filtered[idx];
    if (u) addMemberFromB24(u.id, u.name, u.position, u.photo);
  };
}

function addMemberFromB24(id, name, position, photo) {
  if (teamMembers.find(m => m.id === id)) {
    showToast('Учасник вже в команді', '');
    return;
  }
  teamMembers.push({ id: String(id), name: String(name||''), position: String(position||''), photo: String(photo||'') });
  renderTeamMembers();
  saveTeamMembersToSheets();
  filterB24Users(document.getElementById('membersSearch')?.value || '');
  const s = document.getElementById('membersSearch');
  if (s) s.value = '';
  showToast(name + ' додано до команди', 'success');
}

function escHtmlAttr(str) {
  return String(str||'').replace(/'/g,'&#39;').replace(/"/g,'&quot;');
}
// Екранування для onclick — кодуємо все через URI, в обробнику декодуємо
function escJsStr(str) {
  return encodeURIComponent(String(str||''));
}

function escHtml(str) {
  return String(str||'')
    .replace(/&/g,'&amp;')
    .replace(/</g,'&lt;')
    .replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;')
    .replace(/'/g,'&#39;');
}

// Закрити dropdown при кліку поза
document.addEventListener('click', e => {
  const panel = document.getElementById('membersPanel');
  const drop  = document.getElementById('membersDropdown');
  if (drop && !panel?.contains(e.target)) drop.classList.remove('open');
});

async function loadSavedTeam() {
  // Тільки sessionStorage — без мережевих запитів
  try {
    const local = sessionStorage.getItem('selected_team');
    if (local) {
      const sel = document.getElementById('teamSelect');
      if (sel) {
        for (let opt of sel.options) {
          if (opt.value === local || opt.text === local) { sel.value = opt.value; break; }
        }
      }
    }
  } catch(e) {}
}

// ════════════════════════════════════════════════
// ЗАВАНТАЖЕННЯ ДАНИХ
// ════════════════════════════════════════════════
async function loadData(forceReload = false) {
  showLoading(true); hideError();
  // Фіксуємо команду на момент виклику — якщо користувач перемкне поки йде запит, не рендеримо
  const requestedTeam = getSelectedTeam();
  try {
    const team = requestedTeam;
    const CACHE_KEY = 'dash_' + team;
    const CACHE_TTL = 10 * 60 * 1000;

    // Перевіряємо кеш
    if (!forceReload) {
      try {
        const cached = sessionStorage.getItem(CACHE_KEY);
        if (cached) {
          const { data, ts } = JSON.parse(cached);
          const age = Date.now() - ts;
          if (age < CACHE_TTL) {
            // Перевіряємо що команда не змінилась поки читали кеш
            if (getSelectedTeam() !== requestedTeam) { showLoading(false); return; }
            renderAll(data);
            await loadTeamMembers();
            setUpdateTime(new Date(ts));
            setDotOk();
            showLoading(false);
            if (age > 3 * 60 * 1000) setTimeout(() => { if (getSelectedTeam() === requestedTeam) loadData(true); }, 100);
            else { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => loadData(true), REFRESH_INTERVAL); }
            return;
          }
        }
      } catch(e) {}
    }

    // Паралельно завантажуємо всі дані з Supabase
    const enc = encodeURIComponent(team);
    const [
      configRows, chartDataRows, problemRows,
      correctiveRows, escalationRows, commentRows,
      chartsConfigRows, agreementsRows
    ] = await Promise.all([
      supaGet('team_config',   `team=eq.${enc}&select=key,value`),
      supaGet('chart_data',    `team=eq.${enc}&select=chart_idx,label,value,plan&order=created_at.asc`),
      supaGet('problems',      `team=eq.${enc}&select=*&order=created_at.desc`),
      supaGet('corrective',    `team=eq.${enc}&select=*&order=created_at.desc`),
      supaGet('escalations',   `team=eq.${enc}&select=*&order=created_at.desc`),
      supaGet('comments',      `team=eq.${enc}&select=*&order=created_at.desc`),
      supaGet('charts_config', `team=eq.${enc}&select=config`),
      supaGet('agreements',    `or=(team_a.eq.${enc},team_b.eq.${enc})&select=*`),
    ]);

    // Формуємо конфігурацію
    const cfg = {};
    (configRows||[]).forEach(r => cfg[r.key] = r.value);

    // Групуємо дані графіків: KPI (chart_idx=100+) + загальні (chart_idx=0-4)
    const kpiCount = getKpiCount(team);
    const totalCharts = kpiCount + 5;
    const charts = [];
    for (let i = 0; i < totalCharts; i++) {
      const dataIdx = gridPosToDataIdx(i, team);
      charts.push(
        (chartDataRows||[]).filter(r => r.chart_idx === dataIdx)
          .map(r => ({ label: fmtLabel(r.label), value: r.value, plan: r.plan }))
      );
    }

    // Рахуємо угоди
    const agRows = agreementsRows || [];
    const today = new Date(); today.setHours(0,0,0,0);
    const isExp = d => { if (!d) return false; const p = d.split('.'); return p.length===3 && new Date(+p[2],+p[1]-1,+p[0]) < today; };
    const activeCnt = agRows.filter(r => r.accepted_us && r.accepted_partner && !isExp(r.valid_until)).length;
    const inactiveCnt = agRows.filter(r => !r.accepted_us || !r.accepted_partner || isExp(r.valid_until)).length;
    const problemAg = agRows.filter(r => !r.accepted_us || !r.accepted_partner || isExp(r.valid_until))
      .map(r => ({
        partner: r.team_a === team ? r.team_b : r.team_a,
        desc: r.description || '',
        date: r.valid_until || '',
        acceptedUs: r.accepted_us,
        acceptedPartner: r.accepted_partner,
        status: isExp(r.valid_until) ? 'over' : (!r.accepted_us && !r.accepted_partner) ? 'over' : 'wait',
      }));

    const data = {
      team,
      meta: {
        month: cfg.month || '',
        teamName: cfg.teamName || team,
        companyMission: cfg.companyMission || '',
        companyValues: cfg.companyValues || '',
        teamMission: cfg.teamMission || '',
        teamGoal: cfg.teamGoal || '',
        teamValues: cfg.teamValues || '',
      },
      monthly:     [],
      daily:       [],
      weekly:      [],
      problems:    (problemRows||[]).map(r => ({ date:r.date, description:r.description, action:r.action, responsible:r.responsible, comment:r.comment, status:r.status, id:r.id })),
      corrective:  (correctiveRows||[]).map(r => ({ date:r.date, description:r.description, responsible:r.responsible, deadline:r.deadline, status:r.status, id:r.id, source_problem_id:r.source_problem_id })),
      escalations: (escalationRows||[]).map(r => ({ date:r.date, description:r.description, responsible:r.responsible, status:r.status, id:r.id })),
      partners:    [],
      comments:    (commentRows||[]).map(r => ({ date:r.date, description:r.description, text:r.description, source:r.author, author:r.author, comment:r.comment, from_team:r.from_team, status:r.status, id:r.id })),
      charts,
      agreements:  { active: activeCnt, inactive: inactiveCnt, problem: problemAg, configured: true },
      chartsConfig: chartsConfigRows?.[0]?.config || null,
      updatedAt:   new Date().toISOString(),
    };

    // Кешуємо
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ data, ts: Date.now() })); } catch(e) {}

    // Перевіряємо що команда не змінилась поки йшли запити до Supabase
    if (getSelectedTeam() !== requestedTeam) {
      console.warn('loadData: команду змінено під час запиту', requestedTeam, '→', getSelectedTeam());
      showLoading(false);
      return;
    }

    renderAll(data);
    await loadTeamMembers();
    setUpdateTime(new Date());
    setDotOk();
  } catch(err) {
    showError('Помилка: ' + err.message);
    setDotError();
    console.error(err);
  } finally {
    showLoading(false);
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => loadData(true), REFRESH_INTERVAL);
}

function renderAll(data) {
  // БАГ 5: захист від рендеру неправильної команди (race condition / стара відповідь)
  const currentTeam = getSelectedTeam();
  if (data && data.team && data.team !== currentTeam) {
    console.warn('renderAll: відкинуто дані команди', data.team, '— зараз вибрана', currentTeam);
    return;
  }
  fullData = data;
  cachedFullData = data;
  // Завантажуємо конфіг графіків ПЕРЕД рендером KPI
  const team = getSelectedTeam();
  const kpiDefs = TEAM_KPI_CHARTS[team] || [];
  const kpiCountR = kpiDefs.length;
  const savedCfg = data.chartsConfig;

  if (savedCfg && Array.isArray(savedCfg) && savedCfg.length > 0) {
    if (savedCfg.length <= 5) {
      chartConfigs = [...kpiDefs.map(d=>({...d})), ...savedCfg];
    } else if (savedCfg.length === kpiCountR + 5) {
      chartConfigs = savedCfg;
      for (let i = 0; i < kpiCountR; i++) {
        chartConfigs[i] = {...(chartConfigs[i]||{}), ...kpiDefs[i]};
      }
    } else {
      chartConfigs = [...kpiDefs.map(d=>({...d})), ...GENERIC_DEFAULTS.map(d=>({...d}))];
    }
  } else {
    chartConfigs = JSON.parse(JSON.stringify(getDefaultCharts(team)));
  }
  // Перебудовуємо сітку та вкладки
  buildChartsGrid(team);
  renderMeta(data.meta);
  applyMonthFilter(data);
}

// ── МІСЯЦЬ → номер (для фільтрації дат) ──────────
const MONTH_MAP = {
  'Січень':1,'Лютий':2,'Березень':3,'Квітень':4,'Травень':5,'Червень':6,
  'Липень':7,'Серпень':8,'Вересень':9,'Жовтень':10,'Листопад':11,'Грудень':12
};

let fullData = null;       // повні дані з API (ніколи не фільтруються)
let cachedFullData = null; // відфільтровані дані для графіків

function onPeriodChange() {
  if (fullData) applyMonthFilter(fullData);
}
// Зворотна сумісність
function onMonthChange() { onPeriodChange(); }

function getSelectedYear() {
  const el = document.getElementById('yearSelect');
  return el ? el.value : '';
}
function getSelectedMonth() {
  const el = document.getElementById('monthSelect');
  return el ? el.value : '';
}

function applyMonthFilter(data) {
  const selYear  = getSelectedYear();   // "" або "2026"
  const selMonth = getSelectedMonth();  // "" або "Червень"
  const yNum = selYear ? parseInt(selYear, 10) : null;
  const mNum = selMonth ? (MONTH_MAP[selMonth] || null) : null;

  function matchesPeriod(dateStr) {
    if (!dateStr || !mNum) return true;
    const s = String(dateStr).trim();
    // Тижневий діапазон "07.07-13.07.2026"
    const weekRange = s.match(/^(\d{1,2})\.(\d{1,2})-\d{1,2}\.\d{1,2}\.(\d{4})$/);
    if (weekRange) {
      if (parseInt(weekRange[2], 10) !== mNum) return false;
      if (yNum && parseInt(weekRange[3], 10) !== yNum) return false;
      return true;
    }
    // Формат "dd.mm.yyyy"
    const p1 = s.split('.');
    if (p1.length >= 2 && /^\d{1,2}$/.test(p1[1])) {
      if (parseInt(p1[1], 10) !== mNum) return false;
      if (yNum && p1[2] && parseInt(p1[2], 10) !== yNum) return false;
      return true;
    }
    // Формат "yyyy-mm-dd"
    const p2 = s.match(/^(\d{4})-(\d{2})-\d{2}/);
    if (p2) {
      if (mNum !== null && parseInt(p2[2], 10) !== mNum) return false;
      if (yNum !== null && parseInt(p2[1], 10) !== yNum) return false;
      return true;
    }
    // Формат "Місяць Рік" (напр. "Червень 2026")
    const monthNames = Object.keys(MONTH_MAP);
    for (const mn of monthNames) {
      if (s.toLowerCase().includes(mn.toLowerCase())) {
        const labelMonth = MONTH_MAP[mn];
        const yearMatch = s.match(/\d{4}/);
        const labelYear = yearMatch ? parseInt(yearMatch[0], 10) : null;
        if (mNum !== null && labelMonth !== mNum) return false;
        if (yNum !== null && labelYear !== null && labelYear !== yNum) return false;
        return true;
      }
    }
    // Формат "yyyy" (річний)
    if (/^\d{4}$/.test(s)) {
      if (yNum !== null && parseInt(s, 10) !== yNum) return false;
      return true;
    }
    return true;
  }

  // Фільтруємо кожен графік згідно його типу періодичності
  function filterCharts(charts) {
    if (!charts) return charts || [];
    // Якщо жоден фільтр не обрано — все як є
    if (!yNum && !mNum) return charts;

    return charts.map((chartArr, idx) => {
      const cfg = chartConfigs[idx] || {};
      // Автодетект періодичності якщо не задано явно
      let period = cfg.period || null;
      if (!period && chartArr && chartArr.length > 0) {
        // Визначаємо по формату першої мітки
        const sample = String((chartArr[0] || {}).label || '');
        if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(sample) || /^\d{4}-\d{2}-\d{2}/.test(sample)) {
          period = 'daily';
        } else if (/тиж|week|нед/i.test(sample) || /^\d{1,2}\.\d{1,2}-\d{1,2}\.\d{1,2}\.\d{4}$/.test(sample)) {
          period = 'weekly';
        } else if (/^\d{4}$/.test(sample)) {
          period = 'yearly';
        } else {
          period = 'monthly';
        }
      }
      if (!period) period = 'monthly';

      if (period === 'yearly') {
        // Річні — фільтруються тільки по року, місяць ігнорується
        if (!yNum) return chartArr || [];
        return (chartArr || []).filter(r => {
          const s = String(r.label || '');
          const y = s.match(/\d{4}/);
          return y ? parseInt(y[0], 10) === yNum : true;
        });
      }
      if (period === 'monthly') {
        // Місячні — фільтруються тільки по року, місяць ігнорується
        if (!yNum) return chartArr || [];
        return (chartArr || []).filter(r => matchesPeriod(r.label, true));
      }
      // daily, weekly — фільтруються і по року, і по місяцю
      return (chartArr || []).filter(r => matchesPeriod(r.label, false));
    });
  }

  // matchesPeriod з можливістю ігнорувати місяць (для місячних графіків)
  function matchesPeriod(dateStr, ignoreMonth) {
    if (!dateStr) return true;
    const s = String(dateStr).trim();
    // Тижневий діапазон "07.07-13.07.2026"
    const weekRange = s.match(/^(\d{1,2})\.(\d{1,2})-\d{1,2}\.\d{1,2}\.(\d{4})$/);
    if (weekRange) {
      if (!ignoreMonth && mNum !== null && parseInt(weekRange[2], 10) !== mNum) return false;
      if (yNum !== null && parseInt(weekRange[3], 10) !== yNum) return false;
      return true;
    }
    // Формат "dd.mm.yyyy"
    const p1 = s.split('.');
    if (p1.length >= 2 && /^\d{1,2}$/.test(p1[1])) {
      if (!ignoreMonth && mNum !== null && parseInt(p1[1], 10) !== mNum) return false;
      if (yNum !== null && p1[2] && parseInt(p1[2], 10) !== yNum) return false;
      return true;
    }
    // Формат "yyyy-mm-dd"
    const p2 = s.match(/^(\d{4})-(\d{2})-\d{2}/);
    if (p2) {
      if (!ignoreMonth && mNum !== null && parseInt(p2[2], 10) !== mNum) return false;
      if (yNum !== null && parseInt(p2[1], 10) !== yNum) return false;
      return true;
    }
    // Формат "Місяць Рік"
    const monthNames = Object.keys(MONTH_MAP);
    for (const mn of monthNames) {
      if (s.toLowerCase().includes(mn.toLowerCase())) {
        if (!ignoreMonth && mNum !== null && MONTH_MAP[mn] !== mNum) return false;
        const ym = s.match(/\d{4}/);
        if (yNum !== null && ym && parseInt(ym[0], 10) !== yNum) return false;
        return true;
      }
    }
    // "yyyy"
    if (/^\d{4}$/.test(s)) {
      if (yNum !== null && parseInt(s, 10) !== yNum) return false;
      return true;
    }
    return true;
  }

  const daily    = data.daily || [];
  const weekly   = data.weekly || [];
  const problems = data.problems || [];
  const escals   = data.escalations || [];
  const corr     = data.corrective || [];
  const comments = data.comments || [];
  const monthly  = data.monthly || [];
  // Тільки графіки фільтруються по обраному періоду
  const charts   = filterCharts(data.charts);

  // cachedFullData = дані з відфільтрованими графіками
  cachedFullData = { ...data, daily, weekly, problems,
    escalations: escals, corrective: corr, comments, monthly, charts };

  renderKPI(daily, problems, data.partners, comments, charts);
  renderAllUserCharts(cachedFullData);

  allProblems    = problems;
  allEscalations = escals;
  allCorrective  = corr;
  allComments    = comments;
  renderProblems(allProblems, 'all');
  document.querySelectorAll('.filter-bar .chip').forEach((b,i)=>b.classList.toggle('active',i===0));
  renderEscalations(allEscalations);
  renderPartners(data.partners || [], data.agreements);
  renderComments(allComments);
  renderCorrective(allCorrective);
}

function renderMeta(meta) {
  if (!meta) return;
  setText('hTeamName', getSelectedTeam());
  setText('companyMission', meta.companyMission || '');
  setText('teamMission', meta.teamMission || '');
  setText('teamGoal', meta.teamGoal || '');
  renderValuesList('companyValues', meta.companyValues);
  renderValuesList('teamValues', meta.teamValues);
  // Спочатку наповнюємо дропдаун реальними періодами з даних
  populateMonthDropdown(fullData);
  // Встановлюємо рік і місяць за замовчуванням (останній період де є дані)
  const yearSel  = document.getElementById('yearSelect');
  const monthSel = document.getElementById('monthSelect');
  if (yearSel && !yearSel.value) {
    const periods = collectAllPeriods(fullData);
    if (periods.length) {
      const lastPeriod = periods[0]; // найновіший
      if (lastPeriod.year) yearSel.value = String(lastPeriod.year);
      const monthName = Object.keys(MONTH_MAP).find(n => MONTH_MAP[n] === lastPeriod.month);
      if (monthName && monthSel) monthSel.value = monthName;
    }
  }
}

// Витягує {month, year} з рядка дати (підтримує "dd.mm.yyyy" і "yyyy-mm-dd")
function extractPeriod(str) {
  if (!str) return null;
  const s = String(str).trim();
  // Тижневий формат "07.07-13.07.2026" — беремо місяць з першої дати
  const weekMatch = s.match(/^(\d{1,2})\.(\d{1,2})-\d{1,2}\.\d{1,2}\.(\d{4})$/);
  if (weekMatch) {
    const m = parseInt(weekMatch[2], 10);
    const y = parseInt(weekMatch[3], 10);
    return { month: m, year: y };
  }
  // dd.mm.yyyy
  const p1 = s.split('.');
  if (p1.length >= 2 && /^\d{1,2}$/.test(p1[1])) {
    const m = parseInt(p1[1], 10);
    if (m < 1 || m > 12) return null;
    const y = (p1[2] && /^\d{4}$/.test(p1[2])) ? parseInt(p1[2], 10) : null;
    return { month: m, year: y };
  }
  // yyyy-mm-dd
  const p2 = s.match(/^(\d{4})-(\d{2})-\d{2}/);
  if (p2) return { month: parseInt(p2[2], 10), year: parseInt(p2[1], 10) };
  return null;
}

// Збирає всі унікальні періоди {month, year} з даних
function collectAllPeriods(data) {
  if (!data) return [];
  const periods = new Map(); // key="YYYY-MM" -> {month, year}
  const collect = (str) => {
    const p = extractPeriod(str);
    if (!p) return;
    const key = (p.year || 0) + '-' + String(p.month).padStart(2,'0');
    periods.set(key, p);
  };
  (data.daily       || []).forEach(r => collect(r.date));
  (data.problems    || []).forEach(r => collect(r.date));
  (data.corrective  || []).forEach(r => collect(r.date));
  (data.escalations || []).forEach(r => collect(r.date));
  (data.comments    || []).forEach(r => collect(r.date));
  (data.charts      || []).forEach(arr => (arr || []).forEach(r => collect(r.label)));
  // Сортуємо по спаданню (новіші зверху)
  return Array.from(periods.values()).sort((a,b) => {
    const ay = a.year || 0, by = b.year || 0;
    if (ay !== by) return by - ay;
    return b.month - a.month;
  });
}

// Знаходить найновіший період у даних і повертає його як "Червень 2026"
// findLastMonthWithData видалено — замінена на collectAllPeriods


// Наповнює дропдаун `monthSelect` реальними періодами з даних
function populateMonthDropdown(data) {
  const yearSel  = document.getElementById('yearSelect');
  const monthSel = document.getElementById('monthSelect');
  if (!yearSel || !monthSel) return;

  const periods = collectAllPeriods(data);

  // Збираємо унікальні роки (спадаючий порядок)
  const years = [...new Set(periods.map(p => p.year).filter(Boolean))].sort((a,b) => b - a);

  // Збираємо унікальні місяці (за порядком у MONTH_MAP)
  const months = [...new Set(periods.map(p => p.month).filter(Boolean))].sort((a,b) => a - b);

  const currentYear  = yearSel.value;
  const currentMonth = monthSel.value;

  // Рік
  yearSel.innerHTML = '<option value="">Всі роки</option>';
  years.forEach(y => {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = String(y);
    yearSel.appendChild(opt);
  });
  if (currentYear && years.includes(parseInt(currentYear, 10))) {
    yearSel.value = currentYear;
  }

  // Місяць
  monthSel.innerHTML = '<option value="">Всі місяці</option>';
  months.forEach(m => {
    const name = Object.keys(MONTH_MAP).find(n => MONTH_MAP[n] === m);
    if (!name) return;
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    monthSel.appendChild(opt);
  });
  if (currentMonth && Array.from(monthSel.options).some(o => o.value === currentMonth)) {
    monthSel.value = currentMonth;
  }
}
function renderValuesList(id, valStr) {
  const el = document.getElementById(id);
  if (!el || !valStr) return;
  el.innerHTML = String(valStr).split(',').map(v=>v.trim()).filter(Boolean).map(v=>`<li>${escHtml(v)}</li>`).join('');
}

// ════════════════════════════════════════════════
// KPI
// ════════════════════════════════════════════════
function renderKPI(daily, problems, partners, comments, charts) {
  // БАГ 4: ЄДИНА ЛОГІКА ЕФЕКТИВНОСТІ — у % від плану для всіх команд
  // Це дозволяє порівнювати команди на одній шкалі 0–100%+
  const chart1Data = (charts || cachedFullData?.charts || fullData?.charts || [])[0] || [];
  if (chart1Data.length) {
    const vals = chart1Data.map(r => r.value).filter(v => v !== null && v !== undefined);
    if (vals.length) {
      const avg1  = Math.round(vals.reduce((a,b)=>a+b,0) / vals.length * 10) / 10;
      const cfg   = chartConfigs[0];
      const unit  = cfg?.unit || '';
      const plan  = cfg?.planValue;
      const planMin = cfg?.planMin != null && cfg?.planMin !== '' ? +cfg.planMin : null;
      const planMax = cfg?.planMax != null && cfg?.planMax !== '' ? +cfg.planMax : null;
      const hasCorridor = planMin != null || planMax != null;
      const label = cfg?.title || 'Графік 1';
      const dir   = cfg?.planDir || 'above';

      setText('kpiEffLabel', 'Ефективність команди');

      if (hasCorridor) {
        // Логіка коридору: якщо середнє в коридорі → 100%, поза → % відхилення від найближчої межі
        const okMin = planMin == null || avg1 >= planMin;
        const okMax = planMax == null || avg1 <= planMax;
        let eff;
        if (okMin && okMax) {
          eff = 100;
        } else {
          let deviationPct = 0;
          if (planMin != null && avg1 < planMin && planMin !== 0) {
            deviationPct = Math.abs((planMin - avg1) / planMin) * 100;
          } else if (planMax != null && avg1 > planMax && planMax !== 0) {
            deviationPct = Math.abs((avg1 - planMax) / planMax) * 100;
          }
          eff = Math.max(0, Math.round(100 - deviationPct));
        }
        setText('kpiEff', eff + '%');
        const factStr = avg1 + (unit ? ' ' + unit : '');
        const rangeStr = (planMin != null ? planMin : '−∞') + '..' + (planMax != null ? planMax : '+∞') + (unit ? ' ' + unit : '');
        setDelta('kpiEffDelta', `${factStr} у коридорі ${rangeStr}`, eff >= 100 ? 'up' : 'dn');
        const card = document.getElementById('kpiEff')?.closest('.kpi-card');
        if (card) {
          if (eff >= 100) card.style.setProperty('--accent', 'var(--c-green)');
          else if (eff >= 80) card.style.setProperty('--accent', 'var(--c-yellow)');
          else card.style.setProperty('--accent', 'var(--c-red)');
        }
      } else if (plan && plan > 0) {
        // Рахуємо ефективність у %
        let eff;
        if (dir === 'above') {
          // Треба бути вище плану: 100% = факт досяг плану, більше = краще
          eff = (avg1 / plan) * 100;
        } else {
          // Треба бути нижче плану (наприклад, час реагування, кількість помилок)
          // 100% = факт досяг плану (= план); якщо менше — краще
          eff = avg1 > 0 ? (plan / avg1) * 100 : 100;
        }
        eff = Math.round(eff);

        setText('kpiEff', eff + '%');
        // Підпис: показуємо факт vs план
        const factStr = avg1 + (unit ? ' ' + unit : '');
        const planStr = plan + (unit ? ' ' + unit : '');
        const arrow = dir === 'above' ? '≥' : '≤';
        setDelta('kpiEffDelta', `${factStr} ${arrow} ${planStr}`, eff >= 100 ? 'up' : 'dn');

        // Колір картки: зелений ≥100%, жовтий 80-99%, червоний <80%
        const card = document.getElementById('kpiEff')?.closest('.kpi-card');
        if (card) {
          if (eff >= 100) card.style.setProperty('--accent', 'var(--c-green)');
          else if (eff >= 80) card.style.setProperty('--accent', 'var(--c-yellow)');
          else card.style.setProperty('--accent', 'var(--c-red)');
        }
      } else {
        // Без плану — старий показ (середнє значення у власних одиницях)
        setText('kpiEff', avg1 + (unit ? ' ' + unit : ''));
        setDelta('kpiEffDelta', `немає плану (${vals.length} зап.)`, '');
        const card = document.getElementById('kpiEff')?.closest('.kpi-card');
        if (card) card.style.setProperty('--accent', 'var(--c-muted)');
      }
    } else {
      setText('kpiEffLabel', 'Ефективність команди');
      setText('kpiEff', '—');
      setDelta('kpiEffDelta', 'немає даних', '');
    }
  } else {
    setText('kpiEffLabel', 'Ефективність команди');
    setText('kpiEff', '—');
    setDelta('kpiEffDelta', 'немає даних', '');
  }

  // Блок 2 — кількість учасників команди
  const membersCnt = teamMembers?.length ?? 0;
  setText('kpiMV', membersCnt || '—');
  setDelta('kpiMVDelta', membersCnt ? `осіб у команді` : 'ще не додано', membersCnt ? 'up' : '');

  if (problems) {
    const open = problems.filter(p=>p.status!=='done').length;
    const over = problems.filter(p=>p.status==='over').length;
    setText('kpiProblems', open);
    setDelta('kpiProblemsDelta', `${over} прострочено`, over>0?'dn':'up');
  }
  if (partners) {
    const pending = partners.filter(p=>p.days&&p.days.includes(0)).length;
    setText('kpiPartners', partners.length);
    setDelta('kpiPartnersDelta', pending>0?`${pending} не підписано`:'всі підписано', pending>0?'warn':'up');
  }
  if (comments) {
    const done = comments.filter(c=>c.status==='done').length;
    setText('kpiComments', comments.length);
    setDelta('kpiCommentsDelta', `${done} вирішено`, done===comments.length?'up':'warn');
  }
}

// ════════════════════════════════════════════════
// БАЗОВІ УТИЛІТИ ГРАФІКІВ
// ════════════════════════════════════════════════
const CO = { gc:'rgba(226,230,240,.8)', tc:'#6b7491', tf:{size:10,family:'IBM Plex Mono'} };
function cScales(yMin, yMax, yCb) {
  return {
    x:{type:'category',ticks:{color:CO.tc,font:CO.tf,maxRotation:45,autoSkip:true,maxTicksLimit:15},grid:{color:CO.gc}},
    y:{min:yMin,max:yMax,ticks:{color:CO.tc,font:CO.tf,callback:yCb||(v=>v)},grid:{color:CO.gc}}
  };
}
function mkChart(id, cfg) {
  if (charts[id]) charts[id].destroy();
  const el = document.getElementById(id);
  if (!el) return;
  charts[id] = new Chart(el, cfg);
}

// ════════════════════════════════════════════════
// 5 НАЛАШТОВУВАНИХ ГРАФІКІВ (кожен — свій аркуш)
// ════════════════════════════════════════════════

const GENERIC_DEFAULTS = [
  { title:'Графік 1', tooltip:'Значення', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'', min:0, max:null, showPlan:true },
  { title:'Графік 2', tooltip:'Значення', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'', min:0, max:null, showPlan:true },
  { title:'Графік 3', tooltip:'Значення', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'', min:0, max:null, showPlan:true },
  { title:'Графік 4', tooltip:'Значення', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'', min:0, max:null, showPlan:true },
  { title:'Графік 5', tooltip:'Значення', type:'line', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'', min:0, max:null, showPlan:true },
];

// KPI-показники для кожної команди (з документу "KPI Команд")
const TEAM_KPI_CHARTS = {
  'Бухгалтерія': [
    { title:'Зарплата та відомості (строк до 7-го)', tooltip:'Днів', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'дн', min:0, max:null, showPlan:true, planValue:7, planDir:'below' },
    { title:'Проведення документів в BAS', tooltip:'%', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
    { title:'Документи на відвантаження (до 12:00)', tooltip:'%', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
    { title:'Документи через ЕДО', tooltip:'%', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:50, planDir:'above' },
  ],
  'Диспетчерська': [
    { title:'Строки виробництва (до 2 днів)', tooltip:'Днів', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'дн', min:0, max:null, showPlan:true, planValue:2, planDir:'below' },
    { title:'Маршрутні карти (1 доба)', tooltip:'Годин', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'год', min:0, max:null, showPlan:true, planValue:24, planDir:'below' },
    { title:'Приходні ордери (до 1 дня)', tooltip:'Днів', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'дн', min:0, max:null, showPlan:true, planValue:1, planDir:'below' },
    { title:'Дозамовлення при помилках', tooltip:'Кількість', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true },
  ],
  'Техкомпас': [
    { title:'Ресурсні специфікації (строк до 8 дн)', tooltip:'Днів', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'дн', min:0, max:null, showPlan:true, planValue:8, planDir:'below' },
    { title:'Якість специфікацій (0 помилок)', tooltip:'Помилок', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
    { title:'Програми розкрою та креслення', tooltip:'%', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
  ],
  'Портал знань': [
    { title:'КД в дедлайнах (90% вчасно)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:90, planDir:'above' },
    { title:'Чистота КД (≤1 інцидент)', tooltip:'Інцидентів', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:1, planDir:'below' },
  ],
  'Кулібіни': [
    { title:'Дедлайни (≤10% прострочень)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:null, showPlan:true, planValue:10, planDir:'below' },
    { title:'Повернення КД (≤10 креслень)', tooltip:'Креслень', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:10, planDir:'below' },
  ],
  'Тойота': [
    { title:'Готова техніка в строк (95%)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:95, planDir:'above' },
    { title:'Рекламації (<1 зовн, <5 внутр)', tooltip:'Кількість', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:5, planDir:'below' },
    { title:'ОП (=0 порушень)', tooltip:'Порушень', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
  ],
  'Майстри ланцюгів': [
    { title:'Своєчасність поставок', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:95, planDir:'above' },
    { title:'Закриття документів (до 10-го)', tooltip:'%', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
  ],
  'Склад': [
    { title:'Комплектація МЛ (100%, 3 дні)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
    { title:'Оприбуткування ТМЦ (2 дні)', tooltip:'Днів', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'дн', min:0, max:null, showPlan:true, planValue:2, planDir:'below' },
    { title:'Строк видачі ТМЦ', tooltip:'Днів', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'дн', min:0, max:null, showPlan:true },
    { title:'Наявність на дату відвантаження', tooltip:'%', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
  ],
  'Локомотив': [
    { title:'Реалізація (грн)', tooltip:'грн', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'грн', min:0, max:null, showPlan:true },
    { title:'Кількість ТКП', tooltip:'ТКП', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true },
    { title:'Кількість зустрічей', tooltip:'Зустрічей', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'шт', min:0, max:null, showPlan:true },
    { title:'Кількість дзвінків', tooltip:'Дзвінків', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true },
    { title:'Якість дзвінків', tooltip:'Оцінка', type:'line', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'', min:0, max:null, showPlan:true },
  ],
  'Маркетинг': [
    { title:'Кількість лідів (MQL)', tooltip:'Лідів', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true },
    { title:'Вартість ліда (CPL)', tooltip:'грн', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'грн', min:0, max:null, showPlan:true },
  ],
  'Ремкомплект': [
    { title:'Дзвінки → угода (конверсія)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:null, showPlan:true },
    { title:'Сума відвантаження', tooltip:'грн', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'грн', min:0, max:null, showPlan:true },
    { title:'План-факт по грошах', tooltip:'%', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
  ],
  'Фіксики': [
    { title:'Оцінка екосистеми BAS (4.5/5)', tooltip:'Оцінка', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'', min:0, max:5, showPlan:true, planValue:4.5, planDir:'above' },
  ],
  'Синергія': [
    { title:'Оцінка роботи команди (4.5/5)', tooltip:'Оцінка', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'', min:0, max:5, showPlan:true, planValue:4.5, planDir:'above' },
    { title:'Комплектація штату (дні закриття)', tooltip:'Днів', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'дн', min:0, max:null, showPlan:true },
    { title:'Кадрове діловодство (0 помилок)', tooltip:'Помилок', type:'bar', color:'#1a9e5c', lineColor:'#c0392b', unit:'шт', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
  ],
  'Беркут': [
    { title:'Працююче обладнання (простої)', tooltip:'Годин', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'год', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
    { title:'Планово-попередж. ремонт', tooltip:'%', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
  ],
  'Ефективність': [
    { title:'Доступність IT (0 простоїв, SLA)', tooltip:'%', type:'bar', color:'#d4a017', lineColor:'#1a9e5c', unit:'%', min:0, max:100, showPlan:true, planValue:100, planDir:'above' },
    { title:'Якість продукції ОТК (0 дефектів)', tooltip:'Дефектів', type:'bar', color:'#1a6fb5', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
    { title:'Безпека праці ОП (0 інцидентів)', tooltip:'Інцидентів', type:'bar', color:'#c0392b', lineColor:'#1a9e5c', unit:'шт', min:0, max:null, showPlan:true, planValue:0, planDir:'below' },
  ],
};

// Кількість KPI-графіків для команди
function getKpiCount(team) {
  return (TEAM_KPI_CHARTS[team] || []).length;
}

// Маппінг: позиція в сітці → chart_data.chart_idx в Supabase
function gridPosToDataIdx(pos, team) {
  const kc = getKpiCount(team || getSelectedTeam());
  if (pos < kc) return 100 + pos;
  return pos - kc;
}
function dataIdxToGridPos(dataIdx, team) {
  const kc = getKpiCount(team || getSelectedTeam());
  if (dataIdx >= 100) return dataIdx - 100;
  return kc + dataIdx;
}

// Повертає дефолтні графіки: KPI + загальні
function getDefaultCharts(team) {
  const kpi = TEAM_KPI_CHARTS[team] || [];
  return [...kpi, ...GENERIC_DEFAULTS];
}
const DEFAULT_CHARTS = GENERIC_DEFAULTS;

let chartConfigs = [];
let currentChartTab = 0;

// Динамічна побудова HTML-блоків графіків (KPI + загальні)
function buildChartsGrid(team) {
  const kpiCount = getKpiCount(team);
  const grid = document.getElementById('chartsGrid');
  if (!grid) return;

  // Знищуємо старі Chart.js інстанси
  for (const key of Object.keys(charts)) {
    if (charts[key] && key.startsWith('userChart')) { charts[key].destroy(); delete charts[key]; }
  }

  let html = '';

  // ── Блок KPI (якщо є для команди) ──
  const kpiDefaults = TEAM_KPI_CHARTS[team] || [];
  if (kpiCount > 0) {
    html += `<div style="grid-column:1/-1;margin-bottom:4px">
      <div class="charts-block-header charts-block-kpi">📊 KPI Показники</div>
    </div>`;
    for (let i = 0; i < kpiCount; i++) {
      // Назва KPI завжди з TEAM_KPI_CHARTS, не зі збережених конфігів
      const title = kpiDefaults[i]?.title || ('KPI ' + (i + 1));
      const span = (i === kpiCount - 1 && kpiCount % 2 === 1) ? ' style="grid-column:1/-1"' : '';
      html += `<div class="section" id="chartBox${i}"${span}>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
          <div class="section-title" style="margin-bottom:0;flex:1"><span id="chartTitle${i}">${escHtml(title)}</span></div>
          <button class="add-inline-btn" onclick="openChartDataAdd(${i})">+ Дані</button> <button class="add-inline-btn" onclick="openChartDataEdit(${i})" style="color:var(--c-muted)">✎ Редагувати</button>
        </div>
        <div class="chart-wrap" style="height:160px"><canvas id="userChart${i}"></canvas></div>
      </div>`;
    }
  }

  // ── Блок загальних графіків ──
  html += `<div style="grid-column:1/-1;margin-bottom:4px;margin-top:${kpiCount > 0 ? '10' : '0'}px">
    <div class="charts-block-header charts-block-generic">📈 Графіки</div>
  </div>`;
  for (let g = 0; g < 5; g++) {
    const idx = kpiCount + g;
    const cfg = chartConfigs[idx] || getDefaultCharts(team)[idx];
    const title = cfg?.title || ('Графік ' + (g + 1));
    const span = (g === 4) ? ' style="grid-column:1/-1"' : '';
    html += `<div class="section" id="chartBox${idx}"${span}>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <div class="section-title" style="margin-bottom:0;flex:1"><span id="chartTitle${idx}">${escHtml(title)}</span></div>
        <button class="add-inline-btn" onclick="openChartDataAdd(${idx})">+ Дані</button> <button class="add-inline-btn" onclick="openChartDataEdit(${idx})" style="color:var(--c-muted)">✎ Редагувати</button>
      </div>
      <div class="chart-wrap" style="height:160px"><canvas id="userChart${idx}"></canvas></div>
    </div>`;
  }

  grid.innerHTML = html;

  // Оновлюємо вкладки в модалці налаштувань
  buildChartTabs(team);
}

// Перебудова вкладок у модалці налаштувань
function buildChartTabs(team) {
  const tabRow = document.getElementById('chartTabRow');
  if (!tabRow) return;
  const kpiCount = getKpiCount(team);
  const total = kpiCount + 5;
  let html = '';
  for (let i = 0; i < total; i++) {
    const cfg = chartConfigs[i] || getDefaultCharts(team)[i];
    const title = cfg?.title || ('Графік ' + (i + 1 - kpiCount));
    const active = i === currentChartTab ? ' active' : '';
    html += `<button class="mtab${active}" onclick="switchChartTab(${i},this)">${escHtml(title)}</button>`;
  }
  tabRow.innerHTML = html;
}

function getChartStorageKey() {
  return 'chartsConfig_' + getSelectedTeam(); // fallback key (не використовується)
}

async function loadChartConfigs() {
  try {
    const team = getSelectedTeam();
    const rows3 = await supaGet('charts_config', `team=eq.${encodeURIComponent(team)}&select=config`);
    const savedCfg = rows3?.[0]?.config || null;
    const kpiDefs = TEAM_KPI_CHARTS[team] || [];
    const kpiCount = kpiDefs.length;

    if (savedCfg && Array.isArray(savedCfg) && savedCfg.length > 0) {
      if (savedCfg.length <= 5) {
        chartConfigs = [...kpiDefs.map(d=>({...d})), ...savedCfg];
      } else if (savedCfg.length === kpiCount + 5) {
        chartConfigs = savedCfg;
        for (let i = 0; i < kpiCount; i++) {
          chartConfigs[i] = {...(chartConfigs[i]||{}), ...kpiDefs[i]};
        }
      } else {
        chartConfigs = [...kpiDefs.map(d=>({...d})), ...GENERIC_DEFAULTS.map(d=>({...d}))];
      }
    } else {
      chartConfigs = JSON.parse(JSON.stringify(getDefaultCharts(team)));
    }
  } catch(e) {
    chartConfigs = JSON.parse(JSON.stringify(getDefaultCharts(getSelectedTeam())));
  }
}

// applyKpiTitles тепер інтегровано в renderAll/loadChartConfigs
function applyKpiTitles(team) {
  const kpiDefs = TEAM_KPI_CHARTS[team] || [];
  for (let i = 0; i < kpiDefs.length; i++) {
    if (chartConfigs[i]) {
      chartConfigs[i].title = kpiDefs[i].title;
    }
  }
}

async function saveChartConfigsToStorage() {
  try {
    const team2 = getSelectedTeam();
    await supaUpsert('charts_config', { team: team2, config: chartConfigs, updated_at: new Date().toISOString() }, 'team');
    sessionStorage.removeItem('dash_' + team2);
  } catch(e) {
    console.warn('Не вдалось зберегти конфіг графіків:', e.message);
  }
}

// ── Зворотна міграція: повертаємо дані з kpiCount..kpiCount+4 назад на 0..4 ──
// v4: скасовує попередні міграції v2/v3, щоб старі дані залишались на індексах 0-4
async function reverseChartMigration() {
  // v5: Міграція більше не потрібна — gridPosToDataIdx вирішує маппінг
  return;
  const KEY = 'chart_migration_reversed_v4';
  if (localStorage.getItem(KEY)) return;

  console.log('[Reverse v4] Перевірка та повернення chart_data на індекси 0-4...');
  let reversed = 0;

  for (const team of TEAMS_LIST) {
    const kpiCount = getKpiCount(team);
    if (kpiCount === 0) continue;

    const enc = encodeURIComponent(team);
    try {
      const allRows = await supaGet('chart_data', `team=eq.${enc}&select=id,chart_idx`);
      if (!allRows || allRows.length === 0) continue;

      const maxIdx = Math.max(...allRows.map(r => r.chart_idx));
      if (maxIdx <= 4) {
        console.log(`[Reverse v4] ${team}: maxIdx=${maxIdx}, дані вже на 0-4 — OK`);
        continue;
      }

      // Дані були зсунуті міграцією v2/v3: повертаємо kpiCount+g → g (від найменшого, щоб не було конфліктів)
      console.log(`[Reverse v4] ${team}: maxIdx=${maxIdx}, повертаємо на 0-4...`);
      for (let g = 0; g < 5; g++) {
        const fromIdx = kpiCount + g;
        if (fromIdx <= g) continue; // kpiCount=0, нічого зсувати
        try {
          await supaPatch('chart_data', `team=eq.${enc}&chart_idx=eq.${fromIdx}`, { chart_idx: g });
        } catch(e) {
          console.warn(`[Reverse v4] ${team} idx ${fromIdx}→${g}:`, e.message);
        }
      }

      // Повертаємо charts_config: якщо розширений (>5 елементів), витягуємо оригінальні 5 generic
      const cfgRows = await supaGet('charts_config', `team=eq.${enc}&select=config`);
      if (cfgRows?.[0]?.config && Array.isArray(cfgRows[0].config)) {
        const cfg = cfgRows[0].config;
        if (cfg.length > 5) {
          // Міграція v3 додала KPI-дефолти на початок: [KPI0..KPIn, generic0..generic4]
          // Витягуємо оригінальні generic конфіги
          const genericConfigs = cfg.slice(kpiCount, kpiCount + 5);
          await supaUpsert('charts_config', { team, config: genericConfigs, updated_at: new Date().toISOString() }, 'team');
          console.log(`[Reverse v4] ${team}: charts_config повернуто до 5 елементів`);
        }
      }

      reversed++;
      console.log(`[Reverse v4] ${team}: дані повернуто на індекси 0-4`);
    } catch(e) {
      console.warn(`[Reverse v4] Помилка для ${team}:`, e.message);
    }
  }

  // Очищуємо всі старі прапорці міграцій
  localStorage.removeItem('chart_idx_migrated_v3');
  localStorage.removeItem('chart_idx_migrated_v2');
  localStorage.setItem(KEY, Date.now().toString());

  if (reversed > 0) {
    console.log(`[Reverse v4] Завершено. Повернуто ${reversed} команд. Перезавантаження...`);
    for (const t of TEAMS_LIST) sessionStorage.removeItem('dash_' + t);
    location.reload();
  } else {
    console.log('[Reverse v4] Всі дані вже на правильних індексах.');
  }
}

// Рендер одного графіка з даних charts[idx]
// Конвертує будь-який формат дати → дд.мм.рррр, або залишає рядок як є
function fmtLabel(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') {
    const s = raw.trim();
    // Вже у форматі dd.mm.yyyy — повертаємо як є (НЕ парсимо через new Date!)
    if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(s)) return s;
    // Формат yyyy-mm-dd → конвертуємо в dd.mm.yyyy
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`;
    // Все інше (текст, "Тиждень 4", "Червень 2026") — як є
    return s;
  }
  // Date об'єкт
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    const dd = String(raw.getDate()).padStart(2,'0');
    const mm = String(raw.getMonth()+1).padStart(2,'0');
    const yyyy = raw.getFullYear();
    return `${dd}.${mm}.${yyyy}`;
  }
  return String(raw);
}

function renderUserChart(idx, fullData) {
  const cfg = chartConfigs[idx];
  if (!cfg) return;

  // Для KPI-графіків назва завжди з TEAM_KPI_CHARTS
  const team = getSelectedTeam();
  const kpiCount = getKpiCount(team);
  const kpiDefs = TEAM_KPI_CHARTS[team] || [];
  const title = (idx < kpiCount && kpiDefs[idx]) ? kpiDefs[idx].title : (cfg.title || ('Графік ' + (idx + 1 - kpiCount)));
  setText('chartTitle' + idx, title);

  let chartData = [...((fullData?.charts || [])[idx] || [])];

  // Сортування по даті або номеру (старі зліва, нові зправа)
  chartData.sort((a, b) => {
    const parseD = s => {
      const str = String(s).trim();
      // Тижневий діапазон "07.07-13.07.2026" — сортуємо по першій даті
      const weekRange = str.match(/^(\d{1,2})\.(\d{1,2})-\d{1,2}\.\d{1,2}\.(\d{4})$/);
      if (weekRange) return new Date(+weekRange[3], +weekRange[2]-1, +weekRange[1]).getTime();
      // дд.мм.рррр
      const p = str.split('.');
      if (p.length === 3 && p[2].length === 4) return new Date(+p[2], +p[1]-1, +p[0]).getTime();
      // yyyy-mm-dd
      if (/^\d{4}-\d{2}-\d{2}/.test(str)) return new Date(str).getTime();
      // "Тиждень N" або просто число
      const wkMatch = str.match(/(\d+)/);
      if (wkMatch) return +wkMatch[1];
      return 0;
    };
    return parseD(a.label) - parseD(b.label);
  });

  // Форматуємо мітки для осі X: рядок залишаємо як є
  const labels = chartData.map(r => String(r.label ?? ''));
  const values = chartData.map(r => r.value);

  // Пороги коридору мають пріоритет; planValue — застарілий одиничний варіант (для сумісності)
  const planMin = cfg.planMin != null && cfg.planMin !== '' ? +cfg.planMin : null;
  const planMax = cfg.planMax != null && cfg.planMax !== '' ? +cfg.planMax : null;
  const plan    = cfg.planValue != null ? +cfg.planValue : null;
  const dir     = cfg.planDir || 'above';
  const hasCorridor = planMin != null || planMax != null;
  const unitSuffix = cfg.unit ? ' ' + cfg.unit : '';

  // Кольори стовпців залежно від плану
  function getColor(val) {
    if (val == null) return '#e2e6f0';
    // Пріоритет: коридор
    if (hasCorridor) {
      const okMin = planMin == null || val >= planMin;
      const okMax = planMax == null || val <= planMax;
      if (okMin && okMax) return 'rgba(26,158,92,0.82)'; // зелений — у коридорі
      // Обчислюємо відхилення від найближчої межі у % від межі
      let deviationPct = 0;
      if (planMin != null && val < planMin && planMin !== 0) {
        deviationPct = Math.abs((planMin - val) / planMin) * 100;
      } else if (planMax != null && val > planMax && planMax !== 0) {
        deviationPct = Math.abs((val - planMax) / planMax) * 100;
      } else {
        deviationPct = 100;
      }
      if (deviationPct <= 20) return 'rgba(212,160,23,0.82)'; // жовтий
      return 'rgba(192,57,43,0.82)'; // червоний
    }
    // Одиничне значення (стара логіка)
    if (plan == null) return '#d4a017bb';
    if (dir === 'above') {
      if (val >= plan)       return 'rgba(26,158,92,0.82)';
      if (val >= plan * 0.9) return 'rgba(212,160,23,0.82)';
      return 'rgba(192,57,43,0.82)';
    } else {
      if (val <= plan)       return 'rgba(26,158,92,0.82)';
      if (val <= plan * 1.1) return 'rgba(212,160,23,0.82)';
      return 'rgba(192,57,43,0.82)';
    }
  }

  const barColors = values.map(v => v != null ? getColor(v) : '#e2e6f0');

  // Empty chart placeholder
  const wrapEl = document.getElementById('userChart' + idx)?.parentElement;
  if (wrapEl) {
    const oldEmpty = wrapEl.querySelector('.chart-empty');
    if (oldEmpty) oldEmpty.remove();
    if (chartData.length === 0) {
      wrapEl.insertAdjacentHTML('beforeend', '<div class="chart-empty"><div class="chart-empty-icon">📊</div><div class="chart-empty-text">Немає даних</div></div>');
    }
  }

  const datasets = [];
  if (cfg.type === 'line') {
    datasets.push({
      label: cfg.tooltip || cfg.title,
      data: values,
      borderColor: '#1a6fb5',
      backgroundColor: 'rgba(26,111,181,0.12)',
      borderWidth: 2, pointRadius: 3, fill: true, tension: 0.3,
      pointBackgroundColor: values.map(v => v != null ? getColor(v) : '#e2e6f0'),
    });
  } else {
    datasets.push({
      label: cfg.tooltip || cfg.title,
      data: values,
      backgroundColor: barColors,
      borderRadius: 3,
    });
  }

  // План на графіку
  if (cfg.showPlan !== false) {
    if (hasCorridor) {
      // Коридор — верхня і нижня межа + напівпрозора зафарбована зона між ними
      // Зона малюється як fill між двома лініями
      if (planMax != null) {
        datasets.push({
          label: 'Верхній поріг',
          data: Array(labels.length).fill(planMax),
          type: 'line',
          borderColor: 'rgba(26,158,92,0.9)',
          borderWidth: 2,
          borderDash: [6, 4],
          pointRadius: 0,
          fill: planMin != null ? '+1' : false, // зафарбовуємо до наступного датасету (нижнього порога)
          backgroundColor: 'rgba(26,158,92,0.08)',
          order: 99,
        });
      }
      if (planMin != null) {
        datasets.push({
          label: 'Нижній поріг',
          data: Array(labels.length).fill(planMin),
          type: 'line',
          borderColor: 'rgba(26,158,92,0.9)',
          borderWidth: 2,
          borderDash: [6, 4],
          pointRadius: 0,
          fill: false,
          order: 100,
        });
      }
    } else if (plan != null) {
      // Стара логіка: одна лінія плану
      datasets.push({
        label: 'План',
        data: Array(labels.length).fill(plan),
        type: 'line',
        borderColor: 'rgba(26,158,92,0.9)',
        borderWidth: 2,
        borderDash: [6, 4],
        pointRadius: 0,
        fill: false,
      });
    }
  }

  const yMax = cfg.max != null && cfg.max !== '' ? +cfg.max : undefined;
  const yMin = cfg.min != null ? +cfg.min : 0;

  mkChart('userChart' + idx, {
    type: cfg.type === 'line' ? 'line' : 'bar',
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => {
              if (ctx.dataset.label === 'План')            return `План: ${ctx.raw}${unitSuffix}`;
              if (ctx.dataset.label === 'Верхній поріг')   return `Верх. поріг: ${ctx.raw}${unitSuffix}`;
              if (ctx.dataset.label === 'Нижній поріг')    return `Ниж. поріг: ${ctx.raw}${unitSuffix}`;
              return `${ctx.dataset.label}: ${ctx.raw}${unitSuffix}`;
            }
          }
        }
      },
      scales: cScales(yMin, yMax, v => v + unitSuffix)
    }
  });
}

function renderAllUserCharts(fullData) {
  const total = chartConfigs.length || (getKpiCount(getSelectedTeam()) + 5);
  for (let i = 0; i < total; i++) renderUserChart(i, fullData);
}

// ── НАЛАШТУВАННЯ ГРАФІКІВ ────────────────────
function openChartSettings() {
  renderChartSettingsPanel(currentChartTab);
  document.getElementById('chartSettingsBackdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeChartSettings() {
  document.getElementById('chartSettingsBackdrop').classList.remove('open');
  document.body.style.overflow = '';
}
function closeChartSettingsOutside(e) {
  if (e.target === document.getElementById('chartSettingsBackdrop')) closeChartSettings();
}
function switchChartTab(idx, btn) {
  currentChartTab = idx;
  document.querySelectorAll('#chartTabRow .mtab').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  renderChartSettingsPanel(idx);
}

function renderChartSettingsPanel(idx) {
  const cfg = chartConfigs[idx] || getDefaultCharts(getSelectedTeam())[idx];
  document.getElementById('chartSettingsBody').innerHTML = `
    <div class="form-section">
      <div class="form-section-label">Загальне</div>
      <div class="form-grid">
        <div class="form-field full"><label class="field-label">Назва графіка</label>
          <input class="field-input" id="cs_title" value="${cfg.title||''}"></div>
        <div class="form-field full"><label class="field-label">Підпис у tooltip</label>
          <input class="field-input" id="cs_tooltip" value="${cfg.tooltip||''}"></div>
      </div>
    </div>
    <div class="form-section">
      <div class="form-section-label">Тип та кольори</div>
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Тип графіка</label>
          <select class="field-input" id="cs_type">
            <option value="bar" ${cfg.type==='bar'?'selected':''}>Стовпчастий</option>
            <option value="line" ${cfg.type==='line'?'selected':''}>Лінійний</option>
          </select></div>
        <div class="form-field"><label class="field-label">📅 Періодичність</label>
          <select class="field-input" id="cs_period">
            <option value="daily" ${cfg.period==='daily'?'selected':''}>Щоденний</option>
            <option value="weekly" ${cfg.period==='weekly'?'selected':''}>Щотижневий</option>
            <option value="monthly" ${(cfg.period||'monthly')==='monthly'?'selected':''}>Місячний</option>
            <option value="yearly" ${cfg.period==='yearly'?'selected':''}>Річний</option>
          </select></div>
      </div>
    </div>
    <div class="form-section">
      <div class="form-section-label">Шкала (вісь Y)</div>
      <div class="form-grid-3">
        <div class="form-field"><label class="field-label">Одиниця виміру</label>
          <input class="field-input" id="cs_unit" value="${cfg.unit||''}" placeholder="%, шт."></div>
        <div class="form-field"><label class="field-label">Мін.</label>
          <input class="field-input" type="number" id="cs_min" value="${cfg.min??0}"></div>
        <div class="form-field"><label class="field-label">Макс. (порожньо = авто)</label>
          <input class="field-input" type="number" id="cs_max" value="${cfg.max??''}"></div>
      </div>
    </div>
    <div class="form-section">
      <div class="form-section-label">План (можна задати як одне значення, коридор, тільки верхню або тільки нижню межу)</div>
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Нижній поріг (порожньо = немає)</label>
          <input class="field-input" type="number" id="cs_planMin" value="${cfg.planMin??''}" placeholder="напр. 80"></div>
        <div class="form-field"><label class="field-label">Верхній поріг (порожньо = немає)</label>
          <input class="field-input" type="number" id="cs_planMax" value="${cfg.planMax??''}" placeholder="напр. 100"></div>
        <div class="form-field"><label class="field-label">Одне значення плану (застаріле, для сумісності)</label>
          <input class="field-input" type="number" id="cs_planValue" value="${cfg.planValue??''}" placeholder="напр. 85"></div>
        <div class="form-field"><label class="field-label">Умова виконання (для одиничного значення)</label>
          <select class="field-input" id="cs_planDir">
            <option value="above" ${(cfg.planDir||'above')==='above'?'selected':''}>Добре — вище плану</option>
            <option value="below" ${cfg.planDir==='below'?'selected':''}>Добре — нижче плану</option>
          </select></div>
        <div class="form-field"><label class="field-label" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="cs_showPlan" ${cfg.showPlan!==false?'checked':''} style="width:16px;height:16px">
          Показувати план на графіку
        </label></div>
      </div>
      <div style="font-size:11px;color:var(--c-muted);margin-top:8px;line-height:1.5">
        💡 <b>Як це працює:</b> якщо задати обидва пороги — з'явиться коридор із зафарбованою зоною і двома пунктирними лініями. Тільки нижній — значення мають бути «не нижче». Тільки верхній — «не вище». Якщо задано лише «Одне значення» — стара логіка з однією лінією.
      </div>
    </div>
    <div class="form-section">
      <div class="form-section-label">Тригер — автоматична проблема</div>
      <div style="font-size:11px;color:var(--c-muted);font-family:var(--mono);margin-bottom:8px">
        Якщо за місяць значення потрапляє в зону певну кількість разів — автоматично створюється проблема в трекері
      </div>
      <div class="form-grid">
        <div class="form-field">
          <label class="field-label">🔴 Червона зона — більше ніж (разів/міс)</label>
          <input class="field-input" type="number" id="cs_triggerRed" min="0"
            value="${cfg.triggerRed??''}" placeholder="напр. 3 (0 = вимкнено)">
        </div>
        <div class="form-field">
          <label class="field-label">🟡 Жовта зона — більше ніж (разів/міс)</label>
          <input class="field-input" type="number" id="cs_triggerYellow" min="0"
            value="${cfg.triggerYellow??''}" placeholder="напр. 5 (0 = вимкнено)">
        </div>
        <div class="form-field">
          <label class="field-label">Відповідальний</label>
          <input class="field-input" type="text" id="cs_triggerResp"
            value="${cfg.triggerResp||''}" placeholder="Прізвище">
        </div>
        <div class="form-field full">
          <label class="field-label">Шаблон опису проблеми</label>
          <input class="field-input" id="cs_triggerDesc"
            value="${cfg.triggerDesc||''}" placeholder="напр. Показник виходить за межі норми">
        </div>
      </div>
    </div>
    <div style="background:var(--c-card);border:1px solid var(--c-border);border-radius:6px;padding:10px 12px;font-size:11px;color:var(--c-muted);font-family:var(--mono)">
      Аркуш: <b>«Графік${idx+1}»</b> · Колонки: Мітка | Значення<br>
      🟢 Зелений: виконано · 🟡 Жовтий: ±10% від плану · 🔴 Червоний: не виконано<br>
      ⚡ Тригер: щодня рахує випадки за поточний місяць. Запусти <b>setupDailyTrigger()</b> в Apps Script
    </div>`;
}

async function saveChartSettings() {
  const idx = currentChartTab;
  const maxVal = document.getElementById('cs_max').value;
  chartConfigs[idx] = {
    title:      document.getElementById('cs_title').value.trim(),
    tooltip:    document.getElementById('cs_tooltip').value.trim(),
    type:       document.getElementById('cs_type').value,
    period:     document.getElementById('cs_period').value,
    color:      chartConfigs[idx]?.color || '#d4a017',
    lineColor:  '#1a9e5c',
    unit:       document.getElementById('cs_unit').value.trim(),
    min:        +document.getElementById('cs_min').value || 0,
    max:        maxVal !== '' ? +maxVal : null,
    showPlan:   document.getElementById('cs_showPlan').checked,
    planMin:    document.getElementById('cs_planMin').value !== '' ? +document.getElementById('cs_planMin').value : null,
    planMax:    document.getElementById('cs_planMax').value !== '' ? +document.getElementById('cs_planMax').value : null,
    planValue:  document.getElementById('cs_planValue').value !== '' ? +document.getElementById('cs_planValue').value : null,
    planDir:    document.getElementById('cs_planDir').value,
    triggerRed:    document.getElementById('cs_triggerRed')?.value !== '' ? +document.getElementById('cs_triggerRed').value : null,
    triggerYellow: document.getElementById('cs_triggerYellow')?.value !== '' ? +document.getElementById('cs_triggerYellow').value : null,
    triggerResp:   document.getElementById('cs_triggerResp')?.value.trim() || '',
    triggerDesc:   document.getElementById('cs_triggerDesc')?.value.trim() || '',
  };
  await saveChartConfigsToStorage();
  const newTitle = chartConfigs[idx].title || ('Графік ' + (idx+1));
  document.querySelectorAll('#chartTabRow .mtab')[idx].textContent = newTitle;
  setText('chartTitle' + idx, newTitle);
  const dataToUse = cachedFullData || fullData;
  if (dataToUse) renderUserChart(idx, dataToUse);
  saveAllTriggers();
  const msg = document.getElementById('chartSettingsMsg');
  msg.textContent = '✓ Збережено!';
  msg.className = 'form-msg success';
  setTimeout(() => { msg.textContent = ''; }, 2000);
}

// ── ЗБЕРЕЖЕННЯ ТРИГЕРІВ В SHEETS ─────────────
async function saveAllTriggers() {
  // Тригери зберігаються як частина charts_config (вже в saveChartConfigsToStorage)
  // Окремий виклик до Worker більше не потрібен
  try {
    await saveChartConfigsToStorage();
  } catch(e) {
    console.warn('Тригери не збережені:', e.message);
  }
}

async function resetChartSettings() {
  if (!confirm('Скинути всі графіки до стандартних?')) return;
  chartConfigs = JSON.parse(JSON.stringify(getDefaultCharts(getSelectedTeam())));
  await saveChartConfigsToStorage();
  buildChartTabs(getSelectedTeam());
  buildChartsGrid(getSelectedTeam());
  renderChartSettingsPanel(currentChartTab);
  const dataToUse = cachedFullData || fullData;
  if (dataToUse) renderAllUserCharts(dataToUse);
  const msg = document.getElementById('chartSettingsMsg');
  msg.textContent = '✓ Скинуто';
  msg.className = 'form-msg success';
  setTimeout(() => { msg.textContent = ''; }, 2000);
}

// ── ДОДАВАННЯ ДАНИХ З ГРАФІКА ────────────────
// ════════════════════════════════════════════════
// РЕДАКТОР ДАНИХ ГРАФІКА
// ════════════════════════════════════════════════
let chartEditIdx  = 0;
let chartEditData = [];

function openChartDataEdit(idx) {
  chartEditIdx = idx;
  const cfg = chartConfigs[idx];
  document.getElementById('chartEditTitle').textContent = `✎ ${cfg?.title||'Графік '+(idx+1)} — редагування даних`;
  document.getElementById('chartEditMsg').textContent = '';
  const raw = (fullData?.charts||[])[idx]||[];
  chartEditData = raw.map(r=>({label:r.label||'',value:r.value??'',plan:r.plan??''}));
  renderChartEditTable();
  document.getElementById('chartEditModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeChartEdit() {
  document.getElementById('chartEditModal').classList.remove('open');
  document.body.style.overflow='';
}

function renderChartEditTable() {
  const tbody = document.getElementById('chartEditBody');
  if (!chartEditData.length) {
    tbody.innerHTML=`<tr><td colspan="4" style="text-align:center;padding:16px;color:var(--c-muted);font-size:12px">Немає даних</td></tr>`;
    return;
  }
  tbody.innerHTML = chartEditData.map((r,i)=>`<tr style="border-bottom:1px solid var(--c-border);${i%2===0?'background:#fafbfc':''}">
    <td style="padding:5px 8px">
      <input value="${escHtml(String(r.label))}" onchange="chartEditData[${i}].label=this.value"
        style="font-family:var(--mono);font-size:11px;padding:3px 6px;border:1px solid var(--c-border);border-radius:3px;width:110px;outline:none">
    </td>
    <td style="padding:5px 8px;text-align:center">
      <input type="number" value="${r.value??''}" onchange="chartEditData[${i}].value=this.value!==''?+this.value:null"
        style="font-family:var(--mono);font-size:12px;padding:3px 6px;border:1px solid var(--c-border);border-radius:3px;width:80px;text-align:center;outline:none">
    </td>
    <td style="padding:5px 8px;text-align:center">
      <input type="number" value="${r.plan??''}" placeholder="—" onchange="chartEditData[${i}].plan=this.value!==''?+this.value:''"
        style="font-family:var(--mono);font-size:12px;padding:3px 6px;border:1px solid var(--c-border);border-radius:3px;width:80px;text-align:center;outline:none;color:var(--c-muted)">
    </td>
    <td style="text-align:center;width:36px">
      <button onclick="deleteChartRow(${i})" style="font-size:16px;color:var(--c-red);background:transparent;border:none;cursor:pointer;padding:2px 6px">×</button>
    </td>
  </tr>`).join('');
}

function deleteChartRow(i) {
  chartEditData.splice(i,1);
  renderChartEditTable();
}

async function saveChartEdit() {
  const msg = document.getElementById('chartEditMsg');
  msg.textContent='Збереження...'; msg.style.color='var(--c-muted)';
  try {
    const team = getSelectedTeam();

    const dataIdx = gridPosToDataIdx(chartEditIdx, team);
    const chartFilter = `team=eq.${encodeURIComponent(team)}&chart_idx=eq.${dataIdx}`;
    // Зберігаємо старі дані, щоб при помилці запису можна було відновити їх.
    const oldRows = await supaGet('chart_data', `${chartFilter}&select=*`);
    const rows2 = chartEditData
      .filter(r => r.label || (r.value !== null && r.value !== ''))
      .map(r => ({ team, chart_idx: dataIdx, label: r.label, value: r.value, plan: r.plan || null }));

    try {
      await supaDelete('chart_data', chartFilter);
      if (rows2.length) await supaPost('chart_data', rows2);
    } catch (writeErr) {
      // Відновлюємо попередній стан, якщо новий запис не пройшов.
      try {
        await supaDelete('chart_data', chartFilter).catch(() => {});
        if (oldRows?.length) await supaPost('chart_data', oldRows);
      } catch (restoreErr) {
        console.error('Не вдалося відновити старі дані графіка:', restoreErr);
      }
      throw writeErr;
    }

    // Оновлюємо локальні дані
    const newData = chartEditData.filter(r=>r.label||(r.value!==null&&r.value!==''));
    if (fullData?.charts) fullData.charts[chartEditIdx] = newData;
    if (cachedFullData?.charts) cachedFullData.charts[chartEditIdx] = newData;
    sessionStorage.removeItem('dash_' + team);
    renderUserChart(chartEditIdx, cachedFullData||fullData);

    msg.textContent='✓ Збережено!'; msg.style.color='var(--c-green)';
    showToast('Дані оновлено','success');
    setTimeout(()=>closeChartEdit(),800);
  } catch(e) {
    msg.textContent='✕ '+e.message; msg.style.color='var(--c-red)';
  }
}

function openChartDataAdd(chartIdx) {
  const cfg = chartConfigs[chartIdx];
  const period = cfg?.period || 'monthly';
  currentQuickSection = '__chart__' + chartIdx;
  setText('quickAddTitle', '+ Дані: ' + (cfg?.title || ('Графік '+(chartIdx+1))));

  // Автозаповнення мітки залежно від періодичності
  let defaultLabel = '', placeholder = '', hint = '';
  const now = new Date();
  const dd = String(now.getDate()).padStart(2,'0');
  const mm = String(now.getMonth()+1).padStart(2,'0');
  const yyyy = now.getFullYear();
  const monthNames = Object.keys(MONTH_MAP);
  const currentMonthName = monthNames.find(n => MONTH_MAP[n] === now.getMonth()+1) || '';

  switch(period) {
    case 'daily':
      defaultLabel = `${dd}.${mm}.${yyyy}`;
      placeholder = 'dd.mm.yyyy (напр. 15.07.2026)';
      hint = '📅 Щоденний графік — вводіть дату кожного дня';
      break;
    case 'weekly':
      defaultLabel = `${dd}.${mm}.${yyyy}`;
      placeholder = 'Оберіть будь-який день тижня';
      hint = '📅 Щотижневий графік — оберіть дату, тиждень визначиться автоматично';
      break;
    case 'monthly':
      defaultLabel = `${currentMonthName} ${yyyy}`;
      placeholder = 'Червень 2026';
      hint = '📅 Місячний графік — один запис на місяць';
      break;
    case 'yearly':
      defaultLabel = String(yyyy);
      placeholder = '2026';
      hint = '📅 Річний графік — один запис на рік';
      break;
  }

  // Для щоденного і щотижневого — нативний date picker
  const useDatePicker = (period === 'daily' || period === 'weekly');
  const inputType = useDatePicker ? 'date' : 'text';
  const inputValue = useDatePicker ? `${yyyy}-${mm}-${dd}` : defaultLabel;

  document.getElementById('quickAddBody').innerHTML = `
    <div class="form-section">
      <div class="form-section-label">Аркуш: Графік${chartIdx+1} <span style="color:var(--c-muted);font-weight:400">(${hint})</span></div>
      <div class="form-grid">
        <div class="form-field full"><label class="field-label">Мітка (дата або назва)</label>
          <input class="field-input" type="${inputType}" id="cd_label" value="${inputValue}" placeholder="${placeholder}"></div>
        <div class="form-field full"><label class="field-label">Значення</label>
          <input class="field-input" type="number" id="cd_value" placeholder="87"></div>
      </div>
    </div>`;
  document.getElementById('quickAddMsg').textContent = '';
  window.__chartIdx = chartIdx;
  document.getElementById('quickAddBackdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('cd_value')?.focus(), 100);
}

// Перевизначаємо submitQuickAdd для графіків
const _origSubmitQuickAdd = window.submitQuickAdd;
window.submitQuickAdd = async function() {
  if (!currentQuickSection?.startsWith('__chart__')) {
    return _origSubmitQuickAdd?.();
  }
  const idx = window.__chartIdx;
  const btn = document.getElementById('quickAddBtn');
  const msg = document.getElementById('quickAddMsg');
  let label = document.getElementById('cd_label')?.value.trim();
  const value = document.getElementById('cd_value')?.value;
  const chartCfg = chartConfigs[idx] || {};
  const chartPeriod = chartCfg.period || 'monthly';

  // Конвертуємо date picker формат yyyy-mm-dd
  if (label && /^\d{4}-\d{2}-\d{2}$/.test(label)) {
    if (chartPeriod === 'weekly') {
      // Для тижневого — конвертуємо в діапазон тижня: "07.07-13.07.2026"
      const picked = new Date(label);
      const day = picked.getDay(); // 0=Нд, 1=Пн
      const mondayOffset = day === 0 ? -6 : 1 - day;
      const monday = new Date(picked);
      monday.setDate(picked.getDate() + mondayOffset);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      const fmt = d => `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}`;
      const yr = sunday.getFullYear();
      label = `${fmt(monday)}-${fmt(sunday)}.${yr}`;
    } else {
      // Для щоденного — dd.mm.yyyy
      const [y, m, d] = label.split('-');
      label = `${d}.${m}.${y}`;
    }
  }

  if (!label) { msg.textContent = '✕ Введіть мітку'; msg.className='form-msg error'; return; }
  if (value === '') { msg.textContent = '✕ Введіть значення'; msg.className='form-msg error'; return; }

  btn.disabled = true;
  msg.textContent = 'Збереження...';
  msg.className = 'form-msg';

  try {
    const team = getSelectedTeam();
    const dataIdx = gridPosToDataIdx(idx, team);
    await supaPost('chart_data', { team, chart_idx: dataIdx, label, value: +value, plan: null });
    sessionStorage.removeItem('dash_' + team);
    msg.textContent = '✓ Збережено!';
    msg.className = 'form-msg success';
    showToast('Дані збережено', 'success');
    setTimeout(() => { closeQuickAdd(); loadData(true); }, 900);
  } catch(e) {
    msg.textContent = '✕ ' + e.message;
    msg.className = 'form-msg error';
  } finally {
    btn.disabled = false;
  }
};


// ════════════════════════════════════════════════
// ТАБЛИЦІ З INLINE ЗМІНОЮ СТАТУСУ
// ════════════════════════════════════════════════
function statusSelect(rowIndex, section, currentStatus) {
  return `<select class="status-select" onchange="changeStatus(${rowIndex},'${section}',this)" title="Змінити статус">
    ${['done','wip','over','wait'].map(s=>`<option value="${s}"${s===currentStatus?' selected':''}>${STATUS_LABELS[s]}</option>`).join('')}
  </select>`;
}

async function changeStatus(rowIndex, section, selectEl) {
  const newStatus = selectEl.value;
  selectEl.classList.add('saving');
  selectEl.disabled = true;
  try {
    const maps = { problems: allProblems, escalations: allEscalations, corrective: allCorrective, comments: allComments };
    const tableMap = { problems: 'problems', escalations: 'escalations', corrective: 'corrective', comments: 'comments' };
    const row = maps[section]?.[rowIndex];
    if (!row?.id) throw new Error('ID не знайдено');

    await supaPatch(tableMap[section], `id=eq.${row.id}`, { status: newStatus });
    if (maps[section]?.[rowIndex]) maps[section][rowIndex].status = newStatus;
    sessionStorage.removeItem('dash_' + getSelectedTeam());
    showToast('Статус оновлено', 'success');
  } catch(e) {
    showToast('Помилка: ' + e.message, 'error');
  } finally {
    selectEl.classList.remove('saving');
    selectEl.disabled = false;
  }
}

// ── INLINE EDIT CELL ─────────────────────────────
function editCell(rowIndex, section, field, currentVal, label) {
  // Для полів з переліком кроків — перетворюємо "1. ... 2. ..." на нові рядки
  const displayVal = formatSteps(currentVal);
  const encoded = encodeURIComponent(currentVal || '');
  return `<td class="edit-cell" id="cell_${section}_${rowIndex}_${field}" data-val="${encoded}" data-section="${section}" data-row="${rowIndex}" data-field="${field}" data-label="${escHtmlAttr(label)}">
    ${currentVal
      ? `<span class="cell-val" onclick="activateEditFromCell(this.parentNode)">${displayVal}</span>`
      : `<button class="write-btn" onclick="activateEditFromCell(this.parentNode)">✎ ${label}</button>`
    }
  </td>`;
}

// Викликається з cell — читає всі параметри з data-* атрибутів
function activateEditFromCell(cellEl) {
  if (!cellEl) return;
  const section  = cellEl.dataset.section;
  const rowIndex = parseInt(cellEl.dataset.row, 10);
  const field    = cellEl.dataset.field;
  const label    = cellEl.dataset.label;
  const val      = decodeURIComponent(cellEl.dataset.val || '');
  activateEdit(section, rowIndex, field, val, label);
}

// Розбиває суцільний текст типу "1. Один. 2. Два. 3. Три." на окремі рядки
function formatSteps(val) {
  if (!val) return '';
  let s = String(val).trim();
  // Якщо вже є переноси — не чіпаємо
  if (s.includes('\n')) return escHtml(s);
  // Шукаємо шаблон "N. " або "N) " після пробілу — це ознака списку
  // Розбиваємо на кроки, зберігаючи номери
  const pattern = /(?<=\s)(?=\d+[\.\)]\s)/g;
  const parts = s.split(pattern).map(p => p.trim()).filter(Boolean);
  if (parts.length > 1) return parts.map(p => escHtml(p)).join('\n');
  return escHtml(s);
}

// escQ видалено — більше не використовується

function activateEdit(section, rowIndex, field, currentVal, label) {
  const cellId = `cell_${section}_${rowIndex}_${field}`;
  const cell = document.getElementById(cellId);
  if (!cell) return;
  const isMultiline = ['steps','action','desc','text','description','comment'].includes(field);
  // Зберігаємо старе значення у data-old щоб cancel міг його відновити
  cell.setAttribute('data-old', encodeURIComponent(currentVal || ''));
  cell.innerHTML = isMultiline
    ? `<textarea class="inline-input" id="inp_${cellId}" rows="3" style="width:100%;min-width:140px">${escHtml(currentVal)}</textarea>
       <div class="inline-actions">
         <button class="inline-save" onclick="saveInlineEdit('${section}',${rowIndex},'${field}','${cellId}','${escHtmlAttr(label)}')">✓</button>
         <button class="inline-cancel" onclick="cancelInlineEditFromCell(this.closest('.edit-cell'))">✕</button>
       </div>`
    : `<input class="inline-input" id="inp_${cellId}" type="text" value="${escHtmlAttr(currentVal)}" style="width:100%;min-width:120px">
       <div class="inline-actions">
         <button class="inline-save" onclick="saveInlineEdit('${section}',${rowIndex},'${field}','${cellId}','${escHtmlAttr(label)}')">✓</button>
         <button class="inline-cancel" onclick="cancelInlineEditFromCell(this.closest('.edit-cell'))">✕</button>
       </div>`;
  const inp = document.getElementById('inp_' + cellId);
  if (inp) { inp.focus(); inp.select && inp.select(); }
}

function cancelInlineEditFromCell(cellEl) {
  if (!cellEl) return;
  cancelInlineEdit(cellEl.dataset.section, +cellEl.dataset.row, cellEl.dataset.field);
}

async function saveInlineEdit(section, rowIndex, field, cellId, label) {
  const inp = document.getElementById('inp_' + cellId);
  if (!inp) return;
  const newVal = inp.value.trim();
  const cell = document.getElementById(cellId);
  if (cell) cell.innerHTML = '<span style="color:var(--c-muted);font-size:11px">Збереження...</span>';

  // Мапінг UI-полів → колонки Supabase
  // (в UI історично використовуються "steps", "resp", "action", а в БД — "action", "responsible")
  const FIELD_MAP = {
    problems:    { steps: 'action',     resp: 'responsible' },
    escalations: { action: 'action',    resp: 'responsible' },
    corrective:  { action: 'action',    resp: 'responsible' },
    comments:    { text: 'description' },
  };
  const dbField = FIELD_MAP[section]?.[field] || field;

  try {
    const maps = { problems: allProblems, escalations: allEscalations, corrective: allCorrective, comments: allComments };
    const tableMap = { problems: 'problems', escalations: 'escalations', corrective: 'corrective', comments: 'comments' };
    const row = maps[section]?.[rowIndex];
    if (!row?.id) throw new Error('ID не знайдено');

    await supaPatch(tableMap[section], `id=eq.${row.id}`, { [dbField]: newVal });
    // Оновлюємо і UI-поле, і DB-поле локально
    if (maps[section]?.[rowIndex]) {
      maps[section][rowIndex][field] = newVal;
      maps[section][rowIndex][dbField] = newVal;
    }

    sessionStorage.removeItem('dash_' + getSelectedTeam());
    showToast('Збережено', 'success');

    // 🔔 Сповіщення: коментар до зауваження → автору зауваження
    if (section === 'comments' && field === 'comment' && newVal) {
      const fromTeam = row.from_team;
      if (fromTeam && fromTeam !== getSelectedTeam()) {
        await createNotification(fromTeam, 'comment_reply',
          `Відповідь на ваше зауваження`,
          `${getSelectedTeam()}: ${newVal.slice(0, 200)}`,
          'comment', row.id
        );
      }
    }

    rerenderSection(section);
  } catch(e) {
    showToast('Помилка: ' + e.message, 'error');
    rerenderSection(section);
  }
}

function cancelInlineEdit(section, rowIndex, field) {
  rerenderSection(section);
}

function rerenderSection(section) {
  if (section === 'problems')    renderProblems(allProblems, currentProbFilter);
  if (section === 'escalations') renderEscalations(allEscalations);
  if (section === 'corrective')  renderCorrective(allCorrective);
  if (section === 'comments')    renderComments(allComments);
}

let currentProbFilter = 'all';

function renderProblems(problems, filter) {
  currentProbFilter = filter || 'all';
  const filtered = currentProbFilter==='all' ? problems : problems.filter(p=>p.status===currentProbFilter);
  document.getElementById('probBody').innerHTML = filtered.map((p,i)=>{
    // Знаходимо реальний індекс у allProblems (не у відфільтрованому!)
    const realIdx = allProblems.findIndex(x => x.id === p.id);
    return `<tr>
    <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted);white-space:nowrap">${p.date}</td>
    ${editCell(realIdx,'problems','description', p.description||p.desc||'', 'Написати опис')}
    ${editCell(realIdx,'problems','steps', p.action||p.steps||'', 'Написати кроки')}
    ${editCell(realIdx,'problems','resp',  p.responsible||p.resp||'',  'Відп.')}
    ${editCell(realIdx,'problems','comment', p.comment||'', 'Додати результат')}
    <td>${statusSelect(realIdx,'problems',p.status)}</td>
    <td style="text-align:center;white-space:nowrap">
      <button class="mkcd-btn" onclick="createCDFromProblem(${p.id})" title="Створити коригуючу дію з цієї проблеми">➡️ КД</button>
      <button class="row-del-btn" onclick="deleteProblem(${p.id})" title="Видалити проблему">🗑</button>
    </td>
  </tr>`;
  }).join('') || emptyRow(7,'Немає записів');
}

function filterProbs(filter, btn) {
  document.querySelectorAll('.filter-bar .chip').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  renderProblems(allProblems, filter);
}

// Видаляє проблему з БД
async function deleteProblem(problemId) {
  const problem = allProblems.find(p => p.id === problemId);
  if (!problem) return;
  const desc = problem.description || problem.desc || '(без опису)';
  if (!confirm(`Видалити проблему?\n\n"${desc}"\n\nДію не можна скасувати.`)) return;

  try {
    await supaDelete('problems', `id=eq.${problemId}`);
    allProblems = allProblems.filter(p => p.id !== problemId);
    sessionStorage.removeItem('dash_' + getSelectedTeam());
    renderProblems(allProblems, currentProbFilter);
    showToast('Видалено', 'success');
  } catch(e) {
    showToast('Помилка: ' + e.message, 'error');
  }
}

// Створює коригуючу дію з обраної проблеми
async function createCDFromProblem(problemId) {  const problem = allProblems.find(p => p.id === problemId);
  if (!problem) {
    showToast('Проблема не знайдена', 'error');
    return;
  }
  if (!confirm(`Створити КД з цієї проблеми?\n\n"${problem.description || problem.desc || ''}"`)) return;

  const team = getSelectedTeam();
  const today = new Date();
  const dateStr = today.toISOString().slice(0,10); // YYYY-MM-DD

  try {
    const payload = {
      team: team,
      date: dateStr,
      description: problem.description || problem.desc || '',
      responsible: problem.responsible || problem.resp || '',
      status: 'wait',
      source_problem_id: problemId,
    };
    const rows = await supaPost('corrective', payload);
    // Оновлюємо локальний список КД
    if (rows && rows[0]) {
      const r = rows[0];
      allCorrective.unshift({
        date: r.date,
        description: r.description,
        responsible: r.responsible,
        deadline: r.deadline,
        status: r.status,
        id: r.id,
        source_problem_id: r.source_problem_id,
      });
      renderCorrective(allCorrective);
    }
    sessionStorage.removeItem('dash_' + team);
    showToast('✓ КД створено з проблеми №' + problemId, 'success');

    // 🔔 Сповіщення: КД створено
    await createNotification(team, 'cd_created',
      `Нову КД створено з проблеми`,
      `${problem.description || problem.desc || ''}`.slice(0, 200),
      'corrective', rows?.[0]?.id
    );
  } catch(e) {
    showToast('Помилка: ' + e.message, 'error');
  }
}

function renderEscalations(escalations) {
  document.getElementById('escalBody').innerHTML = escalations.map((e,i)=>`<tr data-record-id="${escHtmlAttr(String(e.id))}">
    <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted);white-space:nowrap">${e.date}</td>
    <td style="font-size:11px;max-width:160px">${e.description||e.desc||'—'}</td>
    ${editCell(i,'escalations','action', e.responsible||e.action||'', 'Написати дію')}
    <td>${statusSelect(i,'escalations',e.status)}</td>
  </tr>`).join('') || emptyRow(4,'Немає записів');
}

// Тестові дані партнерів (поки API не має цих полів)
const DEMO_PARTNERS = [
  {team:'Фіксики',    agreement:'Проведення інструктажів з питань охорони праці та пожежної безпеки', deadline:'30.12.2025', active:true},
  {team:'Фіксики',    agreement:'Виконання вимог нормативно-правових актів з ОП та ПБ в офісі та виробництві', deadline:'30.12.2025', active:true},
  {team:'Фіксики',    agreement:'Брати участь в тестуванні доробок в BAS', deadline:'30.12.2025', active:true},
  {team:'Бухгалтерія',agreement:'Проведення інструктажів з питань охорони праці та пожежної безпеки', deadline:'30.12.2025', active:true},
  {team:'Бухгалтерія',agreement:'Виконання вимог нормативно-правових актів з ОП та ПБ в офісі та виробництві', deadline:'30.12.2025', active:true},
  {team:'Бухгалтерія',agreement:'Брати участь в тестуванні доробок в BAS', deadline:'30.12.2025', active:true},
  {team:'Запчасти_ОП',agreement:'Проведення інструктажів з питань охорони праці та пожежної безпеки', deadline:'30.12.2025', active:true},
  {team:'Запчасти_ОП',agreement:'Виконання вимог нормативно-правових актів з ОП та ПБ в офісі та виробництві', deadline:'30.12.2025', active:true},
  {team:'Запчасти_ОП',agreement:'Брати участь в тестуванні доробок в BAS', deadline:'30.12.2025', active:true},
];

function renderPartners(partners, agreements) {
  const ag = agreements || {};
  const activeCount   = ag.configured ? (ag.active   ?? 0) : 26;
  const inactiveCount = ag.configured ? (ag.inactive ?? 0) : 9;

  setText('partnerActiveCount',   activeCount);
  setText('partnerInactiveCount', inactiveCount);
  setText('kpiPartners', activeCount + inactiveCount);
  setDelta('kpiPartnersDelta', `${inactiveCount} не підписано`, inactiveCount > 0 ? 'warn' : 'up');

  const problems = ag.problem || [];
  const body = document.getElementById('partnerList');

  if (!ag.configured) { renderPartnerDemo(); return; }

  if (activeCount === 0 && inactiveCount === 0) {
    body.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:16px;font-size:12px;color:var(--c-muted)">
      Угоди ще не додані. <a href="agreements.html" style="color:var(--c-blue)">Перейти до матриці угод →</a>
    </td></tr>`;
    return;
  }

  if (problems.length === 0) {
    body.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--c-green);padding:16px;font-size:12px;font-family:var(--mono)">
      ✓ Всі угоди підписані</td></tr>`;
    return;
  }

  body.innerHTML = problems.map((r, i) => {
    const statusCls = r.status === 'wait' ? 'pill-wait' : 'pill-over';
    const statusLbl = r.status === 'wait' ? 'На підписі' : 'Не підписана';
    const team = getSelectedTeam();
    // Посилання на картку угоди в agreements.html
    const cardUrl = `agreements.html?teamA=${encodeURIComponent(team)}&teamB=${encodeURIComponent(r.partner)}`;
    return `<tr>
      <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted)">${i+1}</td>
      <td style="font-weight:500;font-size:12px;white-space:nowrap">${r.partner}</td>
      <td style="font-size:11px;max-width:180px">${r.desc}</td>
      <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted);white-space:nowrap">${r.date||'—'}</td>
      <td style="font-size:10px;font-family:var(--mono);white-space:nowrap">
        <span style="color:${r.acceptedUs?'var(--c-green)':'var(--c-red)'}">${r.acceptedUs?'✓':'✗'} Ми</span>
        &nbsp;
        <span style="color:${r.acceptedPartner?'var(--c-green)':'var(--c-red)'}">${r.acceptedPartner?'✓':'✗'} Партнер</span>
      </td>
      <td><span class="pill ${statusCls}">${statusLbl}</span></td>
      <td><a href="${cardUrl}" style="font-family:var(--mono);font-size:10px;color:var(--c-blue);text-decoration:none;padding:2px 7px;border:1px solid var(--c-blue);border-radius:3px;white-space:nowrap" title="Відкрити картку угоди">✎ Підписати</a></td>
    </tr>`;
  }).join('');
}

function renderPartnerDemo() {
  const today = new Date();
  document.getElementById('partnerList').innerHTML = DEMO_PARTNERS.map((r,i) => {
    const act = !r.deadline || (() => {
      const p = r.deadline.split('.'); if(p.length<3) return true;
      return new Date(+p[2],+p[1]-1,+p[0]) >= today;
    })();
    return `<tr>
      <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted)">${i+1}</td>
      <td style="font-weight:500;font-size:12px;white-space:nowrap">${r.team||'—'}</td>
      <td style="font-size:12px;max-width:240px">${r.agreement||'—'}</td>
      <td colspan="3" style="white-space:nowrap">
        <span class="pill ${act?'pill-done':'pill-over'}">${r.deadline||'—'}</span>
      </td>
    </tr>`;
  }).join('') || emptyRow(6,'Немає даних');
}

function isPartnerActive(r, today) {
  if (r.active === false) return false;
  if (!r.deadline) return true;
  const parts = String(r.deadline).split('.');
  if (parts.length < 3) return true;
  return new Date(+parts[2], +parts[1]-1, +parts[0]) >= today;
}

function renderComments(comments) {
  document.getElementById('commentsList').innerHTML = comments.map((c,i)=>`
    <div class="comment-card" data-record-id="${escHtmlAttr(String(c.id))}">
      <div class="comment-meta">
        <span class="comment-source">${c.source||c.author||'—'}</span>
        <span style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="comment-date">${c.date}</span>
          ${statusSelect(i,'comments',c.status)}
        </span>
      </div>
      <div class="comment-text">${c.text||c.description||'—'}</div>
      <div style="margin-top:6px;display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap">
        <div id="cell_comments_${i}_text" data-val="${encodeURIComponent(c.text||c.description||'')}" data-section="comments" data-row="${i}" data-field="text" data-label="Редагувати текст">
          <button class="write-btn" onclick="activateEditFromCell(this.parentNode)">✎ Редагувати</button>
        </div>
        <div id="cell_comments_${i}_comment" data-val="${encodeURIComponent(c.comment||'')}" data-section="comments" data-row="${i}" data-field="comment" data-label="Додати коментар">
          ${c.comment
            ? `<span class="cell-val" onclick="activateEditFromCell(this.parentNode)" style="background:#fff4c2;padding:4px 8px;border-radius:4px;border-left:3px solid #d4a017;white-space:pre-wrap;display:block"><b>💬</b> ${escHtml(c.comment)}</span>`
            : `<button class="write-btn" onclick="activateEditFromCell(this.parentNode)">💬 Додати коментар</button>`
          }
        </div>
      </div>
    </div>`).join('') || '<div style="color:var(--c-muted);font-size:12px;padding:8px">Немає записів</div>';
}

function renderCorrective(corrective) {
  document.getElementById('corrBody').innerHTML = corrective.map((r,i)=>{
    const sourceBadge = r.source_problem_id
      ? ` <span class="cd-source-badge" title="Створено з проблеми №${r.source_problem_id}">🔗 з проблеми</span>`
      : '';
    return `<tr data-record-id="${escHtmlAttr(String(r.id))}">
      <td style="font-family:var(--mono);font-size:11px;color:var(--c-muted)">${r.n||(i+1)}</td>
      <td style="font-size:11px;max-width:120px">${r.description||r.desc||'—'}${sourceBadge}</td>
      ${editCell(i,'corrective','action', r.description||r.action||'', 'Написати дію')}
      ${editCell(i,'corrective','resp',   r.responsible||r.resp||'',   'Відп.')}
      <td style="font-family:var(--mono);font-size:10px;color:var(--c-muted);white-space:nowrap">${r.date}</td>
      <td>${statusSelect(i,'corrective',r.status)}</td>
    </tr>`;
  }).join('') || emptyRow(6,'Немає записів');
}

// ════════════════════════════════════════════════
// МОДАЛЬНА ФОРМА
// ════════════════════════════════════════════════
function openModal() {
  // встановити сьогоднішню дату в полях дат
  const today = new Date().toISOString().slice(0,10);
  ['d_date','p_date','e_date','c_date'].forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = today;
  });
  document.getElementById('modalBackdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  document.getElementById('modalBackdrop').classList.remove('open');
  document.body.style.overflow = '';
  document.getElementById('formMsg').textContent = '';
}
function closeModalOutside(e) {
  if (e.target === document.getElementById('modalBackdrop')) closeModal();
}

function switchTab(tab, btn) {
  currentTab = tab;
  document.querySelectorAll('.mtab').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.form-panel').forEach(p=>p.classList.remove('active'));
  document.getElementById('panel-' + tab).classList.add('active');
  document.getElementById('formMsg').textContent = '';
}

function switchSubtype(type, btn) {
  currentSubtype = type;
  document.querySelectorAll('.stype-btn').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.data-subpanel').forEach(p=>p.style.display='none');
  document.getElementById('sub-' + type).style.display = 'block';
}

async function submitForm() {
  const btn = document.getElementById('submitBtn');
  const msg = document.getElementById('formMsg');
  btn.disabled = true;
  msg.textContent = 'Збереження...';
  msg.className = 'form-msg';

  try {
    let section, data;

    if (currentTab === 'comments') {
      section = 'comments';
      data = {
        text:   document.getElementById('c_text').value.trim(),
        source: document.getElementById('c_source').value.trim(),
        author: document.getElementById('c_author').value.trim(),
        date:   document.getElementById('c_date').value,
        status: document.getElementById('c_status').value,
      };
      if (!data.text) throw new Error('Введіть текст зауваження');
    } else {
      section = currentSubtype;
      if (currentSubtype === 'problem') {
        data = {
          date:   document.getElementById('p_date').value,
          desc:   document.getElementById('p_desc').value.trim(),
          steps:  document.getElementById('p_steps').value.trim(),
          resp:   document.getElementById('p_resp').value.trim(),
          status: document.getElementById('p_status').value,
        };
        section = 'problems';
        if (!data.desc) throw new Error('Введіть опис проблеми');
      } else if (currentSubtype === 'escalation') {
        data = {
          date:   document.getElementById('e_date').value,
          desc:   document.getElementById('e_desc').value.trim(),
          action: document.getElementById('e_action').value.trim(),
          status: document.getElementById('e_status').value,
        };
        section = 'escalations';
        if (!data.desc) throw new Error('Введіть опис ескалації');
      } else if (currentSubtype === 'partner') {
        data = {
          name: document.getElementById('pr_name').value.trim(),
          days: [0,1,2,3,4,5].map(i => document.getElementById('pr_d'+i).checked ? 1 : 0),
          comment: document.getElementById('pr_comment').value.trim(),
        };
        section = 'partners';
        if (!data.name) throw new Error('Введіть назву партнера');
      }
    }

    const team = getSelectedTeam();
    const tableMap2 = {
      problems:    { table: 'problems',    row: d => ({ team, date: d.date, description: d.desc, action: d.action, responsible: d.responsible, status: d.status || 'wip' }) },
      corrective:  { table: 'corrective',  row: d => ({ team, date: d.date, description: d.desc, responsible: d.responsible, deadline: d.deadline, status: d.status || 'wip' }) },
      escalations: { table: 'escalations', row: d => ({ team, date: d.date, description: d.desc, action: d.action, responsible: d.responsible, status: d.status || 'wip' }) },
      comments:    { table: 'comments',    row: d => ({ team, date: d.date, description: d.text || d.desc, author: [d.source, d.author].filter(Boolean).join(' — ') || null, from_team: d.source || null, status: d.status || 'open' }) },
    };
    const mapping2 = tableMap2[section];
    if (!mapping2) throw new Error('Невідома секція: ' + section);
    const insertedRows2 = await supaPost(mapping2.table, mapping2.row(data));
    const insertedRow2 = Array.isArray(insertedRows2) ? insertedRows2[0] : null;
    sessionStorage.removeItem('dash_' + team);

    // 🔔 Нова ескалація → поточній команді
    if (section === 'escalations') {
      await createNotification(
        team,
        'escalation',
        'Нова ескалація',
        `${data.desc || ''}`.slice(0, 200),
        'escalation',
        insertedRow2?.id
      );
    }

    msg.textContent = '✓ Збережено!';
    msg.className = 'form-msg success';
    showToast('Дані збережено', 'success');
    setTimeout(() => { closeModal(); loadData(true); }, 1200);

  } catch(err) {
    msg.textContent = '✕ ' + err.message;
    msg.className = 'form-msg error';
  } finally {
    btn.disabled = false;
  }
}

function getToken() {
  // Legacy compatibility. Authentication is intentionally not faked here.
  return null;
}

// ════════════════════════════════════════════════
// УТИЛІТИ
// ════════════════════════════════════════════════
function showToast(msg, type='') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show ' + type;
  setTimeout(() => t.className = 'toast', 2800);
}
function setText(id, val) { const e=document.getElementById(id); if(e) e.textContent=val; }
function setDelta(id, text, type) {
  const e=document.getElementById(id); if(!e) return;
  e.textContent=text;
  e.className='kpi-delta '+({up:'delta-up',dn:'delta-dn',warn:'delta-warn'}[type]||'delta-warn');
}
function avg(arr) { return arr.length ? arr.reduce((s,v)=>s+(v||0),0)/arr.length : 0; }
function emptyRow(cols, msg) { return `<tr><td colspan="${cols}" style="text-align:center;color:var(--c-muted);padding:12px;font-size:12px">${msg}</td></tr>`; }
function showLoading(show) { document.getElementById('loadingOverlay').classList.toggle('hidden',!show); }
function showError(msg) {
  const b=document.getElementById('errorBanner'); b.style.display='flex';
  document.getElementById('errorText').textContent=msg;
}
function hideError() { document.getElementById('errorBanner').style.display='none'; }
function setUpdateTime(d) { setText('updateTime',`оновлено ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`); }
function setDotOk()    { document.getElementById('statusDot').className='update-dot'; }
function setDotError() { document.getElementById('statusDot').className='update-dot error'; }

// ════════════════════════════════════════════════
// QUICK ADD — додавання з блоків таблиць
// ════════════════════════════════════════════════
let currentQuickSection = null;

const QUICK_FORMS = {
  problem: {
    title: 'Додати проблему',
    section: 'problems',
    fields: () => `
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Дата</label>
          <input class="field-input" type="date" id="qa_date" value="${today()}"></div>
        <div class="form-field"><label class="field-label">Відповідальний</label>
          <select class="field-input" id="qa_resp"><option value="">-- виберіть --</option></select></div>
        <div class="form-field full"><label class="field-label">Опис проблеми</label>
          <textarea class="field-input" id="qa_desc" placeholder="Детальний опис..."></textarea></div>
        <div class="form-field full"><label class="field-label">Кроки вирішення</label>
          <textarea class="field-input" id="qa_steps" placeholder="Плановані дії..."></textarea></div>
        <div class="form-field"><label class="field-label">Статус</label>
          <select class="field-input" id="qa_status">
            <option value="wip">В роботі</option><option value="wait">Очікує</option>
            <option value="done">Вирішено</option><option value="over">Прострочено</option>
          </select></div>
      </div>`,
    collect: () => ({
      date: v('qa_date'), desc: v('qa_desc'), steps: v('qa_steps'),
      resp: getDropdownText('qa_resp'), status: v('qa_status'),
    }),
    validate: d => !d.desc ? 'Введіть опис проблеми' : null,
    afterRender: () => populateTeamMembersDropdown('qa_resp'),
  },
  escalation: {
    title: 'Додати ескалацію',
    section: 'escalations',
    fields: () => `
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Дата</label>
          <input class="field-input" type="date" id="qa_date" value="${today()}"></div>
        <div class="form-field"><label class="field-label">Статус</label>
          <select class="field-input" id="qa_status">
            <option value="wip">В роботі</option><option value="wait">Очікує</option>
            <option value="done">Вирішено</option><option value="over">Прострочено</option>
          </select></div>
        <div class="form-field full"><label class="field-label">Опис проблеми</label>
          <textarea class="field-input" id="qa_desc" placeholder="Що ескаловано..."></textarea></div>
        <div class="form-field full"><label class="field-label">Дії рівня 2</label>
          <textarea class="field-input" id="qa_action" placeholder="Які дії вжито..."></textarea></div>
      </div>`,
    collect: () => ({
      date: v('qa_date'), desc: v('qa_desc'),
      action: v('qa_action'), status: v('qa_status'),
    }),
    validate: d => !d.desc ? 'Введіть опис ескалації' : null,
  },
  comment: {
    title: 'Додати зауваження',
    section: 'comments',
    fields: () => `
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Дата</label>
          <input class="field-input" type="date" id="qa_date" value="${today()}"></div>
        <div class="form-field"><label class="field-label">Від кого (команда)</label>
          <select class="field-input" id="qa_source" onchange="populateLinkedMembersDropdown('qa_source','qa_author')">
            <option value="">-- виберіть команду --</option>
          </select></div>
        <div class="form-field"><label class="field-label">Автор (учасник)</label>
          <select class="field-input" id="qa_author">
            <option value="">-- спочатку оберіть команду --</option>
          </select></div>
        <div class="form-field"><label class="field-label">Статус</label>
          <select class="field-input" id="qa_status">
            <option value="wait">Очікує</option><option value="wip">В роботі</option>
            <option value="done">Вирішено</option><option value="over">Прострочено</option>
          </select></div>
        <div class="form-field full"><label class="field-label">Зміст зауваження</label>
          <textarea class="field-input" id="qa_text" style="min-height:80px" placeholder="Детальний опис..."></textarea></div>
      </div>`,
    collect: () => ({
      date: v('qa_date'), source: getDropdownText('qa_source'),
      author: getDropdownText('qa_author'), status: v('qa_status'), text: v('qa_text'),
    }),
    validate: d => !d.text ? 'Введіть текст зауваження' : null,
    afterRender: () => populateTeamsDropdown('qa_source'),
  },
  corrective: {
    title: 'Додати коригуючу дію',
    section: 'corrective',
    fields: () => `
      <div class="form-grid">
        <div class="form-field"><label class="field-label">Дата</label>
          <input class="field-input" type="date" id="qa_date" value="${today()}"></div>
        <div class="form-field"><label class="field-label">Відповідальний</label>
          <select class="field-input" id="qa_resp"><option value="">-- виберіть --</option></select></div>
        <div class="form-field full"><label class="field-label">Опис проблеми</label>
          <textarea class="field-input" id="qa_desc" placeholder="Опис..."></textarea></div>
        <div class="form-field full"><label class="field-label">Коригуюча дія</label>
          <textarea class="field-input" id="qa_action" placeholder="Що зробити..."></textarea></div>
        <div class="form-field"><label class="field-label">Статус</label>
          <select class="field-input" id="qa_status">
            <option value="wip">В роботі</option><option value="wait">Очікує</option>
            <option value="done">Вирішено</option><option value="over">Прострочено</option>
          </select></div>
      </div>`,
    collect: () => ({
      date: v('qa_date'), desc: v('qa_desc'),
      action: v('qa_action'), resp: getDropdownText('qa_resp'), status: v('qa_status'),
    }),
    validate: d => !d.desc ? 'Введіть опис' : null,
    afterRender: () => populateTeamMembersDropdown('qa_resp'),
  },
};

function v(id) {
  const el = document.getElementById(id);
  return el ? el.value.trim() : '';
}

// Отримати текст вибраної опції (ім'я, а не ID)
function getDropdownText(id) {
  const el = document.getElementById(id);
  if (!el || !el.value) return '';
  return el.options[el.selectedIndex]?.text || el.value;
}

// Заповнити дропдаун учасниками ПОТОЧНОЇ команди
async function populateTeamMembersDropdown(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  sel.innerHTML = '<option value="">-- завантаження --</option>';
  try {
    const team = getSelectedTeam();
    const rows = await supaGet('team_members', `team=eq.${encodeURIComponent(team)}&select=b24_id,name,position`);
    sel.innerHTML = '<option value="">-- виберіть --</option>';
    (rows || []).forEach(r => {
      const o = document.createElement('option');
      o.value = r.name;
      o.textContent = r.position ? `${r.name} — ${r.position}` : r.name;
      sel.appendChild(o);
    });
  } catch(e) {
    sel.innerHTML = `<option value="">помилка</option>`;
  }
}

// Заповнити дропдаун списком команд
function populateTeamsDropdown(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  sel.innerHTML = '<option value="">-- виберіть команду --</option>';
  TEAMS_LIST.forEach(t => {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    sel.appendChild(o);
  });
}

// При виборі команди — заповнити дропдаун учасників цієї команди
async function populateLinkedMembersDropdown(teamSelectId, memberSelectId) {
  const teamSel = document.getElementById(teamSelectId);
  const memberSel = document.getElementById(memberSelectId);
  if (!teamSel || !memberSel) return;
  const team = teamSel.value;
  if (!team) {
    memberSel.innerHTML = '<option value="">-- спочатку оберіть команду --</option>';
    return;
  }
  memberSel.innerHTML = '<option value="">-- завантаження --</option>';
  try {
    const rows = await supaGet('team_members', `team=eq.${encodeURIComponent(team)}&select=b24_id,name,position`);
    memberSel.innerHTML = '<option value="">-- виберіть --</option>';
    (rows || []).forEach(r => {
      const o = document.createElement('option');
      o.value = r.name;
      o.textContent = r.position ? `${r.name} — ${r.position}` : r.name;
      memberSel.appendChild(o);
    });
  } catch(e) {
    memberSel.innerHTML = `<option value="">помилка</option>`;
  }
}

// Для index.html — заповнити c_source + c_author при відкритті модалки
function populateAuthorDropdown(teamSelectId, memberSelectId) {
  populateLinkedMembersDropdown(teamSelectId, memberSelectId);
}
function today() {
  return new Date().toISOString().slice(0,10);
}

function openQuickAdd(type) {
  const cfg = QUICK_FORMS[type];
  if (!cfg) return;
  currentQuickSection = type;
  setText('quickAddTitle', cfg.title);
  document.getElementById('quickAddBody').innerHTML = `<div class="form-section">${cfg.fields()}</div>`;
  document.getElementById('quickAddMsg').textContent = '';
  document.getElementById('quickAddBackdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
  // Заповнюємо дропдауни (якщо є)
  if (cfg.afterRender) cfg.afterRender();
  // Фокус на перше текстове поле
  setTimeout(() => {
    const first = document.querySelector('#quickAddBody textarea, #quickAddBody input[type=text]');
    if (first) first.focus();
  }, 150);
}

function closeQuickAdd() {
  document.getElementById('quickAddBackdrop').classList.remove('open');
  document.body.style.overflow = '';
  currentQuickSection = null;
}

function closeQuickAddOutside(e) {
  if (e.target === document.getElementById('quickAddBackdrop')) closeQuickAdd();
}

async function submitQuickAdd() {
  const cfg = QUICK_FORMS[currentQuickSection];
  if (!cfg) return;

  const btn = document.getElementById('quickAddBtn');
  const msg = document.getElementById('quickAddMsg');
  const data = cfg.collect();
  const err  = cfg.validate(data);

  if (err) { msg.textContent = '✕ ' + err; msg.className = 'form-msg error'; return; }

  btn.disabled = true;
  msg.textContent = 'Збереження...';
  msg.className = 'form-msg';

  try {
    const team    = getSelectedTeam();
    const section = cfg.section;

    // Маппінг секцій на таблиці Supabase
    const tableMap = {
      problems:    { table: 'problems',    row: d => ({ team, date: d.date, description: d.desc, action: d.action, responsible: d.responsible, status: d.status || 'wip' }) },
      corrective:  { table: 'corrective',  row: d => ({ team, date: d.date, description: d.desc, responsible: d.responsible, deadline: d.deadline, status: d.status || 'wip' }) },
      escalations: { table: 'escalations', row: d => ({ team, date: d.date, description: d.desc, responsible: d.responsible, status: d.status || 'wip' }) },
      comments:    { table: 'comments',    row: d => ({ team, date: d.date, description: d.text || d.desc, author: [d.source, d.author].filter(Boolean).join(' — ') || null, from_team: d.source || null, status: d.status || 'open' }) },
    };

    const mapping = tableMap[section];
    if (!mapping) throw new Error('Невідома секція: ' + section);

    const insertedRows = await supaPost(mapping.table, mapping.row(data));
    const insertedRow = Array.isArray(insertedRows) ? insertedRows[0] : null;
    sessionStorage.removeItem('dash_' + team);

    // 🔔 Нове зауваження → команді, на чий дашборд його подали
    if (section === 'comments' && data.source && data.source !== team) {
      await createNotification(
        team,
        'comment',
        `Нове зауваження від ${data.source}`,
        `${data.author || ''}: ${(data.text || data.desc || '').slice(0, 200)}`,
        'comment',
        insertedRow?.id
      );
    }

    msg.textContent = '✓ Збережено!';
    msg.className = 'form-msg success';
    showToast('Запис додано', 'success');
    setTimeout(() => { closeQuickAdd(); loadData(true); }, 900);
  } catch(e) {
    msg.textContent = '✕ ' + e.message;
    msg.className = 'form-msg error';
  } finally {
    btn.disabled = false;
  }
}


// ── РЕДАГУВАННЯ МІСІЇ ─────────────────────────
let currentMissionType = 'company';

function openMissionEdit(type) {
  currentMissionType = type;
  const isCompany = type === 'company';
  setText('missionEditTitle', isCompany ? 'Редагувати місію компанії' : 'Редагувати місію команди');

  const meta = fullData?.meta || {};
  document.getElementById('missionEditBody').innerHTML = isCompany ? `
    <div class="form-section">
      <div class="form-grid">
        <div class="form-field full"><label class="field-label">Місія компанії</label>
          <textarea class="field-input" id="me_mission" style="min-height:70px">${meta.companyMission||''}</textarea></div>
        <div class="form-field full"><label class="field-label">Цінності (через кому)</label>
          <input class="field-input" id="me_values" value="${meta.companyValues||''}"></div>
      </div>
    </div>` : `
    <div class="form-section">
      <div class="form-grid">
        <div class="form-field full"><label class="field-label">Місія команди</label>
          <textarea class="field-input" id="me_mission" style="min-height:60px">${meta.teamMission||''}</textarea></div>
        <div class="form-field full"><label class="field-label">Наша мета</label>
          <textarea class="field-input" id="me_goal" style="min-height:60px">${meta.teamGoal||''}</textarea></div>
        <div class="form-field full"><label class="field-label">Цінності команди (через кому)</label>
          <input class="field-input" id="me_values" value="${meta.teamValues||''}"></div>
      </div>
    </div>`;

  document.getElementById('missionEditMsg').textContent = '';
  document.getElementById('missionEditBackdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeMissionEdit() {
  document.getElementById('missionEditBackdrop').classList.remove('open');
  document.body.style.overflow = '';
}

function closeMissionEditOutside(e) {
  if (e.target === document.getElementById('missionEditBackdrop')) closeMissionEdit();
}

async function saveMissionEdit() {
  const msg = document.getElementById('missionEditMsg');
  msg.textContent = 'Збереження...'; msg.className = 'form-msg';

  const isCompany = currentMissionType === 'company';
  const data = isCompany ? {
    companyMission: document.getElementById('me_mission')?.value.trim(),
    companyValues:  document.getElementById('me_values')?.value.trim(),
  } : {
    teamMission: document.getElementById('me_mission')?.value.trim(),
    teamGoal:    document.getElementById('me_goal')?.value.trim(),
    teamValues:  document.getElementById('me_values')?.value.trim(),
  };

  try {
    const team = getSelectedTeam();
    // Зберігаємо кожне поле в team_config
    const rows = Object.entries(data).map(([key, value]) => ({ team, key, value, updated_at: new Date().toISOString() }));
    await supaUpsert('team_config', rows, 'team,key');
    sessionStorage.removeItem('dash_' + team);

    if (fullData?.meta) Object.assign(fullData.meta, data);
    renderMeta(fullData?.meta || {});

    msg.textContent = '✓ Збережено!'; msg.className = 'form-msg success';
    showToast('Місію збережено', 'success');
    // Перезавантажуємо дані з сервера, щоб переконатись що збереглось
    setTimeout(() => { closeMissionEdit(); loadData(true); }, 1200);
  } catch(e) {
    msg.textContent = '✕ ' + e.message; msg.className = 'form-msg error';
    console.error('saveMissionEdit error:', e);
  }
}

document.addEventListener('keydown', e => {
  if(e.key==='Escape') { closeModal(); closeChartSettings(); closeQuickAdd(); closeMissionEdit(); closeRules(); closeCalc(); closeAlgorithm(); closeChartEdit(); closeProposalsModal(); closeProposalDetail(); closeWalletModal(); closeSearchModal(); closeAdminComments(); }
});

// БАГ 7: красиві спливаючі підказки (заміна нативного title)
(function initNiceTooltips(){
  let tipEl = null;
  let currentTarget = null;
  document.addEventListener('mouseenter', e => {
    if (!e.target || !e.target.matches) return;
    const el = e.target.closest('[title]');
    if (!el || el === currentTarget) return;
    const text = el.getAttribute('title');
    if (!text) return;
    // Зберігаємо оригінальний title та прибираємо його, щоб не з'явилась нативна підказка
    el.setAttribute('data-tip', text);
    el.removeAttribute('title');
    currentTarget = el;
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.className = 'tip-hint';
      document.body.appendChild(tipEl);
    }
    tipEl.textContent = text;
    const r = el.getBoundingClientRect();
    tipEl.style.left = (r.left + window.scrollX) + 'px';
    tipEl.style.top  = (r.top + window.scrollY - tipEl.offsetHeight - 10) + 'px';
    requestAnimationFrame(()=>{
      tipEl.style.top = (r.top + window.scrollY - tipEl.offsetHeight - 10) + 'px';
      tipEl.classList.add('show');
    });
  }, true);
  document.addEventListener('mouseleave', e => {
    if (!e.target || !e.target.matches) return;
    const el = e.target.closest('[data-tip]');
    if (!el) return;
    // Повертаємо title
    const text = el.getAttribute('data-tip');
    if (text) { el.setAttribute('title', text); el.removeAttribute('data-tip'); }
    if (tipEl) tipEl.classList.remove('show');
    currentTarget = null;
  }, true);
})();

// ════════════════════════════════════════════════════════════
// 💡 ПРОПОЗИЦІЇ
// ════════════════════════════════════════════════════════════
let allProposals = [];   // Кеш усіх пропозицій
let currentPropId = null; // ID пропозиції відкритої в міні-модалці

const PROP_STATUS_LABEL = {
  submitted:   'Подана',
  in_review:   'На розгляді',
  in_progress: 'В роботі',
  implemented: 'Впроваджена',
  rejected:    'Відхилена',
};

function propBadge(status) {
  const label = PROP_STATUS_LABEL[status] || status;
  return `<span class="prop-badge ${status}">${label}</span>`;
}

async function openProposalsModal() {
  // Наповнюємо дропдаун команд
  const teamSel = document.getElementById('propFormTeam');
  const filterTeamSel = document.getElementById('propFilterTeam');
  if (teamSel && !teamSel.options.length) {
    TEAMS_LIST.forEach(t => {
      const o = document.createElement('option');
      o.value = t; o.textContent = t;
      teamSel.appendChild(o);
      const o2 = document.createElement('option');
      o2.value = t; o2.textContent = t;
      filterTeamSel.appendChild(o2);
    });
  }
  // За замовчуванням — поточна команда
  teamSel.value = getSelectedTeam();
  await populatePropFormAuthors(teamSel.value);

  // Відкриваємо модалку
  const pm = document.getElementById('proposalsModal'); if (pm) pm.classList.add('open'); else location.href='proposals.html';
  document.body.style.overflow = 'hidden';

  // Завантажуємо пропозиції
  await loadProposals();
}

function closeProposalsModal() {
  const pm2 = document.getElementById('proposalsModal'); if (pm2) pm2.classList.remove('open');
  document.body.style.overflow = '';
}

async function onPropFormTeamChange() {
  const team = document.getElementById('propFormTeam').value;
  await populatePropFormAuthors(team);
}

// Підтягуємо учасників обраної команди в дропдаун автора
async function populatePropFormAuthors(team) {
  const sel = document.getElementById('propFormAuthor');
  sel.innerHTML = '<option value="">-- завантаження --</option>';
  try {
    const rows = await supaGet('team_members', `team=eq.${encodeURIComponent(team)}&select=b24_id,name,position`);
    sel.innerHTML = '';
    if (!rows || !rows.length) {
      const o = document.createElement('option');
      o.value = ''; o.textContent = '(немає учасників — спочатку додайте)';
      sel.appendChild(o);
      return;
    }
    const oEmpty = document.createElement('option');
    oEmpty.value = ''; oEmpty.textContent = '-- виберіть --';
    sel.appendChild(oEmpty);
    rows.forEach(r => {
      const o = document.createElement('option');
      o.value = r.b24_id;
      o.dataset.name = r.name;
      o.textContent = r.position ? `${r.name} — ${r.position}` : r.name;
      sel.appendChild(o);
    });
  } catch(e) {
    sel.innerHTML = `<option value="">помилка: ${e.message}</option>`;
  }
}

async function submitProposal() {
  const msg = document.getElementById('propFormMsg');
  const btn = document.getElementById('propSubmitBtn');
  const team = document.getElementById('propFormTeam').value;
  const authorSel = document.getElementById('propFormAuthor');
  const authorId = authorSel.value;
  const authorName = authorId ? (authorSel.options[authorSel.selectedIndex].dataset.name || '') : '';
  const text = document.getElementById('propFormText').value.trim();

  if (!team)  { msg.textContent='✕ Виберіть команду'; msg.style.color='var(--c-red)'; return; }
  if (!text)  { msg.textContent='✕ Введіть текст пропозиції'; msg.style.color='var(--c-red)'; return; }
  if (text.length < 5) { msg.textContent='✕ Текст занадто короткий'; msg.style.color='var(--c-red)'; return; }

  btn.disabled = true; btn.textContent = 'Збереження...';
  msg.textContent = ''; msg.style.color = '';
  try {
    const insertedProposalRows = await supaPost('proposals', {
      from_team: team,
      author_id: authorId || null,
      author_name: authorName || null,
      text: text,
      status: 'submitted'
    });
    const insertedProposal = Array.isArray(insertedProposalRows)
      ? insertedProposalRows[0]
      : null;
    msg.textContent = '✓ Пропозицію подано'; msg.style.color = 'var(--c-green)';
    document.getElementById('propFormText').value = '';

    // 🔔 Сповіщення: нова пропозиція → всі команди (крім своєї)
    const otherTeams = TEAMS_LIST.filter(t => t !== team);
    await createNotificationBulk(
      otherTeams,
      'proposal',
      `Нова пропозиція від ${team}`,
      `${authorName || 'Учасник'}: ${text.slice(0, 200)}`,
      'proposal',
      insertedProposal?.id
    );

    await loadProposals();
    setTimeout(()=>{ msg.textContent=''; }, 2500);
  } catch(e) {
    msg.textContent = '✕ ' + e.message; msg.style.color = 'var(--c-red)';
  } finally {
    btn.disabled = false; btn.textContent = 'Подати';
  }
}

async function loadProposals() {
  try {
    const rows = await supaGet('proposals', 'select=*&order=created_at.desc&limit=500');
    allProposals = rows || [];
    renderProposalsTable();
    renderTeamProposals();
  } catch(e) {
    const el = document.getElementById('proposalsTableBody');
    if (el) el.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--c-red);padding:14px">Помилка: ${e.message}</td></tr>`;
  }
}

function renderProposalsTable() {
  const body = document.getElementById('proposalsTableBody');
  if (!body) return; // елемент є тільки на proposals.html
  const filterStatusEl = document.getElementById('propFilterStatus');
  const filterTeamEl = document.getElementById('propFilterTeam');
  const filterStatus = filterStatusEl ? filterStatusEl.value : '';
  const filterTeam = filterTeamEl ? filterTeamEl.value : '';

  let rows = allProposals;
  if (filterStatus) rows = rows.filter(r => r.status === filterStatus);
  if (filterTeam)   rows = rows.filter(r => r.from_team === filterTeam);

  const propCntEl = document.getElementById('propTotalCnt'); if (propCntEl) propCntEl.textContent = `(${rows.length})`;

  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--c-muted);padding:20px">Немає записів</td></tr>';
    return;
  }

  body.innerHTML = rows.map(r => {
    const d = new Date(r.created_at);
    const dStr = isNaN(d) ? '' : `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}`;
    const extra = [];
    if (r.assignee_name) extra.push(`👤 ${escHtml(r.assignee_name)}`);
    if (r.deadline)      extra.push(`⏰ ${escHtml(fmtDDMM(r.deadline))}`);
    const extraLine = extra.length ? `<div style="font-size:10px;color:var(--c-muted);font-family:var(--mono);margin-top:2px">${extra.join(' · ')}</div>` : '';
    const commentLine = r.admin_comment ? `<div style="font-size:11px;color:var(--c-text);background:#fff4c2;padding:4px 8px;border-radius:4px;margin-top:4px;border-left:3px solid #d4a017;white-space:pre-wrap"><b>💬</b> ${escHtml(r.admin_comment)}</div>` : '';
    return `<tr class="prop-row" onclick="openProposalDetail(${r.id})">
      <td style="font-family:var(--mono);font-size:11px">${dStr}</td>
      <td>${escHtml(r.from_team)}</td>
      <td>${escHtml(r.author_name||'—')}</td>
      <td class="prop-text-cell" title="${escHtmlAttr(r.text)}">${escHtml(r.text)}${extraLine}${commentLine}</td>
      <td>${propBadge(r.status)}</td>
    </tr>`;
  }).join('');
}

// Дата у форматі dd.mm.yyyy з YYYY-MM-DD
function fmtDDMM(d) {
  if (!d) return '';
  const s = String(d);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  return s;
}

// Рендер секції на дашборді (пропозиції поточної команди)
function renderTeamProposals() {
  const tbody = document.getElementById('teamProposalsBody');
  if (!tbody) return;
  const team = getSelectedTeam();
  const rows = allProposals.filter(r => r.from_team === team);
  document.getElementById('teamPropCount').textContent = rows.length ? `${rows.length} ${rows.length===1?'пропозиція':rows.length<5?'пропозиції':'пропозицій'}` : '';

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--c-muted);padding:14px">Немає записів</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(r => {
    const d = new Date(r.created_at);
    const dStr = isNaN(d) ? '' : `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}`;
    const extra = [];
    if (r.assignee_name) extra.push(`👤 ${escHtml(r.assignee_name)}`);
    if (r.deadline)      extra.push(`⏰ ${escHtml(fmtDDMM(r.deadline))}`);
    const extraLine = extra.length ? `<div style="font-size:10px;color:var(--c-muted);font-family:var(--mono);margin-top:2px">${extra.join(' · ')}</div>` : '';
    const commentLine = r.admin_comment ? `<div style="font-size:11px;color:var(--c-text);background:#fff4c2;padding:4px 8px;border-radius:4px;margin-top:4px;border-left:3px solid #d4a017;white-space:pre-wrap"><b>💬</b> ${escHtml(r.admin_comment)}</div>` : '';
    return `<tr>
      <td style="font-family:var(--mono);font-size:11px">${dStr}</td>
      <td>${escHtml(r.author_name||'—')}</td>
      <td>${escHtml(r.text)}${extraLine}${commentLine}</td>
      <td>${propBadge(r.status)}</td>
    </tr>`;
  }).join('');
}

function openProposalDetail(id) {
  const p = allProposals.find(r => r.id === id);
  if (!p) return;
  currentPropId = id;
  const d = new Date(p.created_at);
  const dStr = isNaN(d) ? '—' : `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  document.getElementById('pdDate').textContent   = dStr;
  document.getElementById('pdTeam').textContent   = p.from_team;
  document.getElementById('pdAuthor').textContent = p.author_name || '—';
  document.getElementById('pdText').textContent   = p.text;
  document.getElementById('pdStatus').value       = p.status || 'submitted';
  document.getElementById('pdAssignee').value     = p.assignee_name || '';
  document.getElementById('pdDeadline').value     = p.deadline || '';
  document.getElementById('pdComment').value      = p.admin_comment || '';
  document.getElementById('pdMsg').textContent    = '';
  document.getElementById('proposalDetailModal').classList.add('open');
}

function closeProposalDetail() {
  document.getElementById('proposalDetailModal').classList.remove('open');
  currentPropId = null;
}

async function saveProposalStatus() {
  if (!currentPropId) return;
  const newStatus   = document.getElementById('pdStatus').value;
  const assignee    = document.getElementById('pdAssignee').value.trim() || null;
  const deadline    = document.getElementById('pdDeadline').value || null;
  const adminComment = document.getElementById('pdComment').value.trim() || null;
  const msg = document.getElementById('pdMsg');
  const btn = document.getElementById('pdSaveBtn');
  btn.disabled = true; btn.textContent = 'Збереження...';
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/proposals?id=eq.${currentPropId}`, {
      method: 'PATCH',
      headers: {
        'apikey': SUPA_KEY,
        'Authorization': 'Bearer ' + SUPA_KEY,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify({
        status: newStatus,
        assignee_name: assignee,
        deadline: deadline,
        admin_comment: adminComment,
        updated_at: new Date().toISOString(),
      }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + await res.text());
    msg.textContent = '✓ Збережено'; msg.style.color = 'var(--c-green)';

    // 🔔 Сповіщення: зміна статусу або коментар → команді що подала
    const prop = allProposals.find(r => r.id === currentPropId);
    if (prop && prop.from_team) {
      const statusLabel = PROP_STATUS_LABEL[newStatus] || newStatus;
      if (newStatus !== prop.status) {
        await createNotification(prop.from_team, 'proposal_status',
          `Статус пропозиції змінено: ${statusLabel}`,
          `"${(prop.text||'').slice(0, 150)}"`,
          'proposal', currentPropId
        );
      }
      if (adminComment && adminComment !== prop.admin_comment) {
        await createNotification(prop.from_team, 'proposal_comment',
          `Коментар керівництва до вашої пропозиції`,
          adminComment.slice(0, 200),
          'proposal', currentPropId
        );
      }
    }

    await loadProposals();
    setTimeout(()=>closeProposalDetail(), 900);
  } catch(e) {
    msg.textContent = '✕ ' + e.message; msg.style.color = 'var(--c-red)';
  } finally {
    btn.disabled = false; btn.textContent = 'Зберегти';
  }
}

async function deleteProposal() {
  if (!currentPropId) return;
  if (!confirm('Видалити цю пропозицію? Дію не можна скасувати.')) return;
  const msg = document.getElementById('pdMsg');
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/proposals?id=eq.${currentPropId}`, {
      method: 'DELETE',
      headers: {
        'apikey': SUPA_KEY,
        'Authorization': 'Bearer ' + SUPA_KEY,
        'Prefer': 'return=minimal',
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    msg.textContent = '✓ Видалено'; msg.style.color = 'var(--c-green)';
    await loadProposals();
    setTimeout(()=>closeProposalDetail(), 700);
  } catch(e) {
    msg.textContent = '✕ ' + e.message; msg.style.color = 'var(--c-red)';
  }
}

// ════════════════════════════════════════════════════════════
// 💰 ГАМАНЕЦЬ
// ════════════════════════════════════════════════════════════
const WALLET_PASSWORD = 'dlight2026'; // Пароль для списань
let walletUnlocked = false; // Чи введений пароль у цій сесії
let walletSelectedTeam = null;
let walletMembersCache = {}; // team -> [members]
let walletDeductionsCache = {}; // team -> [{id, member_name, amount, reason, date}]

// Завантажити списання для команди
async function loadDeductions(team) {
  if (walletDeductionsCache[team]) return walletDeductionsCache[team];
  try {
    const rows = await supaGet('wallet_deductions', `team=eq.${encodeURIComponent(team)}&select=id,member_name,amount,reason,date&order=date.desc`);
    walletDeductionsCache[team] = rows || [];
  } catch(e) {
    walletDeductionsCache[team] = [];
  }
  return walletDeductionsCache[team];
}

// Загальна сума списань для конкретного учасника
function getMemberDeductions(team, memberName) {
  const deductions = walletDeductionsCache[team] || [];
  return deductions.filter(d => d.member_name === memberName);
}

function getMemberTotalDeducted(team, memberName) {
  return getMemberDeductions(team, memberName).reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);
}

// Модалка введення пароля
function walletPromptPassword() {
  return new Promise((resolve) => {
    // Якщо вже розблоковано — пропустити
    if (walletUnlocked) { resolve(true); return; }

    let overlay = document.getElementById('pwdModalOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'pwdModalOverlay';
      overlay.className = 'pwd-modal-overlay';
      overlay.innerHTML = `
        <div class="pwd-modal">
          <div style="font-size:24px;margin-bottom:8px">🔒</div>
          <div style="font-weight:600;font-size:14px">Введіть пароль</div>
          <input type="password" id="pwdInput" placeholder="Пароль..." autocomplete="off">
          <div class="pm-err" id="pwdErr"></div>
          <div class="pm-actions">
            <button class="dm-cancel" id="pwdCancel">Скасувати</button>
            <button class="dm-save" id="pwdOk">Підтвердити</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
    }

    overlay.classList.add('open');
    const inp = document.getElementById('pwdInput');
    const err = document.getElementById('pwdErr');
    inp.value = '';
    err.textContent = '';
    setTimeout(() => inp.focus(), 100);

    function cleanup() {
      overlay.classList.remove('open');
      document.getElementById('pwdOk').onclick = null;
      document.getElementById('pwdCancel').onclick = null;
      inp.onkeydown = null;
    }

    function attempt() {
      if (inp.value === WALLET_PASSWORD) {
        walletUnlocked = true;
        cleanup();
        resolve(true);
      } else {
        err.textContent = 'Невірний пароль';
        inp.value = '';
        inp.focus();
      }
    }

    document.getElementById('pwdOk').onclick = attempt;
    document.getElementById('pwdCancel').onclick = () => { cleanup(); resolve(false); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') attempt(); if (e.key === 'Escape') { cleanup(); resolve(false); } };
  });
}

// Модалка створення запису (списання або додавання)
// mode: 'deduct' | 'add'
let walletModalMode = 'deduct';

// editData: {id, amount, reason, date} — якщо передано, це режим редагування
let walletEditId = null; // id запису, що редагується (null = новий)

function openDeductionModal(team, memberName, mode, editData) {
  walletModalMode = mode || 'deduct';
  walletEditId = editData ? editData.id : null;
  const isAdd = walletModalMode === 'add';
  const isEdit = !!editData;

  let overlay = document.getElementById('deductModalOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'deductModalOverlay';
    overlay.className = 'deduct-modal-overlay';
    overlay.innerHTML = `
      <div class="deduct-modal">
        <h4 id="deductTitle"></h4>
        <label>Сума (₴)</label>
        <input type="number" id="deductAmount" min="1" placeholder="500">
        <label>Причина</label>
        <textarea id="deductReason" placeholder=""></textarea>
        <label>Дата</label>
        <input type="date" id="deductDate">
        <div class="dm-actions">
          <button class="dm-cancel" onclick="closeDeductionModal()">Скасувати</button>
          <button id="deductSaveBtn"></button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
  }

  const titleEl = document.getElementById('deductTitle');
  const saveBtn = document.getElementById('deductSaveBtn');
  const reasonEl = document.getElementById('deductReason');

  if (isEdit) {
    titleEl.textContent = `✏️ Редагування — ${memberName}`;
    saveBtn.textContent = 'Зберегти';
    saveBtn.className = 'dm-save';
    saveBtn.style.background = '#3b82f6';
    reasonEl.placeholder = 'Причина';
    // Заповнюємо поля з існуючими даними
    document.getElementById('deductAmount').value = Math.abs(editData.amount);
    reasonEl.value = editData.reason || '';
    document.getElementById('deductDate').value = editData.date || new Date().toISOString().slice(0,10);
  } else if (isAdd) {
    titleEl.textContent = `➕ Додати кошти — ${memberName}`;
    saveBtn.textContent = 'Додати';
    saveBtn.className = 'dm-save';
    saveBtn.style.background = '#27ae60';
    reasonEl.placeholder = 'Наприклад: ручне коригування, бонус...';
    document.getElementById('deductAmount').value = '';
    reasonEl.value = '';
    document.getElementById('deductDate').value = new Date().toISOString().slice(0,10);
  } else {
    titleEl.textContent = `💳 Списання — ${memberName}`;
    saveBtn.textContent = 'Списати';
    saveBtn.className = 'dm-save';
    saveBtn.style.background = '';
    reasonEl.placeholder = 'Наприклад: преміювання, подарунок...';
    document.getElementById('deductAmount').value = '';
    reasonEl.value = '';
    document.getElementById('deductDate').value = new Date().toISOString().slice(0,10);
  }

  saveBtn.onclick = () => saveDeduction(team, memberName);
  overlay.classList.add('open');
  setTimeout(() => document.getElementById('deductAmount').focus(), 100);
}

function closeDeductionModal() {
  const o = document.getElementById('deductModalOverlay');
  if (o) o.classList.remove('open');
}

async function saveDeduction(team, memberName) {
  const rawAmount = parseFloat(document.getElementById('deductAmount').value);
  const reason = document.getElementById('deductReason').value.trim();
  const date = document.getElementById('deductDate').value;

  if (!rawAmount || rawAmount <= 0) { alert('Введіть суму'); return; }
  if (!date) { alert('Оберіть дату'); return; }

  // Додавання зберігаємо як від'ємне значення в таблиці
  const amount = walletModalMode === 'add' ? -rawAmount : rawAmount;

  try {
    if (walletEditId) {
      // Режим редагування — PATCH існуючого запису
      await supaPatch('wallet_deductions', `id=eq.${walletEditId}`, {
        amount, reason: reason || null, date, member_name: memberName
      });
      showToast('Запис оновлено', 'success');
    } else {
      // Новий запис — POST
      await supa('wallet_deductions', '', 'POST', {
        team, member_name: memberName, amount, reason: reason || null, date
      });
      showToast(walletModalMode === 'add' ? 'Кошти додано' : 'Списання збережено', 'success');
    }
    walletEditId = null;
    delete walletDeductionsCache[team];
    closeDeductionModal();
    renderWalletDetails(team);
  } catch(e) {
    alert('Помилка збереження: ' + e.message);
  }
}

async function deleteDeduction(id, team) {
  if (!confirm('Видалити цей запис?')) return;
  try {
    await supa('wallet_deductions', `id=eq.${id}`, 'DELETE');
    delete walletDeductionsCache[team];
    renderWalletDetails(team);
  } catch(e) {
    alert('Помилка: ' + e.message);
  }
}

// Кнопка списання (з перевіркою пароля)
async function onDeductClick(team, memberName) {
  team = decodeURIComponent(team);
  memberName = decodeURIComponent(memberName);
  const ok = await walletPromptPassword();
  if (!ok) return;
  openDeductionModal(team, memberName, 'deduct');
}

// Кнопка додавання (з перевіркою пароля)
async function onAddClick(team, memberName) {
  team = decodeURIComponent(team);
  memberName = decodeURIComponent(memberName);
  const ok = await walletPromptPassword();
  if (!ok) return;
  openDeductionModal(team, memberName, 'add');
}

// Видалення запису (з перевіркою пароля)
async function onDeleteDeductClick(id, team) {
  team = decodeURIComponent(team);
  const ok = await walletPromptPassword();
  if (!ok) return;
  await deleteDeduction(id, team);
}

// Редагування запису (з перевіркою пароля)
async function onEditDeductClick(id, team, memberName, amount, reason, date) {
  team = decodeURIComponent(team);
  memberName = decodeURIComponent(memberName);
  reason = decodeURIComponent(reason);
  const ok = await walletPromptPassword();
  if (!ok) return;
  const amt = parseFloat(amount);
  const mode = amt < 0 ? 'add' : 'deduct';
  openDeductionModal(team, memberName, mode, { id, amount: amt, reason, date });
}

async function openWalletModal() {
  document.getElementById('walletModal').classList.add('open');
  document.body.style.overflow = 'hidden';

  // Фікс прокрутки: .modal=flex-column, grid всередині потребує обмеження висоти
  const walletPanel = document.getElementById('walletDetails').parentElement;
  const walletGrid = walletPanel ? walletPanel.parentElement : null;
  if (walletGrid) {
    // Grid-контейнер: зробити flex-child з обмеженою висотою
    walletGrid.style.flex = '1';
    walletGrid.style.minHeight = '0';
    walletGrid.style.overflow = 'hidden';
    walletGrid.style.gridTemplateRows = '1fr';
    // Кожна панель: дозволити стиснення і прокрутку
    Array.from(walletGrid.children).forEach(c => {
      c.style.minHeight = '0';
      c.style.overflowY = 'auto';
    });
  }

  // Переконаємось що дані лідерборду завантажені
  if (!lbRawData) {
    document.getElementById('walletDetails').innerHTML =
      '<div style="text-align:center;color:var(--c-muted);padding:60px 20px">Завантаження даних плюшки...</div>';
    try { await loadLeaderboard(); } catch(e) {}
  }

  // Для першого відкриття — обираємо поточну команду
  walletSelectedTeam = walletSelectedTeam || getSelectedTeam();
  renderWalletTeamList();
  renderWalletDetails(walletSelectedTeam);
}

function closeWalletModal() {
  document.getElementById('walletModal').classList.remove('open');
  document.body.style.overflow = '';
}

// Розраховує накопичувальні бали для команди на основі місць
// Повертає: {totalPoints, totalLikes, totalMoneyPerPerson, wins, history}
function calcTeamWallet(teamName) {
  const raw = lbRawData || [];
  if (!raw.length) return { totalPoints: 0, totalLikes: 0, totalMoneyPerPerson: 0, wins: [], history: [], members: 0 };

  // Групуємо по місяцях
  const byMonth = new Map();
  raw.forEach(r => {
    if (!r.month) return;
    if (!byMonth.has(r.month)) byMonth.set(r.month, []);
    byMonth.get(r.month).push(r);
  });

  let totalPoints = 0;
  let members = 0;
  const history = [];

  // Для кожного місяця — сортуємо, знаходимо місце команди, нараховуємо
  for (const [month, teams] of byMonth) {
    const sorted = [...teams].sort((a, b) => b.totalScore - a.totalScore);
    const idx = sorted.findIndex(t => t.name === teamName);
    if (idx === -1) continue;

    const row = sorted[idx];
    if (row.members > members) members = row.members;

    let percent = 0;
    if (idx === 0) percent = 100;
    else if (idx === 1) percent = 50;

    const earnedPoints = Math.round(row.totalScore * percent / 100 * 10) / 10;
    const earnedLikes  = Math.round(earnedPoints / 10 * 10) / 10;
    // Гроші = бали × 20 (бо 10 балів = 1 лайт = 200 грн ⇒ 1 бал = 20 грн)
    // Нараховується КОЖНОМУ учаснику однаково, не ділиться
    const earnedMoneyPerPerson = Math.round(earnedLikes * 200);

    if (percent > 0) totalPoints += earnedPoints;

    history.push({
      month,
      place: idx + 1,
      teamScore: row.totalScore,
      percent,
      earnedPoints,
      earnedLikes,
      earnedMoneyPerPerson,
      members: row.members,
    });
  }

  const totalLikes = Math.round(totalPoints / 10 * 10) / 10;
  // Гроші на особу = лайти × 200 (кожному однаково, не ділиться)
  const totalMoneyPerPerson = Math.round(totalLikes * 200);
  const wins = history.filter(h => h.percent > 0).length;

  return { totalPoints, totalLikes, totalMoneyPerPerson, wins, history, members };
}

function renderWalletTeamList() {
  const container = document.getElementById('walletTeamList');
  container.innerHTML = TEAMS_LIST.map(team => {
    const w = calcTeamWallet(team);
    const isActive = team === walletSelectedTeam;
    const isZero = w.totalMoneyPerPerson === 0;
    return `<div class="wallet-team-item ${isActive ? 'active' : ''} ${isZero ? 'zero' : ''}" onclick="selectWalletTeam('${escJsStr(team)}')">
      <span>${escHtml(team)}</span>
      <span class="wt-cash">${w.totalMoneyPerPerson > 0 ? '₴'+Math.round(w.totalMoneyPerPerson) : '—'}</span>
    </div>`;
  }).join('');
}

function selectWalletTeam(team) {
  team = decodeURIComponent(team);
  walletSelectedTeam = team;
  renderWalletTeamList();
  renderWalletDetails(team);
}

async function renderWalletDetails(team) {
  const box = document.getElementById('walletDetails');
  box.innerHTML = '<div style="text-align:center;color:var(--c-muted);padding:40px 20px">Завантаження...</div>';

  const w = calcTeamWallet(team);

  // Завантажимо учасників (з кешу або з Supabase)
  let members = walletMembersCache[team];
  if (!members) {
    try {
      const rows = await supaGet('team_members', `team=eq.${encodeURIComponent(team)}&select=b24_id,name,position,photo,wallet_offset`);
      members = rows || [];
      walletMembersCache[team] = members;
    } catch(e) {
      members = [];
    }
  }

  // Підсумкові картки
  const summary = `
    <h3 style="margin:0 0 16px;font-size:16px;color:var(--c-text)">${escHtml(team)}</h3>
    <div class="wallet-summary">
      <div class="wallet-sum-card">
        <div class="val">${w.totalPoints}</div>
        <div class="lbl">Бали (накоп.)</div>
      </div>
      <div class="wallet-sum-card">
        <div class="val">${w.totalLikes}</div>
        <div class="lbl">Лайти</div>
      </div>
      <div class="wallet-sum-card">
        <div class="val">₴${Math.round(w.totalMoneyPerPerson)}</div>
        <div class="lbl">₴ на особу</div>
      </div>
      <div class="wallet-sum-card">
        <div class="val">${w.wins}</div>
        <div class="lbl">Перемог місяців</div>
      </div>
    </div>
  `;

  // Завантажимо списання
  const deductions = await loadDeductions(team);

  // Учасники
  const perPerson = w.totalMoneyPerPerson;
  const pointsPerPerson = w.totalPoints;
  const likesPerPerson  = w.totalLikes;

  let membersHtml;
  if (!members.length) {
    membersHtml = '<div style="color:var(--c-muted);font-size:12px;padding:12px;text-align:center">Немає учасників у цій команді. Додайте їх у розділі «Учасники команди» на дашборді.</div>';
  } else {
    membersHtml = `<div class="wallet-member-list">
      ${members.map(m => {
        const mName = m.name || '—';
        const initials = mName.split(' ').map(w=>w[0]||'').join('').slice(0,2).toUpperCase();
        const photo = m.photo ? `<img src="${API_URL}?action=photo&url=${encodeURIComponent(m.photo)}" alt="" onerror="this.style.display='none';this.parentNode.textContent='${initials}'">` : initials;
        const memberDeductions = getMemberDeductions(team, mName);
        // Від'ємні amount = додавання, додатні = списання
        const totalAdded = Math.round(memberDeductions.filter(d => d.amount < 0).reduce((s,d) => s + Math.abs(d.amount), 0));
        const totalDeducted = Math.round(memberDeductions.filter(d => d.amount > 0).reduce((s,d) => s + d.amount, 0));
        const balance = Math.round(perPerson) + totalAdded - totalDeducted;
        return `<div class="wallet-member">
          <div class="wallet-avatar">${photo}</div>
          <div class="m-name">${escHtml(mName)}</div>
          <div class="m-pos">${escHtml(m.position||'')}</div>
          <div class="m-row"><span>Бали:</span><span>${pointsPerPerson}</span></div>
          <div class="m-row"><span>Лайти:</span><span>${likesPerPerson}</span></div>
          <div class="m-row"><span>Нараховано:</span><span class="m-cash">₴${Math.round(perPerson)}</span></div>
          ${totalAdded > 0 ? `<div class="m-row"><span>Додано:</span><span style="color:#27ae60;font-weight:600">+₴${totalAdded}</span></div>` : ''}
          ${totalDeducted > 0 ? `<div class="m-row"><span>Списано:</span><span style="color:#e74c3c;font-weight:600">-₴${totalDeducted}</span></div>` : ''}
          <div class="m-balance"><span>Залишок:</span><span class="bal-val">₴${balance}</span></div>
          <div style="display:flex;gap:6px">
            <button class="deduct-btn" onclick="onDeductClick('${escJsStr(team)}','${escJsStr(mName)}')">💳 Списати</button>
            <button class="deduct-btn" style="background:#e8f5e9;color:#27ae60;border-color:#a5d6a7" onclick="onAddClick('${escJsStr(team)}','${escJsStr(mName)}')">➕ Додати</button>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  // Історія по місяцях
  let historyHtml = '';
  if (w.history.length) {
    historyHtml = `
      <div class="wallet-history-block">
        <div class="wh-title">📅 Історія нарахувань по місяцях</div>
        ${w.history.map(h => {
          const placeText = h.place === 1 ? '🥇 1 місце (100%)' :
                            h.place === 2 ? '🥈 2 місце (50%)' :
                            `${h.place} місце (0%)`;
          const cls = h.percent > 0 ? `place-${h.place}` : 'zero';
          return `<div class="wallet-history-row ${cls}">
            <span class="wh-month">${escHtml(h.month)}</span>
            <span class="wh-place">${placeText}</span>
            <span style="font-family:var(--mono);font-size:11px">${h.teamScore} балів → ${h.earnedPoints}</span>
            <span class="wh-cash">${h.earnedMoneyPerPerson > 0 ? '₴'+h.earnedMoneyPerPerson : '—'}</span>
          </div>`;
        }).join('')}
      </div>
    `;
  }

  // Блок історії операцій (списання + додавання)
  let deductHtml = '';
  if (deductions.length) {
    const totalDeducted = Math.round(deductions.filter(d => d.amount > 0).reduce((s,d) => s + d.amount, 0));
    const totalAdded = Math.round(deductions.filter(d => d.amount < 0).reduce((s,d) => s + Math.abs(d.amount), 0));
    deductHtml = `
      <div class="wallet-deductions">
        <div class="wd-title">
          <span>💰 Історія операцій</span>
          <span style="font-size:12px;font-weight:600">
            ${totalAdded > 0 ? '<span style="color:#27ae60">+₴'+totalAdded+'</span> ' : ''}
            ${totalDeducted > 0 ? '<span style="color:#e74c3c">-₴'+totalDeducted+'</span>' : ''}
          </span>
        </div>
        ${deductions.map(d => {
          const dateStr = d.date ? d.date.split('-').reverse().join('.') : '';
          const amt = parseFloat(d.amount) || 0;
          const isAdd = amt < 0;
          return `<div class="wd-row">
            <span style="font-family:var(--mono);font-size:11px">${dateStr}</span>
            <span>${isAdd ? '➕' : '💳'} ${escHtml(d.member_name)}${d.reason ? ' — ' + escHtml(d.reason) : ''}</span>
            <span class="wd-amount" style="color:${isAdd ? '#27ae60' : '#e74c3c'}">${isAdd ? '+' : '-'}₴${Math.round(Math.abs(amt))}</span>
            <span class="wd-del" onclick="onEditDeductClick(${d.id},'${escJsStr(team)}','${escJsStr(d.member_name)}',${d.amount},'${escJsStr(d.reason||'')}','${d.date||''}')" title="Редагувати" style="cursor:pointer">✏️</span>
            <span class="wd-del" onclick="onDeleteDeductClick(${d.id},'${escJsStr(team)}')" title="Видалити">🗑</span>
          </div>`;
        }).join('')}
      </div>
    `;
  }

  box.innerHTML = summary + membersHtml + historyHtml + deductHtml;
}

// ════════════════════════════════════════════════════════════
// 📋 АДМІН-ПАНЕЛЬ ЗАУВАЖЕНЬ (всі команди)
// ════════════════════════════════════════════════════════════
let adminCommentsData = []; // [{...comment, _team}]
const ADMIN_COMMENTS_PASSWORD = 'dlight2026';
let adminCommentsUnlocked = false;

async function openAdminComments() {
  // Запит пароля
  if (!adminCommentsUnlocked) {
    const ok = await new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-backdrop open';
      overlay.style.zIndex = '10001';
      overlay.innerHTML = `
        <div class="modal" style="max-width:360px;width:90%">
          <div class="modal-header">
            <div class="modal-title">🔒 Пароль адміністратора</div>
            <button class="modal-close" onclick="this.closest('.modal-backdrop').remove()">✕</button>
          </div>
          <div style="padding:18px">
            <input type="password" id="acPwdInput" class="field-input" placeholder="Введіть пароль" style="width:100%;margin-bottom:12px"
                   onkeydown="if(event.key==='Enter')this.parentNode.querySelector('button').click()">
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button class="hdr-btn" onclick="this.closest('.modal-backdrop').remove()">Скасувати</button>
              <button class="submit-btn" id="acPwdOk">Увійти</button>
            </div>
            <div id="acPwdErr" style="color:var(--c-red);font-size:11px;margin-top:8px"></div>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      setTimeout(() => document.getElementById('acPwdInput')?.focus(), 100);
      overlay.querySelector('.modal-close').onclick = () => { overlay.remove(); resolve(false); };
      overlay.querySelector('.hdr-btn').onclick = () => { overlay.remove(); resolve(false); };
      document.getElementById('acPwdOk').onclick = () => {
        if (document.getElementById('acPwdInput').value === ADMIN_COMMENTS_PASSWORD) {
          overlay.remove();
          adminCommentsUnlocked = true;
          resolve(true);
        } else {
          document.getElementById('acPwdErr').textContent = 'Невірний пароль';
        }
      };
    });
    if (!ok) return;
  }

  document.getElementById('adminCommentsModal').classList.add('open');
  document.body.style.overflow = 'hidden';

  // Populate team filter
  const teamFilter = document.getElementById('acFilterTeam');
  if (teamFilter.options.length <= 1) {
    TEAMS_LIST.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t; opt.textContent = t;
      teamFilter.appendChild(opt);
    });
  }

  // Load all comments
  await loadAdminComments();
}

function closeAdminComments() {
  document.getElementById('adminCommentsModal').classList.remove('open');
  document.body.style.overflow = '';
}

async function loadAdminComments() {
  document.getElementById('acBody').innerHTML = '<div style="text-align:center;color:var(--c-muted);padding:60px 20px;font-size:12px">Завантаження зауважень з усіх команд...</div>';
  adminCommentsData = [];

  try {
    const promises = TEAMS_LIST.map(async team => {
      const enc = encodeURIComponent(team);
      const rows = await supaGet('comments', `team=eq.${enc}&select=*&order=created_at.desc`);
      return (rows || []).map(r => ({ ...r, _team: team, text: r.description || r.text || '' }));
    });
    const results = await Promise.all(promises);
    adminCommentsData = results.flat().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  } catch (e) {
    document.getElementById('acBody').innerHTML = `<div style="color:var(--c-red);padding:20px">Помилка: ${escHtml(e.message)}</div>`;
    return;
  }

  renderAdminComments();
}

async function adminChangeStatus(id, team, selectEl) {
  team = decodeURIComponent(team);
  const newStatus = selectEl.value;
  selectEl.disabled = true;
  try {
    await supaPatch('comments', `id=eq.${id}`, { status: newStatus });
    // Update local cache
    const item = adminCommentsData.find(c => c.id === id);
    if (item) item.status = newStatus;
    showToast('Статус оновлено', 'success');
    // Also invalidate team session cache
    sessionStorage.removeItem('dash_' + team);
  } catch (e) {
    showToast('Помилка: ' + e.message, 'error');
  }
  selectEl.disabled = false;
  renderAdminComments();
}

function renderAdminComments() {
  const statusFilter = document.getElementById('acFilterStatus').value;
  const teamFilter = document.getElementById('acFilterTeam').value;

  let filtered = adminCommentsData;
  if (statusFilter) filtered = filtered.filter(c => c.status === statusFilter);
  if (teamFilter) filtered = filtered.filter(c => c._team === teamFilter);

  document.getElementById('acCount').textContent = `${filtered.length} з ${adminCommentsData.length} записів`;

  const STATUS_COLORS = { done: '#22c55e', wip: '#3b82f6', over: '#ef4444', wait: '#f59e0b' };

  if (!filtered.length) {
    document.getElementById('acBody').innerHTML = '<div style="text-align:center;color:var(--c-muted);padding:40px 20px;font-size:12px">Немає зауважень за обраним фільтром</div>';
    return;
  }

  document.getElementById('acBody').innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead>
        <tr style="background:#f6f7fb;text-align:left">
          <th style="padding:8px 10px;font-weight:600;font-size:11px;color:var(--c-muted);white-space:nowrap">Команда</th>
          <th style="padding:8px 10px;font-weight:600;font-size:11px;color:var(--c-muted);white-space:nowrap">Від кого</th>
          <th style="padding:8px 10px;font-weight:600;font-size:11px;color:var(--c-muted)">Зміст</th>
          <th style="padding:8px 10px;font-weight:600;font-size:11px;color:var(--c-muted);white-space:nowrap">Дата</th>
          <th style="padding:8px 10px;font-weight:600;font-size:11px;color:var(--c-muted);white-space:nowrap">Статус</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.map(c => {
          const sc = STATUS_COLORS[c.status] || '#999';
          const commentBadge = c.comment ? `<div style="font-size:10px;color:var(--c-muted);background:#fff4c2;padding:2px 6px;border-radius:3px;margin-top:4px;border-left:2px solid #d4a017;max-width:300px;white-space:pre-wrap"><b>💬</b> ${escHtml(c.comment)}</div>` : '';
          return `<tr style="border-bottom:1px solid var(--c-border)">
            <td style="padding:8px 10px;font-family:var(--mono);font-size:11px;white-space:nowrap;vertical-align:top">${escHtml(c._team)}</td>
            <td style="padding:8px 10px;font-size:11px;white-space:nowrap;vertical-align:top">${escHtml(c.author || c.from_team || '—')}</td>
            <td style="padding:8px 10px;max-width:350px;vertical-align:top">
              <div style="white-space:pre-wrap;word-break:break-word">${escHtml(c.text)}</div>
              ${commentBadge}
            </td>
            <td style="padding:8px 10px;font-family:var(--mono);font-size:10px;color:var(--c-muted);white-space:nowrap;vertical-align:top">${c.date || '—'}</td>
            <td style="padding:8px 10px;vertical-align:top">
              <select style="font-size:11px;padding:3px 6px;border:1px solid var(--c-border);border-radius:4px;background:white;border-left:3px solid ${sc};min-width:90px"
                      onchange="adminChangeStatus(${c.id},'${escJsStr(c._team)}',this)">
                ${['done','wip','over','wait'].map(s => `<option value="${s}"${s===c.status?' selected':''}>${STATUS_LABELS[s]}</option>`).join('')}
              </select>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// ════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════
// 🔔 СПОВІЩЕННЯ
// ════════════════════════════════════════════════════════════
let notifData = [];
let notifVisible = false;
let notifPollTimer = null;
let notifRequestId = 0;

const NOTIF_ICONS = {
  comment:          '💬',
  comment_reply:    '💬',
  proposal:         '💡',
  proposal_status:  '🔄',
  proposal_comment: '💬',
  escalation:       '🚨',
  cd_created:       '🔵',
  agreement_expire: '⏰',
  default:          '🔔',
};

function normalizeNotifTeam(team) {
  const value = String(team || '').trim();
  return TEAMS_LIST.includes(value) ? value : null;
}

// Створює одне сповіщення і ЧЕКАЄ його запису в Supabase.
async function createNotification(forTeam, type, title, message, linkType, linkId) {
  const team = normalizeNotifTeam(forTeam);
  if (!team) {
    console.warn('Notification skipped: unknown team', forTeam);
    return false;
  }

  const payload = {
    for_team: team,
    type: String(type || 'default'),
    title: String(title || '').slice(0, 200),
    message: String(message || '').slice(0, 500),
    link_type: linkType ? String(linkType) : null,
    link_id: linkId != null ? linkId : null,
    is_read: false,
  };

  try {
    const rows = await supaPost('notifications', payload);
    return Array.isArray(rows) ? rows.length > 0 : true;
  } catch(e) {
    console.warn('Notification create failed:', e.message, payload);
    return false;
  }
}

// Створює повідомлення всім потрібним командам паралельно.
async function createNotificationBulk(teams, type, title, message, linkType, linkId) {
  const uniqueTeams = [...new Set((teams || [])
    .map(normalizeNotifTeam)
    .filter(Boolean))];

  if (!uniqueTeams.length) return [];

  return Promise.all(
    uniqueTeams.map(team =>
      createNotification(team, type, title, message, linkType, linkId)
    )
  );
}

// Завантаження сповіщень поточної команди.
// Старі відповіді від попередньої команди ігноруються.
async function loadNotifications() {
  const team = getSelectedTeam();
  const requestId = ++notifRequestId;

  try {
    const rows = await supaGet(
      'notifications',
      `for_team=eq.${encodeURIComponent(team)}&order=created_at.desc&limit=50`
    );

    if (requestId !== notifRequestId || getSelectedTeam() !== team) {
      return;
    }

    notifData = Array.isArray(rows) ? rows : [];
    updateNotifBadge();
    if (notifVisible) renderNotifList();
  } catch(e) {
    if (requestId !== notifRequestId || getSelectedTeam() !== team) return;
    console.warn('Notifications load failed:', e.message);
  }
}

function updateNotifBadge() {
  const badge = document.getElementById('notifBadge');
  if (!badge) return;

  const unread = notifData.filter(n => !n.is_read).length;
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.style.display = unread > 0 ? 'flex' : 'none';
}

async function toggleNotifications() {
  notifVisible = !notifVisible;

  const panel = document.getElementById('notifPanel');
  if (!panel) return;

  panel.style.display = notifVisible ? 'flex' : 'none';

  if (notifVisible) {
    renderNotifList();
    await loadNotifications();
  }
}

function closeNotifications() {
  notifVisible = false;
  const panel = document.getElementById('notifPanel');
  if (panel) panel.style.display = 'none';
}

document.addEventListener('click', e => {
  if (!notifVisible) return;

  const panel = document.getElementById('notifPanel');
  const btn = document.getElementById('notifBtn');

  if (panel && !panel.contains(e.target) && btn && !btn.contains(e.target)) {
    closeNotifications();
  }
});

function renderNotifList() {
  const container = document.getElementById('notifList');
  if (!container) return;

  if (!notifData.length) {
    container.innerHTML = '<div class="notif-empty">Немає сповіщень</div>';
    return;
  }

  container.innerHTML = notifData.map(n => {
    const icon = NOTIF_ICONS[n.type] || NOTIF_ICONS.default;
    const cls = n.is_read ? 'notif-item read' : 'notif-item unread';
    const ago = timeAgo(n.created_at);

    return `<div class="${cls}" onclick="onNotifClick(${JSON.stringify(n.id)})" data-id="${escHtmlAttr(String(n.id))}">
      <div class="notif-icon">${icon}</div>
      <div class="notif-body">
        <div class="notif-title">${escHtml(n.title)}</div>
        ${n.message ? `<div class="notif-msg">${escHtml(n.message)}</div>` : ''}
        <div class="notif-time">${ago}</div>
      </div>
    </div>`;
  }).join('');
}

function timeAgo(dateStr) {
  if (!dateStr) return '';

  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '';

  const diff = Math.max(0, Math.floor((new Date() - d) / 1000));

  if (diff < 60) return 'щойно';
  if (diff < 3600) return `${Math.floor(diff/60)} хв тому`;
  if (diff < 86400) return `${Math.floor(diff/3600)} год тому`;
  if (diff < 604800) return `${Math.floor(diff/86400)} дн тому`;

  return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}`;
}

// Позначення прочитаним + перехід до пов'язаного запису.
async function onNotifClick(id) {
  const n = notifData.find(x => String(x.id) === String(id));
  if (!n) return;

  const teamAtClick = getSelectedTeam();

  try {
    if (!n.is_read) {
      await supaPatch(
        'notifications',
        `id=eq.${encodeURIComponent(String(id))}`,
        { is_read: true }
      );

      if (getSelectedTeam() === teamAtClick) {
        n.is_read = true;
        updateNotifBadge();
        renderNotifList();
      }
    }
  } catch(e) {
    console.warn('Notification read failed:', e.message);
  }

  try {
    const linkType = n.link_type;
    const linkId = n.link_id;

    if (linkType === 'proposal' && linkId != null) {
      const proposalId = Number(linkId);
      if (Number.isFinite(proposalId)) {
        if (!allProposals.length) await loadProposals();
        closeNotifications();
        openProposalDetail(proposalId);
      }
      return;
    }

    if (linkId != null) {
      const sectionMap = {
        comment: 'commentsList',
        corrective: 'corrBody',
        escalation: 'escalBody',
      };

      const containerId = sectionMap[linkType];
      if (containerId) {
        const target = findRowByRecordId(containerId, linkId);

        if (target) {
          closeNotifications();
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('search-highlighted');
          setTimeout(() => target.classList.remove('search-highlighted'), 2000);
        }
      }
    }
  } catch(e) {
    console.warn('Notification navigation failed:', e.message);
  }
}

async function markAllNotifRead() {
  const team = getSelectedTeam();
  const requestIdAtStart = notifRequestId;

  try {
    await supaPatch(
      'notifications',
      `for_team=eq.${encodeURIComponent(team)}&is_read=eq.false`,
      { is_read: true }
    );

    if (requestIdAtStart !== notifRequestId || getSelectedTeam() !== team) return;

    notifData.forEach(n => { n.is_read = true; });
    updateNotifBadge();
    renderNotifList();
  } catch(e) {
    showToast('Помилка: ' + e.message, 'error');
  }
}

function startNotifPolling() {
  clearInterval(notifPollTimer);
  notifPollTimer = setInterval(() => loadNotifications(), 60000);
}

// 🔍 ПОШУК (Ctrl+K)
// ════════════════════════════════════════════════════════════
let searchDebounceTimer = null;
let searchActiveIndex = -1;
let searchLastResults = [];

function openSearchModal() {
  document.getElementById('searchModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  const inp = document.getElementById('searchInput');
  setTimeout(() => { inp.focus(); inp.select && inp.select(); }, 50);
  onSearchInput(); // рендерить пусто або результати
}

function closeSearchModal() {
  document.getElementById('searchModal').classList.remove('open');
  document.body.style.overflow = '';
  searchActiveIndex = -1;
}

function onSearchInput() {
  const q = document.getElementById('searchInput').value.trim();
  const hint = document.getElementById('searchHint');
  const results = document.getElementById('searchResults');
  const stats = document.getElementById('searchStats');

  clearTimeout(searchDebounceTimer);

  if (q.length < 2) {
    hint.textContent = 'від 2 символів';
    hint.style.color = 'var(--c-muted)';
    results.innerHTML = '<div class="search-empty">Введіть запит для пошуку<br><span style="font-size:10px">по проблемах, КД, ескалаціях, угодах, пропозиціях, учасниках, зауваженнях</span></div>';
    stats.textContent = '';
    searchLastResults = [];
    return;
  }

  hint.textContent = 'live-пошук';
  hint.style.color = 'var(--c-blue)';

  searchDebounceTimer = setTimeout(() => {
    doSearch(q);
  }, 200);
}

function doSearch(query) {
  const q = query.toLowerCase();
  const results = [];

  // Хелпер для перевірки збігу
  const match = (str) => str && String(str).toLowerCase().includes(q);
  const highlight = (str) => {
    if (!str) return '';
    const s = String(str);
    const idx = s.toLowerCase().indexOf(q);
    if (idx === -1) return escHtml(s);
    return escHtml(s.slice(0, idx)) + '<mark>' + escHtml(s.slice(idx, idx+query.length)) + '</mark>' + escHtml(s.slice(idx+query.length));
  };

  // 1. Проблеми
  (allProblems || []).forEach((p, i) => {
    const desc = p.description || p.desc || '';
    const action = p.action || p.steps || '';
    const resp = p.responsible || p.resp || '';
    if (match(desc) || match(action) || match(resp)) {
      results.push({
        icon: '🔴',
        group: 'Проблеми',
        title: highlight(desc || '(без опису)'),
        meta: `${p.status || 'wait'} · ${highlight(resp || 'без відп.')} · ${p.date || ''}`,
        target: 'problems',
        idx: i,
        id: p.id,
      });
    }
  });

  // 2. КД
  (allCorrective || []).forEach((r, i) => {
    const desc = r.description || r.desc || '';
    const resp = r.responsible || r.resp || '';
    if (match(desc) || match(resp)) {
      results.push({
        icon: '🔵',
        group: 'Коригуючі дії',
        title: highlight(desc || '(без опису)'),
        meta: `${r.status || 'wait'} · ${highlight(resp || 'без відп.')} · ${r.date || ''}`,
        target: 'corrective',
        idx: i,
        id: r.id,
      });
    }
  });

  // 3. Ескалації
  (allEscalations || []).forEach((e, i) => {
    const desc = e.description || e.desc || '';
    const resp = e.responsible || e.action || '';
    if (match(desc) || match(resp)) {
      results.push({
        icon: '🟠',
        group: 'Ескалації',
        title: highlight(desc || '(без опису)'),
        meta: `${e.status || 'wait'} · ${highlight(resp || '')} · ${e.date || ''}`,
        target: 'escalations',
        idx: i,
        id: e.id,
      });
    }
  });

  // 4. Пропозиції (з поточної команди)
  const currentTeam = getSelectedTeam();
  (allProposals || []).filter(p => p.from_team === currentTeam).forEach(p => {
    const text = p.text || '';
    const author = p.author_name || '';
    if (match(text) || match(author)) {
      results.push({
        icon: '💡',
        group: 'Пропозиції',
        title: highlight(text),
        meta: `${propStatusLabel(p.status)} · ${highlight(author || 'без автора')}`,
        target: 'proposal',
        id: p.id,
      });
    }
  });

  // 5. Учасники команди
  (teamMembers || []).forEach((m, i) => {
    if (match(m.name) || match(m.position)) {
      results.push({
        icon: '👤',
        group: 'Учасники',
        title: highlight(m.name || ''),
        meta: highlight(m.position || 'без посади'),
        target: 'member',
        idx: i,
      });
    }
  });

  // 6. Зауваження
  (allComments || []).forEach((c, i) => {
    const text = c.description || c.text || '';
    const author = c.author || '';
    if (match(text) || match(author)) {
      results.push({
        icon: '💬',
        group: 'Зауваження',
        title: highlight(text || '(без опису)'),
        meta: `${highlight(author || 'без автора')} · ${c.date || ''}`,
        target: 'comments',
        idx: i,
        id: c.id,
      });
    }
  });

  searchLastResults = results;
  searchActiveIndex = results.length > 0 ? 0 : -1;
  renderSearchResults(results);

  const stats = document.getElementById('searchStats');
  stats.textContent = `${results.length} результатів`;
}

function propStatusLabel(s) {
  return (PROP_STATUS_LABEL && PROP_STATUS_LABEL[s]) || s || '';
}

function renderSearchResults(results) {
  const container = document.getElementById('searchResults');
  if (!results.length) {
    container.innerHTML = '<div class="search-empty">Нічого не знайдено</div>';
    return;
  }

  // Групуємо
  const groups = new Map();
  results.forEach(r => {
    if (!groups.has(r.group)) groups.set(r.group, []);
    groups.get(r.group).push(r);
  });

  let html = '';
  let globalIdx = 0;
  for (const [groupName, items] of groups) {
    html += `<div class="search-group">
      <div class="search-group-header">${groupName} (${items.length})</div>`;
    items.forEach(item => {
      const isActive = globalIdx === searchActiveIndex;
      html += `<div class="search-item ${isActive ? 'active' : ''}" onclick="selectSearchResult(${globalIdx})" data-idx="${globalIdx}">
        <div class="search-item-icon">${item.icon}</div>
        <div class="search-item-body">
          <div class="search-item-title">${item.title}</div>
          <div class="search-item-meta">${item.meta}</div>
        </div>
      </div>`;
      globalIdx++;
    });
    html += `</div>`;
  }

  container.innerHTML = html;
}

function selectSearchResult(idx) {
  const r = searchLastResults[idx];
  if (!r) return;
  closeSearchModal();

  // Знаходимо цільовий елемент і скролимо
  setTimeout(() => {
    let targetEl = null;

    switch (r.target) {
      case 'problems':
        // Скролимо до трекера проблем, знаходимо рядок за id
        targetEl = findRowByRecordId('probBody', r.id);
        break;
      case 'corrective':
        targetEl = findRowByRecordId('corrBody', r.id);
        break;
      case 'escalations':
        targetEl = findRowByRecordId('escalBody', r.id);
        break;
      case 'comments':
        targetEl = findRowByRecordId('commentsBody', r.id);
        break;
      case 'member':
        // Скрол до сітки учасників
        const grid = document.getElementById('membersGrid');
        if (grid) targetEl = grid.children[r.idx];
        break;
      case 'proposal':
        // Відкриваємо детальну модалку
        openProposalDetail(r.id);
        return;
    }

    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl.classList.add('search-highlighted');
      setTimeout(() => targetEl.classList.remove('search-highlighted'), 2000);
    } else {
      // Fallback: скролимо просто до секції
      const sectionMap = {
        problems: 'probBody',
        corrective: 'corrBody',
        escalations: 'escalBody',
        comments: 'commentsBody',
      };
      const section = document.getElementById(sectionMap[r.target]);
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, 100);
}

// Шукає рядок таблиці за реальним ID запису у масиві-джерелі (не за index)
function findRowByRecordId(tbodyId, recordId) {
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return null;
  const wanted = String(recordId);
  // Шукаємо фактичний DOM-рядок, тому фільтри/сортування більше не ламають навігацію.
  const direct = tbody.querySelector(`[data-record-id="${CSS.escape(wanted)}"]`);
  if (direct) return direct;
  return null;
}

// Гарячі клавіші
document.addEventListener('keydown', e => {
  // Ctrl+K або Cmd+K — відкрити пошук
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchModal();
    return;
  }
  // Клавіатурна навігація в пошуку
  const modal = document.getElementById('searchModal');
  if (!modal || !modal.classList.contains('open')) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    searchActiveIndex = Math.min(searchLastResults.length - 1, searchActiveIndex + 1);
    updateSearchActive();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    searchActiveIndex = Math.max(0, searchActiveIndex - 1);
    updateSearchActive();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (searchActiveIndex >= 0) selectSearchResult(searchActiveIndex);
  }
});

function updateSearchActive() {
  document.querySelectorAll('.search-item').forEach(el => {
    el.classList.toggle('active', +el.dataset.idx === searchActiveIndex);
  });
  // Скрол до активного елемента
  const activeEl = document.querySelector('.search-item.active');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
}

loadSavedTeam().then(() => reverseChartMigration()).then(() => loadData()).then(() => {
  prefetchAllTeams();
  loadProposals();
  // 🔔 Завантажуємо сповіщення і запускаємо polling
  loadNotifications();
  startNotifPolling();
});

// Попереднє завантаження даних для всіх команд у фоні
async function prefetchAllTeams() {
  const currentTeam = getSelectedTeam();
  const CACHE_TTL = 10 * 60 * 1000;

  for (const team of TEAMS_LIST) {
    if (getSelectedTeam() !== currentTeam) break;
    if (team === currentTeam) continue; // вже завантажено

    const CACHE_KEY = 'dash_' + team;
    try {
      // Пропускаємо якщо кеш свіжий
      const cached = sessionStorage.getItem(CACHE_KEY);
      if (cached) {
        const { ts } = JSON.parse(cached);
        if (Date.now() - ts < CACHE_TTL) continue;
      }
    } catch(e) {}

    // Пауза між запитами щоб не перевантажувати
    await new Promise(r => setTimeout(r, 800));

    try {
      // prefetch через Supabase
      const enc2 = encodeURIComponent(team);
      const [cfg2, charts2, probs2, corr2, esc2, com2, agCfg2, ag2] = await Promise.all([supaGet('team_config',`team=eq.${enc2}&select=key,value`),supaGet('chart_data',`team=eq.${enc2}&select=chart_idx,label,value,plan&order=created_at.asc`),supaGet('problems',`team=eq.${enc2}&select=*`),supaGet('corrective',`team=eq.${enc2}&select=*`),supaGet('escalations',`team=eq.${enc2}&select=*`),supaGet('comments',`team=eq.${enc2}&select=*`),supaGet('charts_config',`team=eq.${enc2}&select=config`),supaGet('agreements',`or=(team_a.eq.${enc2},team_b.eq.${enc2})&select=*`)]);
      const cfgMap2 = {}; (cfg2||[]).forEach(r=>cfgMap2[r.key]=r.value);
      const prefData = {team,meta:{teamName:cfgMap2.teamName||team,companyMission:cfgMap2.companyMission||'',companyValues:cfgMap2.companyValues||'',teamMission:cfgMap2.teamMission||'',teamGoal:cfgMap2.teamGoal||'',teamValues:cfgMap2.teamValues||''},monthly:[],daily:[],weekly:[],problems:(probs2||[]),corrective:(corr2||[]),escalations:(esc2||[]),partners:[],comments:(com2||[]),charts:Array.from({length:getKpiCount(team)+5},(_,i)=>(charts2||[]).filter(r=>r.chart_idx===gridPosToDataIdx(i,team)).map(r=>({label:fmtLabel(r.label),value:r.value,plan:r.plan}))),agreements:{active:0,inactive:0,problem:[],configured:true},chartsConfig:agCfg2?.[0]?.config||null,updatedAt:new Date().toISOString()};
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ data: prefData, ts: Date.now() }));
    } catch(e) {
      // Тихо ігноруємо помилки prefetch
    }
  }
}

// Якщо прийшли з agreements.html з флагом openPlushka
if (sessionStorage.getItem('openPlushka') === '1') {
  sessionStorage.removeItem('openPlushka');
  setTimeout(() => toggleLeaderboard(), 500);
}

// ── Scroll-to-top button ──
(function(){
  var btn = document.getElementById('scrollTopBtn');
  if(!btn) return;
  window.addEventListener('scroll', function(){
    btn.classList.toggle('visible', window.scrollY > 400);
  });
})();
