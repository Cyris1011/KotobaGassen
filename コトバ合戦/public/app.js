// ============================================================================
// かなどく 前端逻辑
// 实时策略：WebSocket 收到“更新信号”立即刷新；同时 1.5s 轮询兜底。
// ============================================================================

// 假名选择器布局：标准五十音（清音）+ 浊音・半浊音 + 小假名・长音
const GOJUON_ROWS = [
  ['あ', 'い', 'う', 'え', 'お'],
  ['か', 'き', 'く', 'け', 'こ'],
  ['さ', 'し', 'す', 'せ', 'そ'],
  ['た', 'ち', 'つ', 'て', 'と'],
  ['な', 'に', 'ぬ', 'ね', 'の'],
  ['は', 'ひ', 'ふ', 'へ', 'ほ'],
  ['ま', 'み', 'む', 'め', 'も'],
  ['や', '', 'ゆ', '', 'よ'],
  ['ら', 'り', 'る', 'れ', 'ろ'],
  ['わ', '', '', '', 'ん'],
];
const DAKUON_ROWS = [
  ['が', 'ぎ', 'ぐ', 'げ', 'ご'],
  ['ざ', 'じ', 'ず', 'ぜ', 'ぞ'],
  ['だ', 'ぢ', 'づ', 'で', 'ど'],
  ['ば', 'び', 'ぶ', 'べ', 'ぼ'],
  ['ぱ', 'ぴ', 'ぷ', 'ぺ', 'ぽ'],
];
const SMALL_ROWS = [
  ['ぁ', 'ぃ', 'ぅ', 'ぇ', 'ぉ'],
  ['ゃ', 'ゅ', 'ょ', 'っ', 'ー'],
];

const $ = (id) => document.getElementById(id);

function genId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// 用 sessionStorage 保存玩家身份与房间号：
// 同一浏览器开两个标签页即可各自对战（每个标签页身份独立），刷新页面仍能重连。
const state = {
  playerId: sessionStorage.getItem('kd_playerId') || genId(),
  roomCode: sessionStorage.getItem('kd_room') || '',
  room: null,
  pendingKana: null,
  pendingCell: null,
  ws: null,
  pollTimer: null,
};

sessionStorage.setItem('kd_playerId', state.playerId);

function saveLocal() {
  sessionStorage.setItem('kd_room', state.roomCode);
}
function clearLocal() {
  sessionStorage.removeItem('kd_room');
}

// ---------------------------------------------------------------------------
// 网络
// ---------------------------------------------------------------------------
async function postJson(path, data) {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return await res.json();
  } catch {
    toast('网络错误，请稍后重试');
    return null;
  }
}

async function getJson(path) {
  try {
    const res = await fetch(path);
    return await res.json();
  } catch {
    return null;
  }
}

function roomPath(action) {
  return `/api/rooms/${encodeURIComponent(state.roomCode)}/${action}`;
}

async function refresh() {
  if (!state.roomCode) return;
  const s = await getJson(
    `/api/rooms/${encodeURIComponent(state.roomCode)}?playerId=${encodeURIComponent(state.playerId)}`
  );
  if (!s) return;
  if (s.error === 'room_not_found') {
    handleRoomGone();
    return;
  }
  state.room = s;
  render();
}

function connectWS() {
  if (!state.roomCode) return;
  try {
    if (state.ws) state.ws.close();
  } catch {}
  try {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    state.ws = new WebSocket(`${proto}//${location.host}/ws?room=${encodeURIComponent(state.roomCode)}`);
    state.ws.onmessage = () => refresh();
    state.ws.onclose = () => {};
    state.ws.onerror = () => {};
  } catch {
    /* 轮询兜底 */
  }
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(refresh, 1500);
}
function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------
function getName() {
  const v = $('name-input').value.trim();
  return v || 'プレイヤー';
}

