'use strict';
/* Дела: PWA-планировщик. Данные хранятся на устройстве (localStorage).
   Модель задачи готова к синхронизации: id, createdAt, updatedAt, deleted (мягкое удаление). */

const STORE_KEY = 'dela.tasks.v1';
const SETTINGS_KEY = 'dela.settings.v1';
const DEFAULT_SETTINGS = { capacityMin: 480, sizeMin: { s: 15, m: 60, l: 180 } };
const SIZE_LABEL = { s: 'Короткая', m: 'Средняя', l: 'Долгая' };

// ---------- хранилище ----------
const Store = {
  tasks: [],
  settings: structuredClone(DEFAULT_SETTINGS),
  load() {
    try { this.tasks = JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { this.tasks = []; }
    try { this.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}); } catch {}
  },
  save() {
    localStorage.setItem(STORE_KEY, JSON.stringify(this.tasks));
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
  },
  live() { return this.tasks.filter(t => !t.deleted); },
  get(id) { return this.tasks.find(t => t.id === id); },
  upsert(task) {
    task.updatedAt = Date.now();
    const i = this.tasks.findIndex(t => t.id === task.id);
    if (i >= 0) this.tasks[i] = task; else this.tasks.push(task);
    this.save();
  },
  patch(ids, fn) {
    const now = Date.now();
    for (const id of ids) { const t = this.get(id); if (t) { fn(t); t.updatedAt = now; } }
    this.save();
  },
  snapshot() { return JSON.stringify(this.tasks); },
  restore(s) { this.tasks = JSON.parse(s); this.save(); },
};

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
function newTask(p = {}) {
  const now = Date.now();
  return Object.assign({
    id: uid(), title: '', notes: '',
    date: null,       // день, на который запланировано (YYYY-MM-DD) или null = входящие
    time: null,       // необязательное время начала HH:MM
    size: 'm',        // s | m | l
    important: false, urgent: false,
    deadline: null,   // крайний срок YYYY-MM-DD, отдельно от даты
    subtasks: [],     // {id, title, done}
    done: false, doneAt: null,
    createdAt: now, updatedAt: now, deleted: false,
  }, p);
}

