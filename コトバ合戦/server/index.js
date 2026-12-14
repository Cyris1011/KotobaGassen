// ============================================================================
// かなどく 服务器（零依赖，Node 内置模块）
//   - 静态托管 public/
//   - REST API：创建/加入房间、落子、跳过、状态查询
//   - 自实现 WebSocket：仅用于向客户端“推送刷新信号”，状态仍走 HTTP（轮询兜底）
// 启动：node server/index.js
// ============================================================================

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  createGame,
  evaluateMove,
  applyMove,
  isBoardFull,
  decideWinner,
  otherPlayer,
} from './game.js';
import { loadDictionary, isNoun, dictionaryInfo } from './dictionary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PORT = Number(process.env.PORT) || 3000;

// 初始化词库
loadDictionary();
const DICT = dictionaryInfo();

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆字符
const DISCONNECT_MS = 20_000; // 超过此时长未心跳视为掉线
const FORFEIT_MS = 90_000; // 掉线超过此时长判负
const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 房间空闲 2 小时后清理
const MAX_NAME = 20;

const rooms = new Map();

const now = () => Date.now();
const genId = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');

function genRoomCode() {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function isConnected(player) {
  return !!player && now() - player.lastSeen < DISCONNECT_MS;
}

function slotOf(room, playerId) {
  if (room.players.p1 && room.players.p1.id === playerId) return 'p1';
  if (room.players.p2 && room.players.p2.id === playerId) return 'p2';
  return null;
}

// ---------------------------------------------------------------------------
// WebSocket 帧编码（服务端 → 客户端，不掩码）
// ---------------------------------------------------------------------------
function encodeFrame(payload) {
  const data = Buffer.from(payload, 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x81; // FIN + 文本帧
  return Buffer.concat([header, data]);
}

function broadcastBump(room) {
  const msg = encodeFrame(JSON.stringify({ type: 'bump', version: room.version }));
  for (const ws of room.wsClients) {
    try {
      ws.socket.write(msg);
    } catch {
      /* ignore */
    }
  }
}

function notify(room) {
  room.version += 1;
  room.updatedAt = now();
  broadcastBump(room);
}

function closeRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  for (const ws of room.wsClients) {
    try {
      ws.socket.destroy();
    } catch {
      /* ignore */
    }
  }
  rooms.delete(code);
}

// ---------------------------------------------------------------------------
// 对外状态
// ---------------------------------------------------------------------------
function publicState(room, playerId) {
  const g = room.game;
  const slot = slotOf(room, playerId);
  const players = ['p1', 'p2'].map((s) => {
    const p = room.players[s];
    return p
      ? { slot: s, name: p.name, connected: isConnected(p), isYou: s === slot }
      : { slot: s, name: null, connected: false, isYou: false };
  });

  const lastMove =
    g.moveHistory.length > 0 ? g.moveHistory[g.moveHistory.length - 1] : null;

  return {
    roomCode: room.code,
    version: room.version,
    you: playerId,
    yourSlot: slot,
    status: g.status,
    players,
    game: {
      size: g.size,
      board: g.board,
      initialCells: g.initialCells,
      bonusCells: g.bonusCells,
      scores: g.scores,
      currentPlayer: g.currentPlayer,
      winner: g.winner,
      moveHistory: g.moveHistory,
    },
    lastMove,
    canMove: g.status === 'playing' && slot === g.currentPlayer,
    rematchVotes: [...room.rematchVotes],
  };
}

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1e6) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('bad_json'));
      }
    });
    req.on('error', reject);
  });
}

