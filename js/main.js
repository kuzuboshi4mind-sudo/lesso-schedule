// アプリの起動と、月の切り替え
import { renderCalendar, escapeHtml } from './calendar.js';
import * as store from './store.js';
import { openNewLesson, openExistingLesson, openDayNote, setOnChanged } from './editor.js';
import { initSelection, afterRender, handleTap, clearSelection } from './selection.js';
import { initSettings } from './settings.js';
import { initZoom, refreshZoom, fitDayHeight } from './zoom.js';
import { requireLogin, watchLogout, logout } from './login.js';
import { initTrashBackup, showLastBackup } from './trash-backup.js';
import { initRecurring } from './recurring.js';
import { initStudents } from './students.js';
import { initLineShare } from './line-share.js';
import { initSummary, updateSummary } from './summary.js';
import { initInlineEdit, editLessonInline, editCellInline } from './inline-edit.js';
import { initDayMemos, openDayMemos } from './day-memos.js';
import { initMissingStudents, updateMissingStudents } from './missing-students.js';

const table = document.getElementById('calendar');
const scroller = document.getElementById('calendar-scroll');
const title = document.getElementById('month-title');
const monthStatus = document.getElementById('month-status');
const legend = document.getElementById('type-legend');

// アプリの版。更新するたびに変える(設定画面に出して、最新版が表示されているか確かめられるように)
const APP_VERSION = '月を選んで移動(2026-12-04)';
document.getElementById('app-version').textContent = `アプリの版:${APP_VERSION}`;

// 表示中の年と月(month は 1〜12)
let current = readMonthFromUrl() || thisMonth();
let dayNotes = {};
let shownLessons = [];   // 表に出している予定(ダブルタップの直接入力で使う)

// 表示のしかた:'month'=月の表、'day'=1日ビュー(スマホで「1日表示」を押したとき。今日の1日を大きく)
// 開いたときは、どの端末も月の表(2026-11-18 本人の希望。前はスマホだけ1日ビューで開いていた)
// ただし1日ビューのまま読み込み直したとき(URL が #2026-11-18 の形)は、1日ビューのまま
const phoneQuery = window.matchMedia('(max-width: 600px), (max-height: 500px)');
let viewMode = phoneQuery.matches && readDayFromUrl() ? 'day' : 'month';
let selectedDate = readDayFromUrl() || defaultDay();
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const viewToggle = document.getElementById('view-toggle');
const dayMemosBtn = document.getElementById('day-memos');
const thisMonthBtn = document.getElementById('this-month');