// ---------- даты ----------
const pad = n => String(n).padStart(2, '0');
const keyOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(new Date());
const fmtLong = k => new Intl.DateTimeFormat('ru', { weekday: 'long', day: 'numeric', month: 'long' }).format(parseKey(k));
const fmtShort = k => new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' }).format(parseKey(k));
const fmtDw = k => new Intl.DateTimeFormat('ru', { weekday: 'short' }).format(parseKey(k)).replace('.', '');
function relName(k) {
  const t = todayKey();
  if (k === t) return 'Сегодня';
  if (k === addDays(t, 1)) return 'Завтра';
  if (k === addDays(t, -1)) return 'Вчера';
  const s = fmtLong(k); return s[0].toUpperCase() + s.slice(1);
}
function weekStart(k) { const d = parseKey(k); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return keyOf(d); }
function nextMonday() { const t = todayKey(); return addDays(weekStart(t), 7); }
function fmtMin(m) {
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} мин`;
  return r ? `${h} ч ${r} мин` : `${h} ч`;
}

// ---------- состояние интерфейса ----------
const S = {
  view: 'day', day: todayKey(), matrixScope: 'day',
  selecting: false, selected: new Set(), expanded: new Set(),
};

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const quadOf = t => t.important ? (t.urgent ? 1 : 2) : (t.urgent ? 3 : 4);
const minutesOf = t => Store.settings.sizeMin[t.size] || 60;
function sortTasks(list) {
  return list.slice().sort((a, b) =>
    (a.done - b.done) ||
    ((a.time ? 0 : 1) - (b.time ? 0 : 1)) ||
    (a.time && b.time ? a.time.localeCompare(b.time) : 0) ||
    (quadOf(a) - quadOf(b)) ||
    (a.createdAt - b.createdAt));
}
const tasksOn = k => Store.live().filter(t => t.date === k);
const overdue = () => Store.live().filter(t => !t.done && t.date && t.date < todayKey());
const inbox = () => Store.live().filter(t => !t.date);
function loadOf(k) { return tasksOn(k).filter(t => !t.done).reduce((s, t) => s + minutesOf(t), 0); }
function loadClass(min) { const c = Store.settings.capacityMin; return min > c ? 'over' : min > c * 0.75 ? 'mid' : ''; }

// ---------- отрисовка ----------
function render() {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.view === S.view));
  $('#week').classList.toggle('hidden', S.view === 'inbox' || (S.view === 'matrix' && S.matrixScope === 'all'));
  const n = inbox().filter(t => !t.done).length;
  $('#inboxCount').textContent = n || '';
  $('#title').textContent = S.view === 'inbox' ? 'Входящие' : (S.view === 'matrix' && S.matrixScope === 'all') ? 'Все дела' : relName(S.day);
  renderWeek();
  const main = $('#main');
  if (S.view === 'day') main.innerHTML = renderDay();
  else if (S.view === 'matrix') main.innerHTML = renderMatrix();
  else main.innerHTML = renderInbox();
  renderSelbar();
}

function renderWeek() {
  const ws = weekStart(S.day), t = todayKey();
  let h = `<button class="nav" data-act="week" data-n="-7" aria-label="Прошлая неделя">‹</button>`;
  for (let i = 0; i < 7; i++) {
    const k = addDays(ws, i), load = loadOf(k), pct = Math.min(100, load / Store.settings.capacityMin * 100);
    h += `<button class="day${k === t ? ' today' : ''}${k === S.day ? ' sel' : ''}" data-act="pickday" data-k="${k}">
      <span class="dw">${fmtDw(k)}</span><span class="dn">${parseKey(k).getDate()}</span>
      <span class="load"><i class="${loadClass(load)}" style="width:${pct}%"></i></span></button>`;
  }
  h += `<button class="nav" data-act="week" data-n="7" aria-label="Следующая неделя">›</button>`;
  $('#week').innerHTML = h;
}

function taskHtml(t, opts = {}) {
  const sel = S.selected.has(t.id);
  const chips = [];
  if (t.time) chips.push(`<span class="chip time">${t.time}</span>`);
  chips.push(`<span class="chip">${SIZE_LABEL[t.size]} · ${fmtMin(minutesOf(t))}</span>`);
  if (t.important) chips.push(`<span class="chip imp">Важно</span>`);
  if (t.urgent) chips.push(`<span class="chip urg">Срочно</span>`);
  if (opts.showDate && t.date) chips.push(`<span class="chip late">${fmtShort(t.date)}</span>`);
  if (t.deadline) chips.push(`<span class="chip${t.deadline < todayKey() && !t.done ? ' late' : ''}">до ${fmtShort(t.deadline)}</span>`);
  if (t.subtasks.length) chips.push(`<span class="chip">☑ ${t.subtasks.filter(s => s.done).length}/${t.subtasks.length}</span>`);
  let subs = '';
  if (t.subtasks.length && !opts.compact) {
    subs = `<div class="subs">` + t.subtasks.map(s =>
      `<button class="sub${s.done ? ' done' : ''}" data-act="sub" data-id="${t.id}" data-sid="${s.id}"><span class="box">${s.done ? '✓' : ''}</span><span class="txt">${esc(s.title)}</span></button>`).join('') + `</div>`;
  }
  return `<div class="task${t.done ? ' done' : ''}${sel ? ' selected' : ''}" data-task="${t.id}">
    <button class="check" data-act="${S.selecting ? 'select' : 'done'}" data-id="${t.id}" aria-label="${S.selecting ? 'Выбрать' : 'Выполнено'}"><span>${(S.selecting ? sel : t.done) ? '✓' : ''}</span></button>
    <div class="t-body"><div class="t-title">${esc(t.title)}</div>
    ${opts.compact ? '' : `<div class="chips">${chips.join('')}</div>`}${subs}</div></div>`;
}

function renderDay() {
  const k = S.day, list = sortTasks(tasksOn(k));
  const load = loadOf(k), cap = Store.settings.capacityMin, pct = Math.min(100, load / cap * 100);
  let h = `<div class="loadbar">Загрузка дня: <b>${fmtMin(load)}</b> из ${fmtMin(cap)}${load > cap ? ' · <b style="color:var(--danger)">перегруз</b>' : ''}
    <div class="bar"><i class="${loadClass(load)}" style="width:${pct}%"></i></div></div>`;
  if (k === todayKey()) {
    const od = sortTasks(overdue());
    if (od.length) {
      h += `<div class="section-h overdue"><span>Просрочено · ${od.length}</span><button class="pill" data-act="od-today">Все на сегодня</button></div>`;
      h += od.map(t => taskHtml(t, { showDate: true })).join('');
      h += `<div class="section-h"><span>На сегодня</span></div>`;
    }
  }
  h += list.length ? list.map(t => taskHtml(t)).join('') : `<div class="empty">На этот день задач нет.<br>Нажмите «+», чтобы добавить.</div>`;
  if (list.length) h += `<p class="hint">Долгое нажатие на задачу: выбрать несколько и перенести.</p>`;
  return h;
}

function renderMatrix() {
  const all = S.matrixScope === 'all';
  const list = (all ? Store.live().filter(t => !t.done) : tasksOn(S.day));
  const Q = [
    [1, 'Важно и срочно', 'Сделать сейчас'], [2, 'Важно, не срочно', 'Запланировать'],
    [3, 'Срочно, не важно', 'Быстро или поручить'], [4, 'Не важно, не срочно', 'Потом или убрать'],
  ];
  let h = `<div class="scope"><button class="pill${!all ? ' on' : ''}" data-act="scope" data-v="day">Этот день</button>
    <button class="pill${all ? ' on' : ''}" data-act="scope" data-v="all">Все незавершённые</button></div><div class="matrix">`;
  for (const [q, name, sub] of Q) {
    const items = sortTasks(list.filter(t => quadOf(t) === q));
    h += `<div class="quad q${q}" data-quad="${q}"><h3>${name}<small>${sub}</small></h3>${items.map(t => taskHtml(t, { compact: true })).join('')}</div>`;
  }
  h += `</div><p class="hint">Нажмите на задачу, чтобы поменять важность или срочность.</p>`;
  return h;
}

function renderInbox() {
  const list = sortTasks(inbox());
  let h = `<p class="hint" style="margin-top:0">Задачи без даты. Выберите несколько (долгое нажатие) и перенесите на нужный день.</p>`;
  h += list.length ? list.map(t => taskHtml(t)).join('') : `<div class="empty">Во входящих пусто.</div>`;
  return h;
}

function renderSelbar() {
  $('#selbar').classList.toggle('hidden', !S.selecting);
  $('#fab').classList.toggle('hidden', S.selecting);
  $('#selCount').textContent = `${S.selected.size} шт.`;
}

// ---------- выбор нескольких ----------
function startSelect(id) { S.selecting = true; if (id) S.selected.add(id); if (navigator.vibrate) navigator.vibrate(20); render(); }
function stopSelect() { S.selecting = false; S.selected.clear(); render(); }
function toggleSel(id) { S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id); if (!S.selected.size) stopSelect(); else render(); }
function visibleIds() { return [...document.querySelectorAll('#main [data-task]')].map(e => e.dataset.task); }

// ---------- undo ----------
let toastTimer;
function toast(msg, undoSnap) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>` + (undoSnap ? `<button id="undo">Отменить</button>` : '');
  el.classList.remove('hidden');
  if (undoSnap) $('#undo').onclick = () => { Store.restore(undoSnap); el.classList.add('hidden'); render(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
}

function moveTasks(ids, date) {
  const snap = Store.snapshot();
  Store.patch(ids, t => { t.date = date; if (!date) t.time = null; });
  const n = ids.length;
  toast(`${n} ${plural(n, 'задача', 'задачи', 'задач')} → ${date ? relName(date).toLowerCase() : 'входящие'}`, snap);
}
function plural(n, a, b, c) { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; }

// ---------- нижние панели ----------
function openSheet(html, onMount) {
  $('#toast').classList.add('hidden');
  $('#sheet').innerHTML = html;
  $('#sheet').classList.remove('hidden'); $('#backdrop').classList.remove('hidden');
  if (onMount) onMount($('#sheet'));
}
function closeSheet() { $('#sheet').classList.add('hidden'); $('#backdrop').classList.add('hidden'); $('#sheet').innerHTML = ''; }

function openMove(ids) {
  const t = todayKey();
  const opts = [
    [t, 'Сегодня', fmtShort(t)], [addDays(t, 1), 'Завтра', fmtShort(addDays(t, 1))],
    [addDays(t, 2), 'Послезавтра', fmtShort(addDays(t, 2))], [nextMonday(), 'Следующий понедельник', fmtShort(nextMonday())],
    ['', 'Во входящие', 'без даты'],
  ];
  openSheet(`<h2>Перенести ${ids.length} ${plural(ids.length, 'задачу', 'задачи', 'задач')}</h2>
    ${opts.map(([k, a, b]) => `<button class="list-btn" data-k="${k}"><span>${a}</span><small>${b}</small></button>`).join('')}
    <div class="field" style="margin-top:10px"><label class="lbl">Другая дата</label>
    <div class="row"><input type="date" class="inp" id="mvDate" style="flex:1"><button class="pill primary" id="mvGo">ОК</button></div></div>`,
  sh => {
    sh.querySelectorAll('.list-btn').forEach(b => b.onclick = () => { closeSheet(); moveTasks(ids, b.dataset.k || null); stopSelect(); });
    sh.querySelector('#mvGo').onclick = () => { const v = sh.querySelector('#mvDate').value; if (!v) return; closeSheet(); moveTasks(ids, v); stopSelect(); };
  });
}

function openEditor(id, defaults = {}) {
  const isNew = !id;
  const t = isNew ? newTask(defaults) : structuredClone(Store.get(id));
  const tk = todayKey();
  const dateMode = () => t.date === null ? 'none' : t.date === tk ? 'today' : t.date === addDays(tk, 1) ? 'tomorrow' : 'other';
  const sz = Store.settings.sizeMin;
  const subRow = s => `<div class="sub-edit" data-sid="${s.id}"><input type="checkbox" ${s.done ? 'checked' : ''}><input type="text" class="inp" value="${esc(s.title)}" placeholder="Подзадача"><button class="icon-btn" data-del aria-label="Удалить подзадачу">✕</button></div>`;

  openSheet(`<h2>${isNew ? 'Новая задача' : 'Задача'}</h2>
    <div class="field"><input class="inp" id="eTitle" placeholder="Что нужно сделать?" value="${esc(t.title)}" autocomplete="off"></div>
    <div class="field"><label class="lbl">Размер</label><div class="seg" id="eSize">
      ${['s', 'm', 'l'].map(k => `<button data-v="${k}" class="${t.size === k ? 'on' : ''}">${SIZE_LABEL[k]}<small>${fmtMin(sz[k])}</small></button>`).join('')}</div></div>
    <div class="field"><div class="row">
      <button class="toggle imp${t.important ? ' on' : ''}" id="eImp">Важно</button>
      <button class="toggle urg${t.urgent ? ' on' : ''}" id="eUrg">Срочно</button></div></div>
    <div class="field"><label class="lbl">Когда</label><div class="seg" id="eWhen">
      <button data-v="today">Сегодня</button><button data-v="tomorrow">Завтра</button><button data-v="other">Дата</button><button data-v="none">Без даты</button></div>
      <div class="row" style="margin-top:8px"><input type="date" class="inp" id="eDate" style="flex:2"><input type="time" class="inp" id="eTime" style="flex:1" title="Время (необязательно)"></div></div>
    <div class="field"><label class="lbl">Подзадачи</label><div id="eSubs">${t.subtasks.map(subRow).join('')}</div>
      <button class="pill" id="eAddSub">+ Подзадача</button></div>
    <div class="field"><label class="lbl">Крайний срок (необязательно)</label><input type="date" class="inp" id="eDeadline" value="${t.deadline || ''}"></div>
    <div class="field"><label class="lbl">Заметка</label><textarea class="inp" id="eNotes">${esc(t.notes)}</textarea></div>
    <div class="actions">${isNew ? '' : '<button class="pill danger" id="eDel">Удалить</button>'}
      <span class="grow"></span><button class="pill" id="eCancel">Отмена</button><button class="pill primary" id="eSave">Сохранить</button></div>`,
  sh => {
    const q = s => sh.querySelector(s);
    const syncWhen = () => {
      const m = dateMode();
      q('#eWhen').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === m));
      q('#eDate').value = t.date || ''; q('#eDate').disabled = !t.date; q('#eTime').disabled = !t.date;
      q('#eTime').value = t.time || '';
    };
    syncWhen();
    q('#eSize').onclick = e => { const b = e.target.closest('button'); if (!b) return; t.size = b.dataset.v; q('#eSize').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
    q('#eImp').onclick = () => { t.important = !t.important; q('#eImp').classList.toggle('on', t.important); };
    q('#eUrg').onclick = () => { t.urgent = !t.urgent; q('#eUrg').classList.toggle('on', t.urgent); };
    q('#eWhen').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      const v = b.dataset.v;
      if (v === 'today') t.date = tk; else if (v === 'tomorrow') t.date = addDays(tk, 1);
      else if (v === 'none') { t.date = null; t.time = null; }
      else { t.date = t.date || S.day; syncWhen(); q('#eDate').showPicker?.(); return; }
      syncWhen();
    };
    q('#eDate').onchange = () => { t.date = q('#eDate').value || null; syncWhen(); };
    q('#eTime').onchange = () => { t.time = q('#eTime').value || null; };
    q('#eAddSub').onclick = () => {
      const s = { id: uid(), title: '', done: false };
      q('#eSubs').insertAdjacentHTML('beforeend', subRow(s));
      q('#eSubs').lastElementChild.querySelector('input[type=text]').focus();
    };
    q('#eSubs').onclick = e => { if (e.target.closest('[data-del]')) e.target.closest('.sub-edit').remove(); };
    q('#eSubs').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); q('#eAddSub').click(); } };
    q('#eTitle').onkeydown = e => { if (e.key === 'Enter') q('#eSave').click(); };
    q('#eCancel').onclick = closeSheet;
    if (!isNew) q('#eDel').onclick = () => {
      const snap = Store.snapshot(); Store.patch([t.id], x => { x.deleted = true; }); closeSheet(); render(); toast('Задача удалена', snap);
    };
    q('#eSave').onclick = () => {
      t.title = q('#eTitle').value.trim();
      if (!t.title) { q('#eTitle').focus(); return; }
      t.notes = q('#eNotes').value.trim();
      t.deadline = q('#eDeadline').value || null;
      t.time = t.date ? (q('#eTime').value || null) : null;
      t.subtasks = [...q('#eSubs').querySelectorAll('.sub-edit')].map(r => ({
        id: r.dataset.sid, title: r.querySelector('input[type=text]').value.trim(), done: r.querySelector('input[type=checkbox]').checked,
      })).filter(s => s.title);
      Store.upsert(t); closeSheet(); render();
    };
    if (isNew) setTimeout(() => q('#eTitle').focus(), 50);
  });
}