function cleanName(name) {
  if (typeof name !== 'string') return 'プレイヤー';
  const n = name.trim().slice(0, MAX_NAME);
  return n || 'プレイヤー';
}

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
      '.txt': 'text/plain; charset=utf-8',
    };
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------
async function handleApi(req, res, pathname) {
  // GET /api/health
  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, dict: dictionaryInfo(), rooms: rooms.size });
    return;
  }

  // POST /api/rooms —— 创建房间
  if (req.method === 'POST' && pathname === '/api/rooms') {
    const body = await readJson(req);
    let code = genRoomCode();
    while (rooms.has(code)) code = genRoomCode();
    const playerId = typeof body.playerId === 'string' && body.playerId ? body.playerId : genId();
    const room = {
      code,
      createdAt: now(),
      updatedAt: now(),
      version: 0,
      firstPlayer: 'p1',
      rematchVotes: new Set(),
      players: {
        p1: { id: playerId, name: cleanName(body.name), lastSeen: now() },
        p2: null,
      },
      game: createGame({ firstPlayer: 'p1' }),
      wsClients: new Set(),
    };
    room.game.status = 'waiting';
    rooms.set(code, room);
    sendJson(res, 200, { roomCode: code, playerId, slot: 'p1' });
    return;
  }

  // 以下接口都需要 :code
  const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)(?:\/(join|move|pass|leave|rematch))?$/);
  if (!m) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const code = m[1].toUpperCase();
  const action = m[2] || 'state';
  const room = rooms.get(code);
  if (!room) {
    sendJson(res, 404, { error: 'room_not_found' });
    return;
  }

  // GET /api/rooms/:code —— 查询状态（也用于心跳/重连）
  if (req.method === 'GET' && action === 'state') {
    const url = new URL(req.url, 'http://x');
    const playerId = url.searchParams.get('playerId') || '';
    const p = playerId && slotOf(room, playerId) ? room.players[slotOf(room, playerId)] : null;
    if (p) p.lastSeen = now();
    sendJson(res, 200, publicState(room, playerId));
    return;
  }

  // 其余动作需要 JSON body
  const body = await readJson(req);
  const playerId = body.playerId;
  if (typeof playerId !== 'string' || !playerId.trim()) {
    sendJson(res, 400, { error: 'missing_playerId' });
    return;
  }

  // POST /api/rooms/:code/join —— 加入房间（新玩家此时还不是成员，单独处理）
  if (req.method === 'POST' && action === 'join') {
    const existing = slotOf(room, playerId);
    if (existing) {
      room.players[existing].lastSeen = now();
      sendJson(res, 200, { roomCode: code, playerId, slot: existing });
      return;
    }
    if (room.players.p2 && room.players.p2.id !== playerId) {
      sendJson(res, 409, { error: 'room_full' });
      return;
    }
    if (!room.players.p2) {
      room.players.p2 = { id: playerId, name: cleanName(body.name), lastSeen: now() };
    }
    if (room.game.status === 'waiting') {
      room.game.status = 'playing';
      room.game.currentPlayer = room.firstPlayer;
    }
    notify(room);
    sendJson(res, 200, { roomCode: code, playerId, slot: 'p2' });
    return;
  }

  // 其余动作（move/pass/rematch/leave）必须是房间成员
  const slot = slotOf(room, playerId);
  if (!slot) {
    sendJson(res, 403, { error: 'not_a_player' });
    return;
  }
  room.players[slot].lastSeen = now();

  // POST /api/rooms/:code/move —— 落子
  if (req.method === 'POST' && action === 'move') {
    if (room.game.status !== 'playing') {
      sendJson(res, 409, { error: 'game_not_active' });
      return;
    }
    if (slot !== room.game.currentPlayer) {
      sendJson(res, 409, { error: 'not_your_turn' });
      return;
    }
    const { r, c, kana } = body;
    const ev = evaluateMove(room.game.board, Number(r), Number(c), String(kana), isNoun);
    if (!ev.valid) {
      sendJson(res, 409, { error: ev.reason || 'invalid_move', detail: ev });
      return;
    }
    applyMove(room.game, Number(r), Number(c), String(kana), isNoun);

    if (isBoardFull(room.game.board)) {
      room.game.status = 'finished';
      room.game.winner = decideWinner(room.game);
    }
    notify(room);
    sendJson(res, 200, publicState(room, playerId));
    return;
  }

  // POST /api/rooms/:code/pass —— 跳过回合
  if (req.method === 'POST' && action === 'pass') {
    if (room.game.status !== 'playing') {
      sendJson(res, 409, { error: 'game_not_active' });
      return;
    }
    if (slot !== room.game.currentPlayer) {
      sendJson(res, 409, { error: 'not_your_turn' });
      return;
    }
    room.game.consecutivePasses += 1;
    room.game.moveHistory.push({ player: slot, pass: true });
    const winner = decideWinner(room.game);
    if (winner) {
      room.game.status = 'finished';
      room.game.winner = winner;
    } else {
      room.game.currentPlayer = otherPlayer(slot);
    }
    notify(room);
    sendJson(res, 200, publicState(room, playerId));
    return;
  }

  // POST /api/rooms/:code/rematch —— 再来一局（双方都点后重开）
  if (req.method === 'POST' && action === 'rematch') {
    if (room.game.status !== 'finished') {
      sendJson(res, 409, { error: 'game_not_finished' });
      return;
    }
    room.rematchVotes.add(slot);
    if (room.rematchVotes.has('p1') && room.rematchVotes.has('p2')) {
      room.firstPlayer = otherPlayer(room.firstPlayer);
      room.game = createGame({ firstPlayer: room.firstPlayer });
      room.rematchVotes.clear();
    }
    notify(room);
    sendJson(res, 200, publicState(room, playerId));
    return;
  }

  // POST /api/rooms/:code/leave —— 离开 / 认输
  if (req.method === 'POST' && action === 'leave') {
    if (room.game.status === 'waiting' && slot === 'p1') {
      closeRoom(code);
      sendJson(res, 200, { ok: true, closed: true });
      return;
    }
    if (room.game.status === 'playing') {
      room.game.status = 'finished';
      room.game.winner = otherPlayer(slot);
    }
    room.players[slot].lastSeen = 0; // 标记离线
    notify(room);
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: 'not_found' });
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, 'http://x').pathname;
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    res.end();
    return;
  }

  if (pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, pathname);
    } catch (e) {
      sendJson(res, 400, { error: e.message || 'bad_request' });
    }
    return;
  }

  serveStatic(req, res);
});

