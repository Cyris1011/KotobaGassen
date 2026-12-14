# かなどく（Kanadoku）

8×8 棋盘上的日语假名组词在线对战游戏。两名玩家轮流在已有假名的相邻格子填入平假名，组成名词得分，先填满棋盘（或双方连续跳过）时分数高者获胜。

## 快速开始（零依赖，无需 npm install）

需要 Node.js 18 及以上版本（Windows 也可直接双击 `start.bat`）。

```bash
node server/index.js
```

然后在浏览器打开 <http://localhost:3000>。两台设备在线对战：一台点「创建房间」得到房间号，另一台输入房间号「加入」即可。

> 端口可通过环境变量修改：`PORT=8080 node server/index.js`（Windows PowerShell：`$env:PORT=8080; node server/index.js`）。

## 规则

1. **开局**：8×8 棋盘，在 4 个互不相邻、且非双倍格的位置随机放 4 个平假名（不带浊点、不带小假名，不含「を」）。
2. **落子**：轮到的一方选择一个平假名，填入**与已有假名上下左右相邻**的空格。
   - 新假名与每个方向上已连成串的假名，按「横排左→右、竖排上→下」拼成词语；仅限**名词**。
   - **必须至少一个方向组成名词**才能落子；无法成词的方向每个 -1 分。
   - 片假名词汇也可，按平假名显示，长音「ー」保留（如「ラーメン」→「らーめん」）。
3. **计分**：
   - 组成 n 个假名的词，得分为斐波那契数列第 n 项（2→1、3→2、4→3、5→5、6→8 …）。
   - 多个方向成词额外加分：2 方向 +1、3 方向 +2、4 方向 +5。
   - 落子落在 ⭐ 双倍格，本手得分翻倍。
4. **双倍格**：`(1,3)(2,6)(3,8)(6,7)(8,6)(7,3)(6,1)(3,2)`（行,列，左上为 (1,1)），开局假名不会出现在这些格子。
5. **胜负**：所有格子填满时结束，得分高者获胜；双方连续两次跳过也会提前结束。掉线 90 秒判负。

## 完整词库（推荐）

内置词表为手写基础词表（约 400 词），仅用于开箱即玩。建议生成完整词库（JMdict，约 5 万+ 名词）：

```bash
node scripts/generate-words.mjs
```

脚本会下载 JMdict（EDRDG 日语词典），提取所有名词读音并转为平假名，覆盖 `server/words/nouns.txt`。生成后重启服务器生效。

## 目录结构

```
かなどく/
├── server/
│   ├── index.js          # 服务器：静态托管 + REST API + WebSocket 推送 + 房间管理
│   ├── game.js           # 游戏引擎（棋盘、落子判定、计分）
│   ├── dictionary.js     # 词库加载与查词
│   └── words/nouns.txt   # 平假名名词词表
├── public/
│   ├── index.html        # 前端页面
│   ├── style.css         # 样式
│   └── app.js            # 前端逻辑（轮询 + WebSocket 刷新）
├── scripts/
│   └── generate-words.mjs # 词库生成脚本
└── package.json
```

## 技术说明

- **零依赖**：仅用 Node 内置模块（`http`、`crypto`、`zlib` 等），无需 `npm install`。
- **实时同步**：WebSocket 推送「有更新」信号，前端立即拉取；同时 1.5 秒轮询兜底，任意一端异常都不影响游戏。
- **服务端权威**：落子合法性、计分、胜负全部在服务端判定，前端只负责展示。
- **重连**：昵称与玩家 ID 存在浏览器本地，刷新页面后自动回到房间。

## 部署到公网（一键网址）

项目为零依赖 Node 服务，已配好 `render.yaml`、`Dockerfile`、`.node-version`。只需把代码上传到 GitHub，再连到免费托管平台即可得到一个公网网址。

### 方式一：Render（免费，已配 render.yaml 一键部署）

1. 把本项目上传到 GitHub（新建仓库并推送代码）。
2. 打开 [render.com](https://render.com)，用 GitHub 账号登录。
3. 「New +」→「Blueprint」→ 选择你的仓库。
4. Render 读取仓库里的 `render.yaml` 自动创建并部署。
5. 完成后得到 `https://<服务名>.onrender.com` 网址，发给朋友即可对战。

> 免费版空闲约 15 分钟后休眠，首次访问需等几十秒“唤醒”。

### 方式二：Railway（更流畅）

1. 同样先把项目推送到 GitHub。
2. 打开 [railway.app](https://railway.app)，用 GitHub 登录。
3. 「New Project」→「Deploy from GitHub repo」→ 选择仓库。
4. Railway 自动识别 Node（读 package.json），自动部署。
5. 得到 `https://<服务名>.up.railway.app` 网址。

> Railway 提供一定免费试用额度，体验更流畅、基本不冷启动。

### 方式三：云服务器 / Docker

```bash
docker build -t kanadoku .
docker run -p 3000:3000 kanadoku
```

### 注意事项

- 对局房间保存在**内存**里，实例重启/休眠会清空进行中的对局（免费托管的正常现象）；需要 24 小时稳定在线请用云服务器或付费实例。
- 无账号系统：任何人拿到房间号即可加入，适合好友之间分享房间号对战。
- 部署后即使 WebSocket 提示异常也不用担心——本游戏 WebSocket 只是“刷新信号”，断开会自动退回 1.5 秒轮询，不影响对战。