function pad(n) { return String(n).padStart(2, '0'); }
function todayKey() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
// 表示中の月の中で、1日ビューに出す日(今日がその月なら今日、ちがえば1日)
function defaultDay() {
  const t = todayKey();
  return t.startsWith(`${current.year}-${pad(current.month)}`) ? t : `${current.year}-${pad(current.month)}-01`;
}
function readDayFromUrl() {
  const m = location.hash.match(/^#(\d{4})-(\d{1,2})-(\d{1,2})$/);
  return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : null;
}

function thisMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

// URL の末尾(#2026-10 のような部分)から月を読む。再読み込みしても同じ月が出るように
function readMonthFromUrl() {
  const m = location.hash.match(/^#(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(m[1]), month };
}

// 表を描き直す(keepScroll:スクロール位置をそのままにする)
async function show({ keepScroll = false } = {}) {
  const { year, month } = current;
  const dayView = viewMode === 'day';
  if (dayView && !selectedDate.startsWith(`${year}-${pad(month)}`)) selectedDate = defaultDay();
  const [, , dd] = selectedDate.split('-').map(Number);
  title.textContent = dayView ? `${month}月${dd}日(${WEEKDAYS[new Date(year, month - 1, dd).getDay()]})` : `${year}年${month}月`;
  document.title = `${month}月 レッスンスケジュール`;
  history.replaceState(null, '', dayView ? `#${selectedDate}` : `#${year}-${pad(month)}`);
  document.body.classList.toggle('day-view', dayView);
  viewToggle.hidden = !phoneQuery.matches && !dayView;
  viewToggle.textContent = dayView ? '月表示' : '1日表示';
  dayMemosBtn.hidden = !dayView;
  thisMonthBtn.textContent = dayView ? '今日' : '今月';

  const [lessons, notes, types, rules, tentative, cellColors] = await Promise.all([
    store.getLessons(year, month), store.getDayNotes(year, month), store.getTypes(), store.getDurationRules(),
    store.isTentativeMonth(year, month), store.getCellColors(year, month),
  ]);
  showMonthStatus(tentative);
  updateStudentsBadge();
  dayNotes = notes;
  shownLessons = lessons;
  const { scrollLeft, scrollTop } = scroller;
  renderCalendar(table, year, month, { lessons, dayNotes, types, cellColors, onlyDate: dayView ? selectedDate : null });
  renderLegend(types);
  updateSummary(year, month, lessons, types, rules, { showMonth: dayView });
  updateMissingStudents(year, month, lessons, types);   // 前月の生徒で未入力の人(後ろで数える)
  // 見本の帯の高さが決まってから大きさを合わせる(1日が縦にちょうど収まるように)
  refreshZoom();
  afterRender(lessons);
  if (keepScroll) {
    scroller.scrollLeft = scrollLeft;
    scroller.scrollTop = scrollTop;
  } else {
    scrollToToday();
  }
}

// 「👤 生徒」ボタンの数字:表示中の月の仮の予定をまだ LINE で送っていない・振替が必要な生徒の人数
// (表を描くのを待たせないよう後ろで数える。2026-11-25 から表示中の月で数える。12月を見ていれば12月の分)
const studentsBadge = document.getElementById('students-badge');
let badgeTicket = 0;
function updateStudentsBadge() {
  const target = { ...current };
  const my = ++badgeTicket;
  store.countStudentsToContact(target).then(n => {
    if (my !== badgeTicket) return;   // 月を続けて切り替えたときは、最後の月の数だけ出す
    studentsBadge.hidden = !n;
    studentsBadge.textContent = n;
    studentsBadge.title = `${target.month}月に連絡が必要な生徒 ${n}人`;
  }).catch(() => { studentsBadge.hidden = true; });
}

// 仮の月:月の名前の横の印を「仮」に、表の見出しをオレンジの点線で囲む
// 1日表示のときは「11月 確定」と月を添える(その日が確定と読まれないように。2026-11-09)
function showMonthStatus(tentative) {
  const label = tentative ? '仮' : '確定';
  monthStatus.textContent = viewMode === 'day' ? `${current.month}月 ${label}` : label;
  monthStatus.setAttribute('aria-pressed', String(tentative));
  monthStatus.setAttribute('aria-label', tentative ? `${current.month}月は仮です(タップで確定にする)` : `${current.month}月は確定です(タップで仮にする)`);
  document.body.classList.toggle('month-tentative', tentative);
  document.title = `${current.month}月${tentative ? '仮' : ''} レッスンスケジュール`;
}

// 月全体が切り替わるので、確認してから切り替える(触れただけで変わらないように。2026-11-09)
monthStatus.addEventListener('click', async () => {
  const tentative = monthStatus.getAttribute('aria-pressed') !== 'true';
  const { year, month } = current;
  const msg = tentative
    ? `${month}月を「仮」にしますか?\n(月の名前と表の上がオレンジになります。「戻す」で元に戻せます)`
    : `${month}月を「確定」にしますか?`;
  if (!confirm(msg)) return;
  showMonthStatus(tentative);   // 先に見た目を変える(保存は後ろで)
  try {
    await store.setTentativeMonth(year, month, tentative);
  } catch (err) {
    if (current.year === year && current.month === month) showMonthStatus(!tentative);   // 保存できなければ見た目を戻す
    throw err;
  }
});

function renderLegend(types) {
  legend.innerHTML = types.map(t =>
    `<li><span class="legend-swatch pastel${t.countInTotal ? ' counted' : ''}" style="--type-color:${t.color}"></span>${escapeHtml(t.name)}</li>`).join('');
}

// 今日の列が見えるように横スクロールする(今日がない月は左端へ)
// 縦は 8:00 あたりから見えるようにする
function scrollToToday() {
  if (viewMode === 'day') scroller.scrollLeft = 0;
  const todayCell = viewMode === 'day' ? null : table.querySelector('thead th.today');
  const timeColWidth = table.querySelector('.time-col').offsetWidth;
  scroller.scrollLeft = todayCell ? Math.max(0, todayCell.offsetLeft - timeColWidth - todayCell.offsetWidth * 2) : 0;
  const eight = table.querySelector('td[data-time="8:00"]');
  const headHeight = table.querySelector('thead').offsetHeight;
  scroller.scrollTop = eight ? eight.offsetTop - headHeight : 0;
}

// 1日ビュー:前の日・次の日(月をまたぐときは、その月を読み込む)
function moveDay(diff) {
  clearSelection();
  const [y, m, d] = selectedDate.split('-').map(Number);
  const next = new Date(y, m - 1, d + diff);
  selectedDate = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
  current = { year: next.getFullYear(), month: next.getMonth() + 1 };
  show();
}

function moveMonth(diff) {
  if (viewMode === 'day') return moveDay(diff);
  clearSelection();
  const d = new Date(current.year, current.month - 1 + diff, 1);
  current = { year: d.getFullYear(), month: d.getMonth() + 1 };
  show();
}

document.getElementById('prev-month').addEventListener('click', () => moveMonth(-1));
document.getElementById('next-month').addEventListener('click', () => moveMonth(1));
thisMonthBtn.addEventListener('click', () => {
  clearSelection();
  current = thisMonth();
  selectedDate = todayKey();
  show();
});

// ---- 月を選んで移動(2026-12-04)----
// 上の「📅 月を選ぶ」ボタンか、月の名前(「2026年12月」)をタップすると開く。年を ◀ ▶ で変えて、12か月から選ぶ
const picker = document.getElementById('month-picker');
const pickerYear = document.getElementById('mp-year-label');
const pickerMonths = document.getElementById('mp-months');
let pickerY = current.year;
function renderPicker() {
  const now = thisMonth();
  pickerYear.textContent = `${pickerY}年`;
  pickerMonths.innerHTML = Array.from({ length: 12 }, (_, i) => i + 1).map(m => {
    const cls = ['btn', 'mp-month',
      pickerY === current.year && m === current.month ? 'is-current' : '',
      pickerY === now.year && m === now.month ? 'is-today' : ''].filter(Boolean).join(' ');
    return `<button type="button" class="${cls}" data-month="${m}">${m}月</button>`;
  }).join('');
}
function openPicker() {
  pickerY = current.year;
  renderPicker();
  picker.showModal();
  picker.querySelector('h2').focus();
}
function jumpTo(year, month) {
  picker.close();
  clearSelection();
  current = { year, month };
  if (viewMode === 'day') selectedDate = defaultDay();   // 1日表示なら、その月の1日(今月なら今日)
  show();
}
document.getElementById('pick-month').addEventListener('click', openPicker);
title.addEventListener('click', openPicker);
title.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } });
document.getElementById('mp-prev-year').addEventListener('click', () => { pickerY--; renderPicker(); });
document.getElementById('mp-next-year').addEventListener('click', () => { pickerY++; renderPicker(); });
document.getElementById('mp-this-month').addEventListener('click', () => { const t = thisMonth(); selectedDate = todayKey(); jumpTo(t.year, t.month); });
pickerMonths.addEventListener('click', e => {
  const btn = e.target.closest('[data-month]');
  if (btn) jumpTo(pickerY, Number(btn.dataset.month));
});
picker.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => picker.close()));