// ---------------------------------------------------------------------------
// WebSocket 升级（只用于推送“有更新”信号，不承载业务数据）
// ---------------------------------------------------------------------------
server.on('upgrade', (req, socket) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    const code = (url.searchParams.get('room') || '').toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      socket.destroy();
      return;
    }

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );

    const ws = { socket };
    room.wsClients.add(ws);
    const remove = () => room.wsClients.delete(ws);
    socket.on('close', remove);
    socket.on('end', remove);
    socket.on('error', remove);
    socket.on('data', () => {}); // 忽略入站数据

    // 连接成功即回一个版本号
    try {
      socket.write(
        encodeFrame(JSON.stringify({ type: 'hello', version: room.version }))
      );
    } catch {
      /* ignore */
    }
  } catch {
    socket.destroy();
  }
});

// ---------------------------------------------------------------------------
// 定时清理：掉线判负 / 房间回收
// ---------------------------------------------------------------------------
setInterval(() => {
  const t = now();
  for (const [code, room] of rooms) {
    if (room.game.status === 'playing') {
      for (const s of ['p1', 'p2']) {
        const p = room.players[s];
        if (p && t - p.lastSeen > FORFEIT_MS) {
          const other = room.players[otherPlayer(s)];
          if (other && isConnected(other)) {
            room.game.status = 'finished';
            room.game.winner = otherPlayer(s);
            notify(room);
          }
        }
      }
    }
    if (t - room.updatedAt > ROOM_TTL_MS) {
      closeRoom(code);
    }
  }
}, 10_000).unref();

server.listen(PORT, () => {
  console.log('==============================================');
  console.log('  かなどく 已启动');
  console.log('  本机访问: http://localhost:' + PORT);
  console.log('  词库来源: ' + DICT.source);
  console.log('  词库数量: ' + DICT.size);
  console.log('==============================================');
});