async function createRoom() {
  const res = await postJson('/api/rooms', { name: getName(), playerId: state.playerId });
  if (!res) return;
  if (res.roomCode) {
    state.roomCode = res.roomCode;
    state.room = null;
    saveLocal();
    connectWS();
    startPolling();
    await refresh();
  } else if (res.error) {
    toast('创建失败：' + res.error);
  }
}

async function joinRoom(code) {
  const c = (code || '').trim().toUpperCase();
  if (!c) {
    toast('请输入房间号');
    return;
  }
  const res = await postJson(`/api/rooms/${encodeURIComponent(c)}/join`, {
    name: getName(),
    playerId: state.playerId,
  });
  if (!res) return;
  if (res.roomCode) {
    state.roomCode = res.roomCode;
    state.room = null;
    saveLocal();
    connectWS();
    startPolling();
    await refresh();
  } else if (res.error === 'room_full') {
    toast('房间已满');
  } else if (res.error === 'room_not_found') {
    toast('房间不存在');
  } else if (res.error) {
    toast('加入失败：' + res.error);
  }
}

async function submitMove(r, c, kana) {
  state.pendingKana = null;
  state.pendingCell = null;
  const res = await postJson(roomPath('move'), {
    playerId: state.playerId,
    r,
    c,
    kana,
  });
  if (!res) return;
  if (res.error) {
    const map = {
      no_word: '该位置无法组成名词，请换位置或换假名',
      occupied: '该格已有假名',
      not_your_turn: '现在不是你的回合',
      invalid_kana: '非法假名',
      game_not_active: '对局未进行中',
    };
    setFeedback(map[res.error] || '落子失败', 'err');
    flashCell(r, c);
    render();
    return;
  }
  state.room = res;
  setFeedback(formatMove(res.lastMove, res.yourSlot), 'ok');
  render();
}

async function passTurn() {
  const res = await postJson(roomPath('pass'), { playerId: state.playerId });
  if (!res) return;
  if (res.error) {
    toast(res.error === 'not_your_turn' ? '现在不是你的回合' : '操作失败');
    return;
  }
  state.room = res;
  setFeedback('已跳过回合', '');
  render();
}

async function rematch() {
  const res = await postJson(roomPath('rematch'), { playerId: state.playerId });
  if (!res) return;
  if (res.error) {
    toast('无法再来一局');
    return;
  }
  state.room = res;
  state.pendingKana = null;
  state.pendingCell = null;
  render();
}

async function leaveRoom() {
  await postJson(roomPath('leave'), { playerId: state.playerId });
  goHome();
}

function goHome() {
  stopPolling();
  try {
    if (state.ws) state.ws.close();
  } catch {}
  state.ws = null;
  state.room = null;
  state.roomCode = '';
  state.pendingKana = null;
  state.pendingCell = null;
  clearLocal();
  render();
}

function handleRoomGone() {
  toast('房间已关闭');
  stopPolling();
  try {
    if (state.ws) state.ws.close();
  } catch {}
  state.ws = null;
  state.room = null;
  state.roomCode = '';
  clearLocal();
  render();
}

// ---------------------------------------------------------------------------
// 棋盘工具
// ---------------------------------------------------------------------------
function neighbors(r, c) {
  return [
    [r - 1, c],
    [r + 1, c],
    [r, c - 1],
    [r, c + 1],
  ].filter(([rr, cc]) => rr >= 0 && rr < 8 && cc >= 0 && cc < 8);
}

function isAdjacentToFilled(board, r, c) {
  return neighbors(r, c).some(([rr, cc]) => board[rr][cc]);
}

