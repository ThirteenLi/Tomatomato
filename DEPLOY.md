# 静态联机版发布说明

## 上传目录

直接上传本项目的 `public/`。不需要服务器、数据库、API 密钥或在线构建，已包含固定版本的 Trystero 浏览器包。

- Netlify：进入现有项目 Deploys，将整个 `public` 文件夹拖入手动部署区，可保留原网址。
- Cloudflare Pages / 其他静态托管：将 `public` 设为发布目录，无需构建命令。
- 上传后，网站根目录应直接包含 `index.html`、`styles.css`、三个 `.mjs` 文件、`assets/`、`vendor/` 和 `_headers`。
- `vendor/trystero.mjs` 和 `vendor/LICENSES.txt` 必须一起上传。`_headers` 供 Netlify / Cloudflare Pages 设置响应头。
- 使用平台提供的 HTTPS 网址即可，无需购买域名。房间实时通信发生在浏览器之间。

## 连接方式

1. 房主打开网站，点击「创建房间」。当前本地牌局会带入房间。
2. 点击「复制邀请链接」，发给朋友。朋友打开后填写昵称并加入。
3. 也可以在「加入房间」里粘贴邀请链接或完整房间码，例如 `123456~<房主身份标识>`。顶部 6 位数字只用来辨认房间。
4. 房主负责抽牌、骰子、移除、方向、撤销等操作，玩家同步观看。最多 6 人。

房主需要一直保留游戏页面；同一标签页刷新可恢复牌局和身份。临时断网后自动重新发现连接，房主主动退出会结束房间。本地模式存档独立保留。

## 网络要求

- HTTPS 或本机 `http://localhost` / `http://127.0.0.1`，浏览器需支持 WebRTC 和 Web Crypto。
- 页面通过公共 Nostr WebSocket 信令发现彼此，STUN 协助直连；无需自建信令服务。部分网络可能无法访问公共信令，或 NAT 无法直连。
- 当前没有 TURN 兜底；两地家庭网络仍需实测。加入等待 25 秒后未收到牌局会提示失败，可重试或切换网络。
- 托管若自行设置 CSP，至少允许 `script-src 'self'` 和 `connect-src 'self' wss:`。不要沿用旧版只允许同源连接的策略。
- 保持 `.mjs` 的 JavaScript MIME 类型和 SVG 的 `image/svg+xml` 类型。

## 本地预览与更新依赖

Node.js 22+：

```sh
npm start
```

打开 http://localhost:3000，在同一浏览器新开另一个标签页，用邀请链接加入即可测试。普通局域网 HTTP 不能代替安全上下文；手机跨设备测试请用已部署的 HTTPS 网站。

资源使用相对路径，也支持部署在 `/Tomatomato/` 等子目录。

已包含打包资源，直接预览无需安装依赖。更新库时运行：

```sh
npm ci
npm run build:vendor
npm test
```

构建使用固定版本的 Trystero 与 esbuild，将所有运行依赖打包到 `public/vendor/trystero.mjs`，运行时不从 CDN 下载。开源许可证见 `public/vendor/LICENSES.txt`。旧版 HTTP / SSE 房间服务已移除。

## 发布后验收

1. 两台设备分别打开 HTTPS 站点，房主创建房间，另一端通过邀请链接加入。
2. 确认玩家只能观看，不能抽牌、投骰子、移除或更改方向。
3. 房主抽牌、骰子、移除、撤销、洗牌和方向切换，确认所有人看到相同状态。
4. 第三页后加入，确认立即同步当前桌面，而不是新的空牌局。
5. 分别刷新房主和玩家页面，确认身份、牌堆和当前牌局恢复，之后的新操作仍同步。
6. 玩家退出不影响房间；房主主动退出后，在线玩家回到本地牌局。

2026-12-03 已通过 Chrome 将新版 `public/` 发布到原站点：https://magenta-sundae-3b4fbd.netlify.app/ 。后续更新仍上传到同一项目即可保留网址。
