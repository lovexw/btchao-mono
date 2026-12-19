# ChartDesk 看盘台（chart.btchao.com）

btchao.com 在线行情图表与划线工具，融合自 [0xh0ll0w/ChartDesk](https://github.com/0xh0ll0w/ChartDesk)（上游版本 2.1.0，`edition.txt = guest`）。
保留上游的图表与功能，适配为可公开访问的在线站：免注册、免安装，个人自选/画线/组合/笔记只保存在各自浏览器的 localStorage。

> ChartDesk 是独立项目，与 TradingView、Yahoo、Coinbase、FRED 均无隶属或背书关系；本仓库的修改版按上游 **AGPL-3.0** 许可发布（`LICENSE.txt`），修改后的源码即本目录（公开仓库 `lovexw/btchao-mono`）。图表库为 TradingView Lightweight Charts™ 5.3.0（Apache-2.0，见 `THIRD-PARTY.txt`）。

## 功能速览

- 29 种技术指标、18 种划线工具（趋势线、水平线、斐波那契、矩形、做多/做空仓位等）、四图联动、布局保存、200 条条件提醒、自选/选股/组合/财报/期权/宏观/新闻/日历/风险分析/交易笔记。
- 数据：Yahoo Finance 免费接口（部分交易所延迟 15 分钟）、Coinbase 公共 WebSocket（加密交易对逐笔）、FRED（宏观）。
- 默认视图 **BTC-USD 日线**，默认自选为比特币相关标的（BTC-USD、ETH-USD、SOL-USD、IBIT、MSTR、COIN、QQQ、SPY、GLD、^TNX）。
- 行情数据经本站后端 `/api/*`（同源），不依赖第三方跨域接口。

## 目录与架构

```
index.html            首屏；新增 CSP meta、btchao 入口/页脚弹层、btchao.css/js
css/ js/ vendor/      上游前端（ES modules，无构建）
icons/ manifest       应用图标与 PWA manifest（根目录 favicon.svg 用 btchao 模板）
server/ start-server.py  上游 Python 标准库服务：/api/* 与 /yahoo/*（Yahoo cookie+crumb、缓存、FRED）
btc-shared/           统一页脚（scripts/sync-shared.sh 从 shared/ 同步，勿手改）
edition.txt           guest（上游访客版：通用默认配置）
deploy 侧：
  deploy/chart-api/docker-compose.yml   python:3.12-alpine 跑 start-server.py --port 8802
  deploy/sites.json 的 chart.api（dict）  nginx 只反代 /api/ /yahoo/，其余私有路由 404
```

请求链路：`浏览器 → Cloudflare → OpenResty（/www/btchao/chart 静态）→ 127.0.0.1:8802 ChartDesk API → Yahoo / FRED`。
服务端只监听回环；`/api/userdata`、`/api/keys`、`/api/desktop-shortcut`、`/api/shutdown`、`/api/access` 由 nginx 返回 404，前端据此进入 **localOnly** 模式（数据仅存 `localStorage`），因此公共部署下访客数据互不可见、也不存在服务端写入。

## 相对上游的改动（更新上游时逐项对照）

1. `index.html`：中文标题/描述、CSP meta、btchao favicon、`css/btchao.css`、状态栏 `₿ btchao` 按钮、`#btcWrap` 页脚弹层、`btc-shared/footer.js` 与 `js/btchao.js`。
2. `js/state.js`、`js/userdata.js`：默认标的 SPY → BTC-USD。
3. `js/welcome-model.js`、`js/welcome.js`：默认自选 `GUEST_WATCH` 换成比特币相关 10 个标的；欢迎引导改为两步中文（说明在线版 + 上手指引），去掉「可选密钥」「桌面应用」步骤。
4. `js/settings.js`：About 增加 btchao 在线版说明与源码/上游链接，隐藏桌面应用行；不注册 `Keys & connections` 分区（对应接口已屏蔽）。
5. `js/stop.js`：不注册「Stop ChartDesk」（共享部署不提供关机）。
6. `manifest.webmanifest`：中文名称与描述。
7. 新增 `css/btchao.css`、`js/btchao.js`、`favicon.svg`、`btc-shared/`；`css/btchao.css` 同时隐藏 `#desktopBtn`（在线版不提供桌面快捷方式/本地安装说明）。
8. **界面全量中文化**：`js/*.js`（约 110 个文件）、`index.html`、`offline.html` 中所有界面文案（按钮、提示、对话框、空状态、错误提示、设置分区、命令面板、帮助浮层、提醒/交易表单、数据与备份/服务状态等）均改为简体中文；`js/format.js` 的 `fmtDay` 改用 `zh-CN`（日期显示为「2026年12月19日」），`js/alerts.js`、`js/notes-model.js`、`js/explorer.js` 的本地时间显示同步改用 `zh-CN`。保留不译的仅：标的代码与公司/ETF 名称、指标缩写（SMA/RSI/MACD 等）、TradingView Lightweight Charts™ 及 ChartDesk/btchao 品牌名、`YTD/Max` 等数据键、键盘按键名（Enter/Esc/Ctrl 等）与 JSON/CSV/TSV 等技术名词。

## 本地预览

```bash
# 1) 启动上游 API（本地任意 python3.9+；本机是 3.13 即可）
python3 start-server.py --port 8802 --userdata /tmp/chartdesk-userdata
# 2) 需要模拟生产（静态 + 反代 + 私有路由 404）时，用 nginx 或临时代理把 /api/ /yahoo/ 转到 8802
#    注意服务端会校验 Host 必须是 127.0.0.1:8802，并会拒绝缺失/错误 Host 的请求
```

生产环境由 `deploy/sync.py` 在发布 `sites/chart` 时自动拉起/重建 `deploy/chart-api` 容器（host 网络、只读根文件系统、tmpfs `/tmp`）。

## 已知限制

- 在线版不提供服务端保存（多设备同步）、Telegram 提醒与「Stop/桌面应用」；提醒只在本标签页打开时运行。
- 行情来自 Yahoo 非官方免费接口，可能延迟或短时不可用；站点内 pill 会显示 LIVE / DELAYED / CLOSED / STALE / OFFLINE。
- 宏观 FRED 使用公开 CSV 通道，不需要密钥。
