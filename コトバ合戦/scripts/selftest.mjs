// ============================================================================
// 核心逻辑自测脚本（无需网络）
// 用法：node scripts/selftest.mjs
// 全部通过则退出码 0，任一失败退出码 1。
// ============================================================================

import {
  SIZE,
  initializeBoard,
  evaluateMove,
  applyMove,
  decideWinner,
  isBoardFull,
  emptyBoard,
  wordScore,
  directionBonus,
  BONUS_CELLS,
  INITIAL_KANA,
  isBonusCell,
  createGame,
} from '../server/game.js';

let passed = 0;
let failed = 0;

function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log('  ✓ ' + name);
  } else {
    failed++;
    console.log('  ✗ ' + name + (extra ? '   [' + extra + ']' : ''));
  }
}

function makeBoard(placements) {
  const b = emptyBoard();
  for (const [r, c, k] of placements) b[r][c] = k;
  return b;
}

function assertEval(name, board, r, c, kana, dict, expects) {
  const isNoun = (w) => dict.has(w);
  const ev = evaluateMove(board, r, c, kana, isNoun);
  for (const [k, v] of Object.entries(expects)) {
    const got = k === 'directions' ? JSON.stringify(ev.directions) : ev[k];
    const exp = k === 'directions' ? JSON.stringify(v) : v;
    check(`${name} · ${k}`, got === exp, `expect ${exp}, got ${got}`);
  }
}

console.log('== 斐波那契 ==');
check('fib(1)=1', wordScore(1) === 1);
check('fib(2)=1', wordScore(2) === 1);
check('fib(3)=2', wordScore(3) === 2);
check('fib(4)=3', wordScore(4) === 3);
check('fib(5)=5', wordScore(5) === 5);
check('fib(6)=8', wordScore(6) === 8);
check('fib(8)=21', wordScore(8) === 21);

console.log('== 多方向加分 ==');
check('2方向+1', directionBonus(2) === 1);
check('3方向+2', directionBonus(3) === 2);
check('4方向+5', directionBonus(4) === 5);
check('1方向0', directionBonus(1) === 0);
check('0方向0', directionBonus(0) === 0);

console.log('== 双倍格坐标 ==');
check('共 8 个双倍格', BONUS_CELLS.length === 8);
check('(1,3)→[0,2] 双倍', isBonusCell(0, 2) === true);
check('(2,6)→[1,5] 双倍', isBonusCell(1, 5) === true);
check('(3,8)→[2,7] 双倍', isBonusCell(2, 7) === true);
check('(6,7)→[5,6] 双倍', isBonusCell(5, 6) === true);
check('(8,6)→[7,5] 双倍', isBonusCell(7, 5) === true);
check('(7,3)→[6,2] 双倍', isBonusCell(6, 2) === true);
check('(6,1)→[5,0] 双倍', isBonusCell(5, 0) === true);
check('(3,2)→[2,1] 双倍', isBonusCell(2, 1) === true);
check('[0,0] 非双倍', isBonusCell(0, 0) === false);
check('双倍格均在棋盘内', BONUS_CELLS.every(([r, c]) => r >= 0 && r < SIZE && c >= 0 && c < SIZE));

console.log('== 开局 ==');
{
  const { board, initialCells } = initializeBoard();
  check('4 个初始假名', initialCells.length === 4);
  check('初始假名均为合法假名', initialCells.every((ic) => INITIAL_KANA.includes(ic.kana)));
  check('初始假名互不四邻域相邻', (() => {
    for (let i = 0; i < initialCells.length; i++) {
      for (let j = i + 1; j < initialCells.length; j++) {
        const a = initialCells[i];
        const b = initialCells[j];
        if (Math.abs(a.r - b.r) + Math.abs(a.c - b.c) === 1) return false;
      }
    }
    return true;
  })());
  check('初始假名不在双倍格', initialCells.every((ic) => !isBonusCell(ic.r, ic.c)));
  check('棋盘上对应位置已填入', initialCells.every((ic) => board[ic.r][ic.c] === ic.kana));
}