// 「月表示 / 1日表示」の切り替え(スマホ)
viewToggle.addEventListener('click', () => {
  clearSelection();
  viewMode = viewMode === 'day' ? 'month' : 'day';
  if (viewMode === 'day') selectedDate = defaultDay();
  show().then(fitDayHeight);
});

// 1日ビューでは、指で左右になぞると前後の日に移る
let swipe = null;
scroller.addEventListener('touchstart', e => {
  swipe = viewMode === 'day' && e.touches.length === 1
    ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
}, { passive: true });
scroller.addEventListener('touchend', e => {
  if (!swipe || table.classList.contains('selecting') || scroller.classList.contains('drag-lock')) { swipe = null; return; }
  const t = e.changedTouches[0];
  const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
  const quick = Date.now() - swipe.t < 700;
  swipe = null;
  if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) moveDay(dx < 0 ? 1 : -1);
});

// 表のタップ:予定のブロック → 編集、空いたマス → 新規、「予定」の行 → 日ごとのメモ
// (長押しで選択中のときは、タップは選択の操作になる)
// ダブルタップ:マスや予定に直接文字を入力する(js/inline-edit.js)。
// 1回目のタップは、2回目が来ないと決まってから(DOUBLE_TAP_MS 後に)入力画面を開く
const DOUBLE_TAP_MS = 280;
let pendingTap = null;    // { key, timer }
table.addEventListener('click', e => {
  if (handleTap(e)) return;
  const memo = e.target.closest('th.day-memo');
  if (memo) return openDayNote(memo.dataset.date, dayNotes[memo.dataset.date]);
  const lessonEl = e.target.closest('.lesson');
  const cell = e.target.closest('td[data-date]');
  if (!lessonEl && !cell) return;
  const key = lessonEl ? `L:${lessonEl.dataset.id}` : `C:${cell.dataset.date} ${cell.dataset.time}`;
  if (pendingTap && pendingTap.key === key) {
    // 2回目のタップ → 直接入力
    clearTimeout(pendingTap.timer);
    pendingTap = null;
    const lesson = lessonEl && shownLessons.find(l => l.id === lessonEl.dataset.id);
    if (lesson) editLessonInline(lessonEl, lesson);
    else if (cell && !lessonEl) editCellInline(cell, cell.dataset.date, cell.dataset.time);
    return;
  }
  if (pendingTap) { clearTimeout(pendingTap.timer); pendingTap.run(); }
  const run = lessonEl
    ? () => openExistingLesson(lessonEl.dataset.id)
    : () => openNewLesson(cell.dataset.date, cell.dataset.time);
  pendingTap = { key, run, timer: setTimeout(() => { pendingTap = null; run(); }, DOUBLE_TAP_MS) };
});

