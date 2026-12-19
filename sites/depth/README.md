# depth.btchao.com — BTC 现货挂单深度

一页看清现货盘口：**首屏先给结论**（强弱指数、最大买单墙 / 卖单墙、24 小时涨跌），
再往下是 Binance + Coinbase 的小时挂单热图、区间统计、买卖盘强弱与挂单变化；
另附 **多所盘口快照**（Binance / OKX 欧易 / Kraken / Bitget / Bybit / Coinbase 中本次能取到的交易所）。

## 来源与署名

页面、图表与 Glassnode 小时存档来自 [nisen0808-web/btc-spot-depth](https://github.com/nisen0808-web/btc-spot-depth)（作者 @PhyrexNi），
并入 btchao-mono 时保留原署名与图表水印。上游仓库未附 LICENSE 文件，并入与再发布以作者授权为准；
若作者提出异议，下掉 `sites/depth` 即可（不影响其他分站）。

## 页面结构（2026-12-20 改版）

| 区块 | 内容 |
|---|---|
| 盘口速览 `js/summary.js` | 所选小时一句话结论：买 / 卖盘占优程度、强弱指数 0–100、较 4h / 24h 变化、最大买墙 / 卖墙（500 美元档，两所合计）、Binance 收盘与 24h 涨跌 |
| 多所盘口快照 `js/multi.js` | 读同源 `data/multi/latest.json`：各所中间价 ±0.05% 内的买 / 卖盘金额、买盘占比、最大单档墙（±2%）、盘口覆盖范围；数据每小时由 GitHub Actions 更新 |
| 小时挂单分布 | 原 `chart` 主图（Glassnode 小时加权存档，Binance + Coinbase），保留选档、区间联动、PNG 保存 |
| 区间挂单统计 | 原顶部两栏区间面板，移到图下方并按「自选价格区间看挂单」重排 |
| 买卖盘强弱与挂单变化 | 原 `book-lens` / `wall-history` 模块，保留全部功能 |
| 统一页脚 | `btc-shared/footer.js`，`data-meta` 标注 Glassnode 数据与原作者 |

样式覆盖集中在 `styles/theme.css`（纸白 / 近黑 / 品牌橙，卡片化与移动端适配），不改原图表绘制逻辑。
`js/dashboard.js` 仅在 `show()` 末尾派发 `depth:hour` 事件，供速览模块随所选小时联动。

## 相对上游的改动

| 改动 | 原因 |
|---|---|
| 删除 GitHub 留言区（`js/comments.js`、`styles/comments.css`、`index.html` 的 `#comments` 段与页头入口） | 原留言写进作者仓库的 issue #1，不适用于 btchao 分站 |
| 删除 `js/data.js` 的 `nextHours` 与 onrender 增量拉取；`js/main.js` 的同步只重读本地 `data/manifest.json` | 去掉对作者自建服务的依赖，页面只读本仓库存档 |
| CSP 收紧为 `connect-src 'self'`、`img-src 'self' https://tc.xiaowuleyi.com`，`style-src` 放开 `'unsafe-inline'` | 只留同源数据；放行统一页脚注入的样式与赞助二维码 |
| 接入统一页脚、favicon，新增速览 / 多所快照模块与 `theme.css` | btchao 分站规范与阅读体验 |
| 删除 `tests/archive.test.js` 中针对 `nextHours` 的用例 | 对应功能已移除 |

其余图表逻辑、`data/` 存档、`scripts/update.py`、`tests/` 与上游一致。

## 数据源与更新

### 1. Glassnode 小时存档（`data/hours/`）

上游维护者把双所小时快照（`snapshot.json`）放在仓库外，追加方式不变：

```bash
cd sites/depth
python3 -B scripts/update.py ../snapshot.json   # 仅追加新小时，重写 data/manifest.json
git status --short -- data
```

当前存档约 14 天、12 MB（每天约 0.95 MB，一年约 340 MB）；到 50 MB 左右建议把 `data/` 拆到单独仓库或裁剪窗口。

### 2. 多所盘口快照（`data/multi/latest.json`）

- 采集脚本：`scripts/collect_multi.py`（纯标准库，无需 API Key），直读各所公开现货订单簿；
- 定时任务：`.github/workflows/update-depth.yml`，UTC 每小时第 7 分钟运行并提交快照，甲骨文 2 分钟内拉取上线；
- 已接入：Binance（`data-api.binance.vision`）、OKX 欧易、Bitget、Kraken、Coinbase、Bybit；某所临时不可用会记入 `skipped` 并自动跳过，页面不展示该所；
- 指标口径：中间价 ±0.05%（约 ±$24）为核心对比窗口（各所公开接口均完整覆盖），`025` / `100` 窗口（±0.25% / ±1%）一并入库备用；最大单档墙取 ±2% 内单一价位名义金额；
- 已知限制：OKX 接口最多 400 档（约 ±0.3%）、Bitget 150 档（约 ±0.1%），Kraken / Binance 可覆盖 ±2% 以上；USDT 与 USD 按 1:1 估算；
- 页面不直连交易所：浏览器只读同源快照文件，国内网络也能完整加载。

## 本地预览与测试

```bash
cd sites/depth && python3 -m http.server 8000 --bind 127.0.0.1   # http://localhost:8000/
python3 -B -m unittest discover -s tests
node --test tests/archive.test.js tests/book-model.test.js tests/wall-history.test.js
```
