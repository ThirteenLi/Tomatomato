# 发布说明

## 可直接上传的文件夹

本项目的 `public/` 就是静态网站上传目录，不需要打包或构建。

- Netlify：进入项目的 Deploys（部署）页面，将整个 `public` 文件夹拖到手动部署区域。
- CloudBase：进入静态网站托管文件管理，将 `public` 内的全部文件及 `assets` 文件夹上传到网站根目录，保持目录结构。
- 上传后，网站根目录应直接有 `index.html`；不要在它外面再套一层 `tomatomato` 或 `public`。
- 单独静态上传只能运行单机版；房间联机需部署 Node.js 服务。

## 选择发布方式

联机版需要运行 Node.js 20+ 服务，由同一个站点提供页面和 `/api/` 接口。服务器、支持常驻 Node.js 的平台或容器托管均可；不需要数据库或 API 密钥。

腾讯云 CloudBase 的「静态网站托管」只能提供本地模式。要使用房间，需要另选支持常驻 Node.js / 容器和 SSE 长连接的服务，或使用云服务器。当前源码已包含房间后端，无需另外编写。

## 项目内容

```text
tomatomato/
├── package.json
├── server.mjs            # HTTP 页面、接口和 SSE 服务
├── rooms.mjs             # 房间、成员与主持人权限
├── README.md             # 功能与牌组配置
├── DEPLOY.md
├── public/
│   ├── index.html
│   ├── styles.css
│   ├── app.mjs
│   ├── game.mjs
│   ├── room-client.mjs
│   └── assets/
│       ├── favicon.svg
│       └── sprites.svg
└── test/
    ├── game.test.mjs
    └── rooms.test.mjs
```

## Node.js 发布

在项目目录运行。零第三方依赖，无需 `npm install` 或构建：

```sh
cd tomatomato
npm test
npm start
```

默认监听 `0.0.0.0:3000`。使用平台的进程管理或已有的进程管理工具常驻运行 `npm start`；将站点根路径代理到该服务。容器平台需将流量转发到 `PORT` 指定的端口，并开启长连接支持。

如果代理与 Node.js 部署在同一台服务器，可以仅监听本机：

```sh
HOST=127.0.0.1 PORT=3000 npm start
```

`PORT` 修改端口，`HOST` 修改监听地址。公网访问建议由托管平台或反向代理提供 HTTPS。

使用局域网测试时，保持默认监听地址，所有设备访问同一台电脑的 `http://局域网IP:3000/`。`localhost` 只代表当前设备。

## Nginx 示例

把下面的 `location` 放入已有域名的 HTTPS `server` 配置；证书使用现有部署方式配置。页面和接口必须经过同一域名访问：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 75s;
}
```

房间通过 HTTP 接收操作，通过 SSE 推送状态；无需 WebSocket Upgrade 配置。服务每 15 秒发送心跳，代理应关闭流缓冲、禁用接口缓存，并允许大于 15 秒的读取超时。健康检查地址为 `/api/health`。

## 房间保存与运行限制

- **当前使用单个 Node.js 实例**，房间保存在内存。不要启用多进程 cluster 或多个副本；多个实例之间不会共享房间。
- 服务重启或重新发布后，已有房间清空，需要重新创建。若未来需要重启后恢复或多实例扩容，应增加数据库与共享消息服务。
- 每个房间最多 6 人，包含 1 位游戏主持人。默认最多同时 1000 个房间。
- 连续 24 小时无牌局或人员操作的房间过期；主持人主动退出会立即解散房间。
- 同一标签页刷新可恢复身份，临时断网自动重连。关闭标签页后身份可能丢失，主持人应保留原标签页。
- 房间号和邀请链接仅供加入；房间身份凭证不包含在邀请链接中。所有修改操作都在服务端检查主持人权限。

## 仅发布静态本地版

将 `public/` 中的全部内容上传到静态托管，并作为网站根目录。不用启动 Node.js，但创建房间、加入房间和跨设备同步不可用；每个浏览器各自保存本地牌局。

服务器需将 `.mjs` 作为 `text/javascript` 或 `application/javascript` 返回，SVG 作为 `image/svg+xml` 返回。

资源和 API 使用 `/styles.css`、`/assets/…`、`/api/…` 等绝对路径，当前应发布到域名根路径，例如 `https://game.example.com/`。发布到 `/tomatomato/` 等子路径需要先调整路径。

## 发布后验收

1. 打开站点，用右上角「创建房间」，确认显示「游戏主持人」和 6 位房间号。
2. 另一台设备用同一站点加入，确认只能观看牌局及退出，无法改变牌局。
3. 主持人抽牌、投骰子、移除、洗牌，确认另一端同步。
4. 在「舌头热身区」切换方向，确认同步；抽到反向牌不自动变向。
5. 将牌堆抽空，确认移除牌自动洗回；一次抽多张跨过末尾仍会继续抽。
6. 刷新两个页面，确认身份与牌局恢复；玩家退出不影响房间，主持人退出解散房间。

牌组共 45 张，包含 POTATO 与反向牌。牌型和骰面配比为模拟配置，见 README。