// 保存・削除したら、スクロール位置はそのままで表を描き直す
setOnChanged(() => show({ keepScroll: true }));
initSelection({ table, scroller, onChanged: () => show({ keepScroll: true }) });
initInlineEdit({ scroller, onChanged: () => show({ keepScroll: true }) });
initSettings({ onChanged: () => show({ keepScroll: true }) });
initZoom({ table, scroller });
initTrashBackup({ getMonth: () => current, onChanged: () => show({ keepScroll: true }) });
document.getElementById('open-settings').addEventListener('click', showLastBackup);
initRecurring({ onChanged: () => show({ keepScroll: true }) });
initSummary();
initLineShare({ onChanged: () => show({ keepScroll: true }) });
initDayMemos();
dayMemosBtn.addEventListener('click', () => openDayMemos(selectedDate, shownLessons));
initStudents({ onChanged: () => show({ keepScroll: true }), getMonth: () => current });
initMissingStudents({ onChanged: () => show({ keepScroll: true }) });

// 保存やクラウドとの通信に失敗したら、内容を知らせる(気づかないまま消えないように)
window.addEventListener('unhandledrejection', e => {
  alert(e.reason?.message || '保存できませんでした。もう一度試してください。');
});

// ---- クラウドにつながらないとき(この端末の写しを読むだけで表示する。2026-11-09)----
const offlineBanner = document.getElementById('offline-banner');
const offlineText = document.getElementById('offline-text');
function showOfflineBanner() {
  const info = store.deviceCopyInfo();
  const when = info ? new Date(info.savedAt) : null;
  const at = when ? `${when.getMonth() + 1}月${when.getDate()}日 ${when.getHours()}:${pad(when.getMinutes())}` : '';
  offlineText.textContent = navigator.onLine === false
    ? `圏外のため、この端末の写し(${at} 時点)を表示しています。見るだけで、変更はできません。`
    : `クラウドにつながらないため、この端末の写し(${at} 時点)を表示しています。見るだけで、変更はできません。`;
  offlineBanner.hidden = false;
  document.body.classList.add('offline');
}
store.onOfflineChange(showOfflineBanner);
// 電波が戻ったら、つなぎ直せることを知らせる
window.addEventListener('online', () => {
  if (store.isOffline()) offlineText.textContent = '通信が戻りました。「つなぎ直す」を押すと、最新の予定を読み込みます。';
});
document.getElementById('offline-retry').addEventListener('click', () => location.reload());