function isBonusCell(r, c) {
  return state.room.game.bonusCells.some(([br, bc]) => br === r && bc === c);
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------
function showView(name) {
  $('view-menu').classList.toggle('hidden', name !== 'menu');
  $('view-waiting').classList.toggle('hidden', name !== 'waiting');
  $('view-game').classList.toggle('hidden', name !== 'game');
}

function render() {
  const room = state.room;

  if (!room) {
    showView('menu');
    return;
  }

  if (room.status === 'waiting') {
    showView('waiting');
    renderWaiting(room);
    return;
  }

  showView('game');
  renderGame(room);
}

function renderWaiting(room) {
  $('waiting-code').textContent = room.roomCode;
  const list = room.players.filter((p) => p.name).map((p) => p.name);
  $('waiting-players').innerHTML = list
    .map((n) => `<span class="player-pill">${escapeHtml(n)}</span>`)
    .join('');
}

function renderGame(room) {
  const you = room.yourSlot;
  const opp = you === 'p1' ? 'p2' : 'p1';

  $('game-room-code').textContent = room.roomCode;

  const youP = room.players.find((p) => p.slot === you);
  const oppP = room.players.find((p) => p.slot === opp);

  $('you-name').textContent = (youP && youP.name) || '你';
  $('opp-name').textContent = (oppP && oppP.name) || '等待中';
  $('you-score').textContent = room.game.scores[you] ?? 0;
  $('opp-score').textContent = room.game.scores[opp] ?? 0;

  $('you-tag').textContent = youP && !youP.connected ? '（掉线）' : '';
  $('opp-tag').textContent = oppP && !oppP.connected ? '（对方已掉线）' : '';

  $('card-you').classList.toggle('active', room.game.currentPlayer === you);
  $('card-opp').classList.toggle('active', room.game.currentPlayer === opp);

  // 红蓝阵营：p1=红、p2=蓝
  $('card-you').classList.toggle('red', you === 'p1');
  $('card-you').classList.toggle('blue', you === 'p2');
  $('card-opp').classList.toggle('red', opp === 'p1');
  $('card-opp').classList.toggle('blue', opp === 'p2');
  $('you-side').textContent = you === 'p1' ? '红方' : '蓝方';
  $('you-side').className = 'player-side ' + (you === 'p1' ? 'red' : 'blue');
  $('opp-side').textContent = opp === 'p1' ? '红方' : '蓝方';
  $('opp-side').className = 'player-side ' + (opp === 'p1' ? 'red' : 'blue');

  renderTurnBanner(room, you);
  renderBoard(room);
  renderPicker(room);
  renderHistory(room, you);
  renderResult(room, you);

  $('btn-pass').disabled = !room.canMove;
}

function renderTurnBanner(room, you) {
  const b = $('turn-banner');
  if (room.status === 'finished') {
    b.textContent = '对局结束';
    b.className = 'turn-banner over';
    return;
  }
  if (room.canMove) {
    b.textContent = '轮到你了';
    b.className = 'turn-banner mine';
  } else {
    const cur = room.game.currentPlayer;
    const isYou = cur === you;
    b.textContent = isYou ? '轮到你了' : '等待对方落子…';
    b.className = isYou ? 'turn-banner mine' : 'turn-banner wait';
  }
}

function renderBoard(room) {
  const board = room.game.board;
  const last = room.lastMove && !room.lastMove.pass ? room.lastMove : null;

  // 每个格子由谁填入（开局假名无 owner）
  const owner = new Map();
  for (const m of room.game.moveHistory) {
    if (!m.pass && m.r != null) owner.set(m.r * 8 + m.c, m.player);
  }

  const el = $('board');
  el.innerHTML = '';

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.r = r;
      cell.dataset.c = c;

      const kana = board[r][c];
      if (kana) {
        cell.textContent = kana;
        cell.classList.add('filled');
        const own = owner.get(r * 8 + c);
        if (own === 'p1') cell.classList.add('p1');
        else if (own === 'p2') cell.classList.add('p2');
        else cell.classList.add('init');
        if (isBonusCell(r, c)) cell.classList.add('bonus');
      } else {
        if (isBonusCell(r, c)) cell.classList.add('bonus');
        if (room.canMove && isAdjacentToFilled(board, r, c)) {
          cell.classList.add('hint');
        }
        if (
          state.pendingCell &&
          state.pendingCell.r === r &&
          state.pendingCell.c === c
        ) {
          cell.classList.add('selected');
        }
      }

      if (last && last.r === r && last.c === c) cell.classList.add('last');

      cell.addEventListener('click', () => onCellClick(r, c, kana));
      el.appendChild(cell);
    }
  }
}

