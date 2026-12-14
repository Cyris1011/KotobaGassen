// ============================================================================
// かなどく 游戏引擎（纯逻辑，不依赖 Node 环境之外的东西）
// 8×8 棋盘 · 假名组词对战
// ============================================================================

export const SIZE = 8;

// ---------------------------------------------------------------------------
// 假名字符集
// ---------------------------------------------------------------------------

// 开局随机给出的假名：不带浊点、不带小假名的“正常平假名”。
// 排除「を」（仅作助词，不出现在名词中）。
export const INITIAL_KANA =
  'あいうえおかきくけこさしすせそたちつてとなにぬねの' +
  'はひふへほまみむめもやゆよらりるれろわん';

// 落子可用的字符 = 基本平假名(去を) + 浊音 + 半浊音 + 小假名 + 长音「ー」
const BASIC =
  'あいうえおかきくけこさしすせそたちつてとなにぬねの' +
  'はひふへほまみむめもやゆよらりるれろわん';
const DAKUTEN = 'がぎぐげござじずぜぞだぢづでどばびぶべぼ';
const HANDAKUTEN = 'ぱぴぷぺぽ';
const SMALL = 'ぁぃぅぇぉゃゅょっ';
const CHOONPU = 'ー';

export const PLACEABLE_KANA = BASIC + DAKUTEN + HANDAKUTEN + SMALL + CHOONPU;
export const PLACEABLE_SET = new Set(PLACEABLE_KANA.split(''));

// ---------------------------------------------------------------------------
// 特殊格子（双倍分）。用户坐标 (行,列)，1 起始；这里转为 0 起始 [row, col]
//   (1,3)(2,6)(3,8)(6,7)(8,6)(7,3)(6,1)(3,2)
// ---------------------------------------------------------------------------
export const BONUS_CELLS = [
  [0, 2],
  [1, 5],
  [2, 7],
  [5, 6],
  [7, 5],
  [6, 2],
  [5, 0],
  [2, 1],
];
const BONUS_SET = new Set(BONUS_CELLS.map(([r, c]) => r * SIZE + c));

export function isBonusCell(r, c) {
  return BONUS_SET.has(r * SIZE + c);
}

// ---------------------------------------------------------------------------
// 斐波那契得分表：fib(1)=1, fib(2)=1, fib(3)=2, fib(4)=3, fib(5)=5 ...
// 词长 n（假名数量）→ fib(n)。棋盘最长连续为 8，故预计算到 64 足够安全。
// ---------------------------------------------------------------------------
const FIB = [0, 1];
for (let i = 2; i <= 64; i++) FIB[i] = FIB[i - 1] + FIB[i - 2];

export function wordScore(length) {
  return FIB[length];
}

// 多方向成词的额外加分：2 方向 +1，3 方向 +2，4 方向 +5
export function directionBonus(count) {
  if (count >= 4) return 5;
  if (count === 3) return 2;
  if (count === 2) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------
export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function inBounds(r, c) {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

export function emptyBoard() {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
}

// ---------------------------------------------------------------------------
// 开局：在 4 个互不相邻、且非双倍格的位置上，随机放 4 个平假名
// ---------------------------------------------------------------------------
export function initializeBoard(rng = Math.random) {
  const board = emptyBoard();

  // 候选位置 = 全部格子去掉双倍格
  const candidates = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (!isBonusCell(r, c)) candidates.push([r, c]);
    }
  }

  const picked = [];
  const shuffled = shuffle(candidates, rng);

  // 贪心选 4 个两两“四邻域不相邻”的位置
  for (const [r, c] of shuffled) {
    if (picked.length >= 4) break;
    const adj = picked.some(
      ([pr, pc]) => Math.abs(pr - r) + Math.abs(pc - c) === 1
    );
    if (!adj) picked.push([r, c]);
  }

  // 随机取 4 个不同的初始假名
  const kanaPool = shuffle(INITIAL_KANA.split(''), rng).slice(0, 4);
  const initialCells = [];
  picked.forEach(([r, c], i) => {
    board[r][c] = kanaPool[i];
    initialCells.push({ r, c, kana: kanaPool[i] });
  });

  return { board, initialCells };
}

// ---------------------------------------------------------------------------
// 落子判定与计分
//
// 读取方向约定：横排 左→右，竖排 上→下。
// 落子后，对上下左右四个方向分别检查：把「新假名 + 该方向上已连成串的假名」
// 按读取方向拼成一个词；能组成名词则计分，否则该方向 -1。
// ---------------------------------------------------------------------------

const DIRECTIONS = {
  up: { dr: -1, dc: 0 },
  down: { dr: 1, dc: 0 },
  left: { dr: 0, dc: -1 },
  right: { dr: 0, dc: 1 },
};

/**
 * 计算在 (r,c) 落 kana 的结果（不修改棋盘）。
 * @param {string[][]} board 当前棋盘（8×8，null 或假名）
 * @param {number} r 行（0 起始）
 * @param {number} c 列（0 起始）
 * @param {string} kana 单个假名
 * @param {(word:string)=>boolean} isNoun 名词校验函数
 * @returns 详细结果对象
 */
