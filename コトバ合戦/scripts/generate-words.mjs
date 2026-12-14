// ============================================================================
// 词库生成脚本：下载 JMdict（EDRDG 日语词典）并提取“平假名名词”写入 nouns.txt
// 用法：node scripts/generate-words.mjs
// 说明：覆盖 server/words/nouns.txt；生成后重启服务器生效。
// ============================================================================

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, '..', 'server', 'words', 'nouns.txt');
const GZ_FILE = path.join(__dirname, '..', 'JMdict_e.gz');

const SOURCES = [
  'http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz',
  'http://ftp.monash.edu.au/pub/nihongo/JMdict_e.gz',
];

const BASIC = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわん';
const DAKUTEN = 'がぎぐげござじずぜぞだぢづでどばびぶべぼ';
const HANDAKUTEN = 'ぱぴぷぺぽ';
const SMALL = 'ぁぃぅぇぉゃゅょっ';
const ALLOWED = new Set((BASIC + DAKUTEN + HANDAKUTEN + SMALL + 'ー').split(''));

function download(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'kanadoku/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        download(new URL(res.headers.location, url).href).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      const expected = parseInt(res.headers['content-length'] || '0', 10);
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        chunks.push(c);
        total += c.length;
        process.stdout.write(`\r  已下载 ${(total / 1024 / 1024).toFixed(1)} MB`);
      });
      res.on('end', () => {
        process.stdout.write('\n');
        if (expected && total !== expected) {
          reject(new Error(`下载不完整（${(total / 1048576).toFixed(1)} MB / ${(expected / 1048576).toFixed(1)} MB）`));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('下载超时（30 秒无数据）')));
  });
}

function toHiragana(s) {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp === 0x30fc) out += ch;
    else if (cp >= 0x30a1 && cp <= 0x30f6) out += String.fromCodePoint(cp - 0x60);
    else if (cp >= 0x3041 && cp <= 0x3096) out += ch;
    else return null;
  }
  return out;
}

function isValidKana(w) {
  if (!w || w.length < 2) return false;
  for (const ch of w) if (!ALLOWED.has(ch)) return false;
  return true;
}

// JMdict 的 <pos> 内容是实体引用（如 &n; 名词、&vs; サ変名詞、&unc; 未分类）
const NOUN_POS = new Set(['n', 'n-adv', 'n-pref', 'n-suf', 'n-t', 'vs', 'vs-i', 'vs-s', 'vs-c', 'adj-no']);

function isNounSense(pos) {
  const entities = [...pos.matchAll(/&([a-z0-9-]+);/g)].map((m) => m[1]);
  if (entities.length > 0) {
    return entities.some((name) => NOUN_POS.has(name));
  }
  // 兜底：若某版本直接写全称 "noun ..."
  return /noun/.test(pos) && !/proper noun/.test(pos) && !/adjectival noun/.test(pos) && !/pronoun/.test(pos);
}

let debugCount = 0;
function processEntry(xml, out) {
  const pos = [...xml.matchAll(/<pos>([^<]*)<\/pos>/g)].map((m) => m[1]);
  const rebs = [...xml.matchAll(/<reb>([^<]*)<\/reb>/g)].map((m) => m[1]);

  if (debugCount < 3) {
    debugCount++;
    console.log(`\n===== 词条 #${debugCount} 原始内容（前 500 字符）=====`);
    console.log(xml.slice(0, 500));
    console.log('----- pos 匹配结果 -----');
    console.log(pos.length ? pos : '（无匹配）');
    console.log('----- reb 匹配结果（前 5 个）-----');
    console.log(rebs.length ? rebs.slice(0, 5) : '（无匹配）');
  }

  if (!pos.some(isNounSense)) return;
  for (const reb of rebs) {
    const h = toHiragana(reb);
    if (isValidKana(h)) out.add(h);
  }
}

async function main() {
  console.log('开始生成词库…');

  let gz = null;
  let usedUrl = null;

  // 复用本地已下载的 gz，避免重复下载
  if (fs.existsSync(GZ_FILE) && fs.statSync(GZ_FILE).size > 1000000) {
    gz = fs.readFileSync(GZ_FILE);
    usedUrl = '本地缓存 ' + GZ_FILE;
    console.log('使用本地缓存：' + GZ_FILE);
  } else {
    for (const url of SOURCES) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          console.log(`下载：${url}（第 ${attempt} 次尝试）`);
          gz = await download(url);
          usedUrl = url;
          break;
        } catch (e) {
          console.log('  失败：' + e.message);
          if (attempt < 3) {
            console.log('  2 秒后重试…');
            await new Promise((r) => setTimeout(r, 2000));
          }
        }
      }
      if (gz) break;
    }
    if (!gz) {
      console.error('所有下载源均失败，请检查网络后重试。');
      process.exit(1);
    }
    fs.writeFileSync(GZ_FILE, gz);
    console.log('已缓存到 ' + GZ_FILE);
  }

  console.log('解压中…');
  let xml;
  try {
    xml = gunzipSync(gz).toString('utf8');
  } catch (e) {
    console.error('解压失败：' + e.message);
    process.exit(1);
  }
  console.log(`解压完成，XML 约 ${(xml.length / 1024 / 1024).toFixed(1)} MB。`);
  console.log('===== XML 开头（前 400 字符）=====');
  console.log(xml.slice(0, 400));
  console.log('==================================');

  const words = new Set();
  let entries = 0;
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = entryRe.exec(xml)) !== null) {
    processEntry(m[1], words);
    entries++;
    if (entries % 50000 === 0) {
      process.stdout.write(`\r  已解析 ${entries} 词条，当前名词 ${words.size} 个`);
    }
  }
  process.stdout.write('\n');

  const sorted = [...words].sort();
  if (sorted.length < 1000) {
    console.error(`\n[错误] 提取到的名词过少（${sorted.length} 个），疑似解析失败，未覆盖原词表。`);
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, sorted.join('\n') + '\n', 'utf8');

  console.log('==============================================');
  console.log('完成！');
  console.log('  数据源：' + usedUrl);
  console.log('  解析词条：' + entries);
  console.log('  有效平假名名词：' + sorted.length);
  console.log('  已写入：' + OUT_FILE);
  console.log('请重启服务器（node server/index.js）以生效。');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