function onCellClick(r, c, kana) {
  const room = state.room;
  if (!room || room.status !== 'playing') return;
  if (!room.canMove) {
    toast('现在不是你的回合');
    return;
  }
  if (kana) return; // 已有假名
  if (!isAdjacentToFilled(room.game.board, r, c)) {
    toast('只能在与已有假名相邻的位置落子');
    return;
  }
  // 先选格子，再选假名
  state.pendingCell = { r, c };
  state.pendingKana = null;
  renderBoard(room);
}

function kanaButton(k, canPlay) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'kana-btn';
  if (!k) {
    b.classList.add('empty');
    return b;
  }
  b.textContent = k;
  b.disabled = !canPlay;
  b.addEventListener('click', () => onKanaClick(k));
  return b;
}

function renderPicker(room) {
  const el = $('picker');
  el.innerHTML = '';
  const canPlay = room.status === 'playing' && room.canMove;

  const sections = [
    { title: '清音', labels: ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ'], rows: GOJUON_ROWS },
    { title: '浊音・半浊音', labels: ['が', 'ざ', 'だ', 'ば', 'ぱ'], rows: DAKUON_ROWS },
    { title: '小假名・长音', labels: [], rows: SMALL_ROWS },
  ];

  for (const sec of sections) {
    const group = document.createElement('div');
    group.className = 'picker-group';

    const title = document.createElement('div');
    title.className = 'picker-group-title';
    title.textContent = sec.title;
    group.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'gojuon-grid';
    sec.rows.forEach((row, i) => {
      const label = document.createElement('div');
      label.className = 'row-label';
      label.textContent = sec.labels[i] ? sec.labels[i] + '行' : '';
      grid.appendChild(label);
      row.forEach((k) => grid.appendChild(kanaButton(k, canPlay)));
    });
    group.appendChild(grid);
    el.appendChild(group);
  }
}

function onKanaClick(k) {
  const room = state.room;
  if (!room || room.status !== 'playing') return;
  if (!room.canMove) {
    toast('现在不是你的回合');
    return;
  }
  if (!state.pendingCell) {
    toast('请先点选一个棋盘空格');
    return;
  }
  submitMove(state.pendingCell.r, state.pendingCell.c, k);
}

function renderHistory(room, you) {
  const el = $('history');
  const hist = room.game.moveHistory;
  if (!hist.length) {
    el.innerHTML = '<div class="line">尚无落子</div>';
    return;
  }
  el.innerHTML = hist
    .map((m, i) => {
      const who = m.player === you ? '你' : '对方';
      if (m.pass) {
        return `<div class="line">${i + 1}. ${who}：パス</div>`;
      }
      const words = (m.words || []).join('·') || '—';
      const score = m.moveScore > 0 ? `+${m.moveScore}` : `${m.moveScore}`;
      const cls = m.moveScore >= 0 ? 'good' : 'bad';
      return `<div class="line ${cls}">${i + 1}. ${who}「${m.kana}」→ ${words}（${score}）</div>`;
    })
    .join('');
}

function renderResult(room, you) {
  const overlay = $('overlay');
  if (room.status !== 'finished') {
    overlay.classList.add('hidden');
    return;
  }
  overlay.classList.remove('hidden');

  const w = room.game.winner;
  let title;
  if (w === 'draw') title = '平局';
  else if (w === you) title = '你赢了！🎉';
  else title = '你输了';

  $('result-title').textContent = title;

  const youP = room.players.find((p) => p.slot === you);
  const opp = you === 'p1' ? 'p2' : 'p1';
  const oppP = room.players.find((p) => p.slot === opp);
  const sy = room.game.scores[you] ?? 0;
  const so = room.game.scores[opp] ?? 0;

  const votes = room.rematchVotes || [];
  const youVoted = votes.includes(you);
  const oppVoted = votes.includes(opp);

  $('result-body').innerHTML = `
    <div class="result-row ${w === you ? 'win' : ''}">${escapeHtml((youP && youP.name) || '你')}：${sy} 分</div>
    <div class="result-row ${w === opp ? 'win' : ''}">${escapeHtml((oppP && oppP.name) || '对方')}：${so} 分</div>
    <div style="margin-top:8px;font-size:13px;color:#8a857c">
      ${youVoted ? '你已点击再来一局，等待对方…' : oppVoted ? '对方想再来一局' : ''}
    </div>
  `;

  $('btn-again').disabled = youVoted;
}

// ---------------------------------------------------------------------------
// 反馈 / 提示
// ---------------------------------------------------------------------------
function setFeedback(text, kind) {
  const el = $('feedback');
  el.textContent = text;
  el.className = 'feedback' + (kind ? ' ' + kind : '');
}

function formatMove(lastMove, yourSlot) {
  if (!lastMove) return '';
  if (lastMove.pass) {
    return lastMove.player === yourSlot ? '你选择了跳过回合' : '对方选择了跳过回合';
  }
  const parts = [];
  if (lastMove.words && lastMove.words.length) parts.push('成词：' + lastMove.words.join('·'));
  if (lastMove.invalidWords && lastMove.invalidWords.length)
    parts.push('未成词方向：' + lastMove.invalidWords.length);
  const score = lastMove.moveScore > 0 ? `+${lastMove.moveScore}` : `${lastMove.moveScore}`;
  parts.push('得分 ' + score);
  if (lastMove.bonus) parts.push('⭐ 双倍格');
  return parts.join(' ｜ ');
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

function flashCell(r, c) {
  const cell = document.querySelector(`.cell[data-r="${r}"][data-c="${c}"]`);
  if (cell) {
    cell.classList.add('illegal');
    setTimeout(() => cell.classList.remove('illegal'), 350);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

// ---------------------------------------------------------------------------
// 事件绑定 / 初始化
// ---------------------------------------------------------------------------
function bindEvents() {
  $('btn-create').addEventListener('click', createRoom);
  $('btn-join').addEventListener('click', () => joinRoom($('join-input').value));
  $('join-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinRoom($('join-input').value);
  });
  $('name-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') createRoom();
  });
  $('btn-copy').addEventListener('click', copyRoomCode);
  $('btn-cancel-room').addEventListener('click', leaveRoom);
  $('btn-pass').addEventListener('click', passTurn);
  $('btn-again').addEventListener('click', rematch);
  $('btn-home').addEventListener('click', goHome);
}

async function copyRoomCode() {
  const code = state.roomCode;
  try {
    await navigator.clipboard.writeText(code);
    toast('已复制房间号');
  } catch {
    toast('房间号：' + code);
  }
}

function warnIfFileProtocol() {
  if (location.protocol !== 'file:') return;
  const banner = document.createElement('div');
  banner.className = 'file-warning';
  banner.innerHTML =
    '⚠️ 请通过服务器访问：先运行 <code>node server/index.js</code>（或双击 <b>start.bat</b>），再用浏览器打开 <b>http://localhost:3000</b>，不要直接双击 index.html。';
  document.body.prepend(banner);
}

function init() {
  warnIfFileProtocol();
  // 昵称回填
  $('name-input').value = localStorage.getItem('kd_name') || '';
  $('name-input').addEventListener('input', () => {
    localStorage.setItem('kd_name', $('name-input').value);
  });

  // URL 带房间号时预填
  const q = new URLSearchParams(location.search);
  const rc = q.get('room');
  if (rc) $('join-input').value = rc.toUpperCase();

  bindEvents();
  render();

  // 重连：若本地存有房间号则尝试恢复
  if (state.roomCode) {
    startPolling();
    connectWS();
    refresh();
  }
}

init();