// この端末の写しを作り直す(アプリを開いたとき・30分以上たってから戻ってきたとき)
let lastRefresh = 0;
async function refreshCopy() {
  if (!store.usesDeviceCopy || store.isOffline()) return;
  lastRefresh = Date.now();
  try {
    await store.refreshDeviceCopy();
  } catch (err) {
    console.warn('この端末の写しを作り直せませんでした', err);
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && lastRefresh && Date.now() - lastRefresh > 30 * 60000) refreshCopy();
});

// ---- アプリに戻ってきたら、表を最新に描き直す(2026-11-09)----
// iPad で開きっぱなしのまま iPhone で予定を入れても、戻ったときにその予定が出るように(ダブルブッキングを防ぐ)
// 入力画面などを開いている・長押しで選んでいる・マスに直接入力しているときは、終わってから描き直す
let lastShownAt = Date.now();
let redrawPending = false;
function busy() {
  const a = document.activeElement;
  return !!document.querySelector('dialog[open]') || document.body.classList.contains('has-selection')
    || (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && !a.closest('#login-screen'));
}
function redrawLatest() {
  if (store.isOffline() || !document.body.classList.contains('started')) return;
  if (busy()) { redrawPending = true; return; }
  redrawPending = false;
  lastShownAt = Date.now();
  show({ keepScroll: true }).catch(err => console.warn('表を描き直せませんでした', err));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) redrawLatest(); });
// Mac でほかのウインドウから戻ったとき(続けて何度も来ないよう10秒あける)
window.addEventListener('focus', () => { if (Date.now() - lastShownAt > 10000) redrawLatest(); });
// 待っていた描き直しは、画面を閉じた・選択をやめた・入力が終わったあとに行う
document.addEventListener('close', () => { if (redrawPending) setTimeout(redrawLatest, 50); }, true);
document.addEventListener('focusout', () => { if (redrawPending) setTimeout(redrawLatest, 300); });
document.addEventListener('pointerup', () => { if (redrawPending) setTimeout(redrawLatest, 300); });

// 画面のファイルを端末に残す係(sw.js)を登録する(圏外でもホーム画面から開けるように)
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').catch(err => console.warn(err));
  // 開いたときに読み込んだファイルを残してもらう(部品の読み込みが終わるのを少し待つ)
  setTimeout(() => {
    navigator.serviceWorker.ready.then(reg => {
      const urls = [location.href.split('#')[0], ...performance.getEntriesByType('resource').map(e => e.name)];
      reg.active?.postMessage({ type: 'cache-urls', urls });
    }).catch(() => {});
  }, 4000);
}

// 起動:クラウド保存ならログインを待ってから表を出す
async function start() {
  registerServiceWorker();
  const user = await requireLogin();
  const info = document.getElementById('account-info');
  if (user?.offline) {
    info.textContent = `クラウドにつながらないため、この端末の写しを表示しています(${user.email || ''})。見るだけで、変更はできません。`;
  } else if (user) {
    info.textContent = `クラウドに保存しています(${user.email} でログイン中)。どの端末からも同じデータが見られます。`;
    const btn = document.getElementById('logout');
    btn.hidden = false;
    btn.addEventListener('click', logout);
    watchLogout();
  } else {
    info.textContent = 'この端末の中に保存しています(クラウドは未設定)。ほかの端末とは共有されません。';
  }
  await show();
  document.body.classList.add('started');   // 起動が終わった印(戻ってきたときの描き直しはこれ以降)
  if (store.isOffline()) return;
  // 30日より前にゴミ箱に入れた予定を完全に消す(失敗しても表示には影響しない)
  // そのあとで、この端末の写しを作り直す(消したものが写しに残らないように)
  await store.purgeOldTrash().catch(err => console.warn(err));
  await refreshCopy();
}

start();