export function evaluateMove(board, r, c, kana, isNoun) {
  const result = {
    valid: false,
    reason: null,
    r,
    c,
    kana,
    directions: [], // 每个方向的 { dir, word, valid, length }
    wordScore: 0,
    dirCount: 0,
    dirBonus: 0,
    penalty: 0,
    moveScore: 0,
    bonus: false,
  };

  if (!inBounds(r, c)) {
    result.reason = 'out_of_bounds';
    return result;
  }
  if (board[r][c] !== null) {
    result.reason = 'occupied';
    return result;
  }
  if (!PLACEABLE_SET.has(kana)) {
    result.reason = 'invalid_kana';
    return result;
  }

  for (const [dir, { dr, dc }] of Object.entries(DIRECTIONS)) {
    // 沿该方向收集已连成串的假名（不含新假名）
    let chain = [];
    let rr = r + dr;
    let cc = c + dc;
    while (inBounds(rr, cc) && board[rr][cc] !== null) {
      chain.push(board[rr][cc]);
      rr += dr;
      cc += dc;
    }

    if (chain.length === 0) {
      // 该方向没有相邻假名：不计词、不扣分
      continue;
    }

    // 按读取方向拼接：向左/向上收集的是逆序，需反转后把新假名放末尾；
    // 向右/向下直接新假名在前、串在后。
    let word;
    if (dr === -1 || dc === -1) {
      word = chain.slice().reverse().join('') + kana;
    } else {
      word = kana + chain.join('');
    }

    const valid = isNoun(word);
    result.directions.push({ dir, word, valid, length: word.length });
    if (valid) {
      result.wordScore += wordScore(word.length);
      result.dirCount += 1;
    } else {
      result.penalty += 1;
    }
  }

  result.dirBonus = directionBonus(result.dirCount);
  let moveScore = result.wordScore + result.dirBonus - result.penalty;
  result.bonus = isBonusCell(r, c);
  if (result.bonus) moveScore *= 2;
  result.moveScore = moveScore;

  // 必须至少在一个方向组成名词，且必须与已有假名相邻（dirCount≥1 蕴含相邻）
  if (result.dirCount === 0) {
    result.reason = 'no_word';
    result.valid = false;
    return result;
  }

  result.valid = true;
  return result;
}

/**
 * 在游戏状态上落子并推进回合（先调用 evaluateMove 判断合法性）。
 * @returns {object|null} 本次落子的结果，非法则返回 null
 */
export function applyMove(game, r, c, kana, isNoun) {
  const ev = evaluateMove(game.board, r, c, kana, isNoun);
  if (!ev.valid) return null;

  game.board[r][c] = kana;
  game.scores[game.currentPlayer] += ev.moveScore;
  game.consecutivePasses = 0;
  game.moveHistory.push({
    player: game.currentPlayer,
    r,
    c,
    kana,
    moveScore: ev.moveScore,
    words: ev.directions.filter((d) => d.valid).map((d) => d.word),
    invalidWords: ev.directions.filter((d) => !d.valid).map((d) => d.word),
    bonus: ev.bonus,
  });

  // 切换玩家
  game.currentPlayer = otherPlayer(game.currentPlayer);

  // 胜负 / 回合结束判断交给上层（isBoardFull、结束条件）
  return ev;
}

export function otherPlayer(p) {
  return p === 'p1' ? 'p2' : 'p1';
}

export function isBoardFull(board) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[r][c] === null) return false;
    }
  }
  return true;
}

// 判定胜负：返回 'p1' | 'p2' | 'draw' | null（null 表示未结束）
export function decideWinner(game) {
  if (!isBoardFull(game.board) && game.consecutivePasses < 2) return null;
  const s1 = game.scores.p1;
  const s2 = game.scores.p2;
  if (s1 === s2) return 'draw';
  return s1 > s2 ? 'p1' : 'p2';
}

export function createGame({ firstPlayer = 'p1' } = {}) {
  const { board, initialCells } = initializeBoard();
  return {
    size: SIZE,
    board,
    initialCells,
    bonusCells: BONUS_CELLS,
    scores: { p1: 0, p2: 0 },
    currentPlayer: firstPlayer,
    moveHistory: [],
    consecutivePasses: 0,
    status: 'playing', // waiting | playing | finished
    winner: null,
  };
}

// 检查某个玩家是否存在至少一步合法落子（用于“无子可落”判断 / 前端提示）
export function hasAnyMove(board, isNoun) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[r][c] !== null) continue;
      // 必须与已有假名相邻才可能成词
      let adjacent = false;
      for (const { dr, dc } of Object.values(DIRECTIONS)) {
        const rr = r + dr;
        const cc = c + dc;
        if (inBounds(rr, cc) && board[rr][cc] !== null) {
          adjacent = true;
          break;
        }
      }
      if (!adjacent) continue;
      for (const kana of PLACEABLE_KANA) {
        const ev = evaluateMove(board, r, c, kana, isNoun);
        if (ev.valid) return true;
      }
    }
  }
  return false;
}
