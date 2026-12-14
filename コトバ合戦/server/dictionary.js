// ============================================================================
// 词库模块：加载平假名名词词表，提供 O(1) 查词
// 优先加载 server/words/nouns.txt（可由 scripts/generate-words.mjs 生成完整版）；
// 若文件缺失，回退到下方内置基础词表。
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 内置兜底词表（极少量，仅防止文件缺失时崩溃）
const EMERGENCY_WORDS = [
  'ねこ', 'いぬ', 'やま', 'かわ', 'うみ', 'そら', 'はな', 'くさ', 'き', 'もり',
  'みず', 'ひ', 'つき', 'ほし', 'いえ', 'みち', 'まち', 'ひと', 'こども',
];

let nounSet = null;
let source = 'none';

export function loadDictionary(wordsFile = null) {
  const file = wordsFile || path.join(__dirname, 'words', 'nouns.txt');

  if (fs.existsSync(file)) {
    const data = fs.readFileSync(file, 'utf8');
    const set = new Set();
    for (const line of data.split(/\r?\n/)) {
      const raw = line.trim();
      if (!raw || raw.startsWith('#')) continue;
      // 每行第一个空白/逗号前的字段作为假名（允许附带词义注释）
      const kana = raw.split(/[\s,，\t]/)[0].trim();
      if (kana) set.add(kana);
    }
    nounSet = set;
    source = file;
  } else {
    nounSet = new Set(EMERGENCY_WORDS);
    source = 'emergency';
  }
  return nounSet;
}

export function isNoun(word) {
  if (!nounSet) loadDictionary();
  return nounSet.has(word);
}

export function dictionaryInfo() {
  if (!nounSet) loadDictionary();
  return { size: nounSet.size, source };
}