function openMenu() {
  const s = Store.settings;
  openSheet(`<h2>Настройки</h2>
    <div class="field"><label class="lbl">Сколько времени в день на задачи (часы)</label><input type="number" min="1" max="24" step="0.5" class="inp" id="mCap" value="${s.capacityMin / 60}"></div>
    <div class="field"><label class="lbl">Длительность размеров (минуты)</label><div class="row">
      ${['s', 'm', 'l'].map(k => `<label style="flex:1; font-size:13px">${SIZE_LABEL[k]}<input type="number" min="5" step="5" class="inp" data-size="${k}" value="${s.sizeMin[k]}"></label>`).join('')}</div></div>
    <div class="actions"><span class="grow"></span><button class="pill primary" id="mSave">Сохранить</button></div>
    <h2 style="margin-top:22px">Данные</h2>
    <p class="hint" style="text-align:left">Задачи хранятся только на этом устройстве. Делайте копию, пока нет синхронизации.</p>
    <button class="list-btn" id="mExport"><span>Сохранить копию (файл)</span><small>.json</small></button>
    <button class="list-btn" id="mImport"><span>Восстановить из копии</span><small>.json</small></button>
    <input type="file" id="mFile" accept="application/json,.json" class="hidden">`,
  sh => {
    const q = x => sh.querySelector(x);
    q('#mSave').onclick = () => {
      s.capacityMin = Math.max(30, Math.round(parseFloat(q('#mCap').value || 8) * 60));
      sh.querySelectorAll('[data-size]').forEach(i => { s.sizeMin[i.dataset.size] = Math.max(5, parseInt(i.value, 10) || DEFAULT_SETTINGS.sizeMin[i.dataset.size]); });
      Store.save(); closeSheet(); render(); toast('Сохранено');
    };
    q('#mExport').onclick = () => {
      const blob = new Blob([JSON.stringify({ app: 'dela', version: 1, exportedAt: new Date().toISOString(), tasks: Store.tasks, settings: s }, null, 1)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `dela-${todayKey()}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
    q('#mImport').onclick = () => q('#mFile').click();
    q('#mFile').onchange = async () => {
      const f = q('#mFile').files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!Array.isArray(data.tasks)) throw new Error();
        const snap = Store.snapshot();
        const byId = new Map(Store.tasks.map(t => [t.id, t]));
        for (const t of data.tasks) { const cur = byId.get(t.id); if (!cur || (t.updatedAt || 0) > (cur.updatedAt || 0)) byId.set(t.id, newTask(t)); }
        Store.tasks = [...byId.values()]; Store.save(); closeSheet(); render(); toast(`Загружено задач: ${data.tasks.length}`, snap);
      } catch { toast('Не получилось прочитать файл'); }
    };
  });
}

// ---------- события ----------
document.querySelector('.tabs').onclick = e => {
  const b = e.target.closest('.tab'); if (!b) return;
  S.view = b.dataset.view; if (S.selecting) stopSelect(); else render();
};
$('#btnToday').onclick = () => { S.day = todayKey(); if (S.view === 'inbox') S.view = 'day'; render(); };
$('#btnMenu').onclick = openMenu;
$('#fab').onclick = () => openEditor(null, { date: S.view === 'inbox' ? null : S.day });
$('#backdrop').onclick = closeSheet;
$('#selCancel').onclick = stopSelect;
$('#selAll').onclick = () => { visibleIds().forEach(id => S.selected.add(id)); render(); };
$('#selMove').onclick = () => S.selected.size && openMove([...S.selected]);
$('#selDone').onclick = () => {
  if (!S.selected.size) return;
  const snap = Store.snapshot(), ids = [...S.selected];
  Store.patch(ids, t => { t.done = true; t.doneAt = Date.now(); });
  stopSelect(); toast(`Отмечено выполненными: ${ids.length}`, snap);
};
$('#selDelete').onclick = () => {
  if (!S.selected.size) return;
  const snap = Store.snapshot(), ids = [...S.selected];
  Store.patch(ids, t => { t.deleted = true; });
  stopSelect(); toast(`Удалено: ${ids.length}`, snap);
};

$('#week').onclick = e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  if (b.dataset.act === 'week') S.day = addDays(S.day, +b.dataset.n);
  else S.day = b.dataset.k;
  render();
};

// долгое нажатие = режим выбора
let pressTimer = null, pressStart = null, longFired = false;
const main = $('#main');
main.addEventListener('pointerdown', e => {
  const card = e.target.closest('[data-task]'); longFired = false;
  if (!card || e.target.closest('.check, .sub')) return;
  pressStart = [e.clientX, e.clientY];
  pressTimer = setTimeout(() => { longFired = true; if (!S.selecting) startSelect(card.dataset.task); else toggleSel(card.dataset.task); }, 450);
});
const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
main.addEventListener('pointermove', e => { if (pressTimer && pressStart && Math.hypot(e.clientX - pressStart[0], e.clientY - pressStart[1]) > 10) cancelPress(); });
main.addEventListener('pointerup', cancelPress);
main.addEventListener('pointercancel', cancelPress);
main.addEventListener('contextmenu', e => { if (e.target.closest('[data-task]')) e.preventDefault(); });

main.addEventListener('click', e => {
  if (longFired) { longFired = false; return; }
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act, id = a.dataset.id;
    if (act === 'done') {
      Store.patch([id], t => { t.done = !t.done; t.doneAt = t.done ? Date.now() : null; });
      if (navigator.vibrate) navigator.vibrate(10);
      render(); return;
    }
    if (act === 'select') { toggleSel(id); return; }
    if (act === 'sub') {
      if (S.selecting) { toggleSel(id); return; }
      Store.patch([id], t => { const s = t.subtasks.find(x => x.id === a.dataset.sid); if (s) s.done = !s.done; });
      render(); return;
    }
    if (act === 'od-today') { moveTasks(overdue().map(t => t.id), todayKey()); render(); return; }
    if (act === 'scope') { S.matrixScope = a.dataset.v; render(); return; }
  }
  const card = e.target.closest('[data-task]');
  if (card) { S.selecting ? toggleSel(card.dataset.task) : openEditor(card.dataset.task); }
});

document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#sheet').classList.contains('hidden')) closeSheet(); else if (S.selecting) stopSelect(); } });
// новый день, пока приложение открыто
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

// ---------- старт ----------
Store.load();
if (!localStorage.getItem('dela.seeded')) {
  const t = todayKey();
  Store.tasks.push(
    newTask({ title: 'Попробовать приложение', date: t, size: 's', important: true, urgent: true,
      subtasks: [{ id: uid(), title: 'Добавить свою задачу кнопкой +', done: false }, { id: uid(), title: 'Долгим нажатием выбрать несколько задач и перенести', done: false }, { id: uid(), title: 'Открыть вкладку «Матрица»', done: false }] }),
    newTask({ title: 'Пример: длинная задача на завтра', date: addDays(t, 1), size: 'l', important: true }),
    newTask({ title: 'Пример: идея без даты', date: null, size: 'm' }),
  );
  Store.save(); localStorage.setItem('dela.seeded', '1');
}
render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