console.log('== 落子判定 ==');
// 向右组词：ねこ
assertEval('横排词', makeBoard([[0, 0, 'ね']]), 0, 1, 'こ', new Set(['ねこ']), {
  valid: true,
  dirCount: 1,
  wordScore: 1,
  penalty: 0,
  moveScore: 1,
  directions: [{ dir: 'left', word: 'ねこ', valid: true, length: 2 }],
});
// 向下组词：やま
assertEval('竖排词', makeBoard([[0, 1, 'や']]), 1, 1, 'ま', new Set(['やま']), {
  valid: true,
  dirCount: 1,
  moveScore: 1,
  directions: [{ dir: 'up', word: 'やま', valid: true, length: 2 }],
});
// 四方向成词（额外 +5）
assertEval(
  '四方向成词',
  makeBoard([[0, 1, 'や'], [2, 1, 'も'], [1, 0, 'い'], [1, 2, 'え']]),
  1, 1, 'ま',
  new Set(['やま', 'まも', 'いま', 'まえ']),
  { valid: true, dirCount: 4, wordScore: 4, dirBonus: 5, penalty: 0, moveScore: 9 }
);
// 一个成词 + 一个未成词方向（-1）
assertEval(
  '扣分方向',
  makeBoard([[0, 1, 'や'], [2, 1, 'ぞ']]),
  1, 1, 'ま',
  new Set(['やま']),
  { valid: true, dirCount: 1, wordScore: 1, dirBonus: 0, penalty: 1, moveScore: 0 }
);
// 双倍格 ×2
assertEval('双倍格', makeBoard([[0, 1, 'ね']]), 0, 2, 'こ', new Set(['ねこ']), {
  valid: true,
  bonus: true,
  moveScore: 2,
});
// 三个假名的词（fib(3)=2），且落点 [0,2] 恰为双倍格 → ×2
assertEval(
  '三假名词（双倍格）',
  makeBoard([[0, 0, 'さ'], [0, 1, 'か']]),
  0, 2, 'な',
  new Set(['さかな']),
  { valid: true, wordScore: 2, bonus: true, moveScore: 4, directions: [{ dir: 'left', word: 'さかな', valid: true, length: 3 }] }
);
// 长音「ー」参与组词：らーめん（fib(4)=3）
assertEval(
  '长音ー组词',
  makeBoard([[0, 0, 'ら'], [0, 1, 'ー'], [0, 2, 'め']]),
  0, 3, 'ん',
  new Set(['らーめん']),
  { valid: true, wordScore: 3, moveScore: 3, directions: [{ dir: 'left', word: 'らーめん', valid: true, length: 4 }] }
);
// 非法：孤立落子
assertEval('孤立落子', emptyBoard(), 0, 0, 'あ', new Set(), { valid: false, reason: 'no_word' });
// 非法：占用
assertEval('占用格', makeBoard([[0, 0, 'ね']]), 0, 0, 'こ', new Set(['ねこ']), { valid: false, reason: 'occupied' });
// 非法：非假名
assertEval('非法字符', emptyBoard(), 0, 0, 'a', new Set(), { valid: false, reason: 'invalid_kana' });

console.log('== 胜负 ==');
{
  const g = createGame();
  g.scores = { p1: 10, p2: 5 };
  g.consecutivePasses = 2;
  check('连续跳过判 p1 胜', decideWinner(g) === 'p1');
  g.scores = { p1: 5, p2: 5 };
  check('同分平局', decideWinner(g) === 'draw');
  g.scores = { p1: 3, p2: 9 };
  check('p2 胜', decideWinner(g) === 'p2');
  g.consecutivePasses = 0;
  check('未结束返回 null', decideWinner(g) === null);
}

console.log('== applyMove 回合推进 ==');
{
  const g = createGame();
  const before = g.currentPlayer;
  const b = makeBoard([]);
  b[0][0] = 'ね';
  g.board = b;
  g.currentPlayer = 'p1';
  const ev = applyMove(g, 0, 1, 'こ', (w) => w === 'ねこ');
  check('applyMove 返回有效结果', ev && ev.valid === true);
  check('分数累加', g.scores.p1 === 1);
  check('回合切换', g.currentPlayer === (before === 'p1' ? 'p2' : 'p1'));
  check('棋盘写入', g.board[0][1] === 'こ');
}

console.log('');
console.log('----------------------------------------');
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('----------------------------------------');
process.exit(failed > 0 ? 1 : 0);
