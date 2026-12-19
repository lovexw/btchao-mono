# depth.btchao.com — BTC 现货挂单深度

Binance BTC/USDT 与 Coinbase BTC/USD 的小时挂单分布：分色挂单图、买卖强弱指数、
1 / 4 / 24 小时增减、盘口拆解、大额挂单记录与历史统计。

## 来源与署名

本分站代码、图表与界面来自 [nisen0808-web/btc-spot-depth](https://github.com/nisen0808-web/btc-spot-depth)（作者 @PhyrexNi），
并入 btchao-mono 时保留原署名与图表水印。上游仓库未附 LICENSE 文件，并入与再发布以作者授权为准；
若作者提出异议，下掉 `sites/depth` 即可（不影响其他分站）。

挂单数据为 Glassnode 现货订单簿的小时加权平均，由上游以 `scripts/update.py` 离线生成并公开存档；
本分站只是展示已发布的存档，不抓行情、不接第三方实时接口。

## 相对上游的改动

| 改动 | 原因 |
|---|---|
| 删除 GitHub 留言区（`js/comments.js`、`styles/comments.css`、`index.html` 的 `#comments` 段与页头入口） | 原留言写进作者仓库的 issue #1，不适用于 btchao 分站 |
| 删除 `js/data.js` 的 `nextHours` 与 onrender 增量拉取；`js/main.js` 的同步只重读本地 `data/manifest.json` | 去掉对作者自建服务的依赖，页面只读本仓库存档 |
| CSP 收紧为 `connect-src 'self'`、`img-src 'self' https://tc.xiaowuleyi.com`，`style-src` 放开 `'unsafe-inline'` | 只留同源数据；放行统一页脚注入的样式与赞助二维码 |
| 接入统一页脚 `btc-shared/footer.js`（`data-name` / `data-meta` 标明数据与作者出处）、favicon 用 `_template/favicon.svg` | btchao 分站规范 |
| 删除 `tests/archive.test.js` 中针对 `nextHours` 的用例 | 对应功能已移除 |

其余页面结构、样式、图表逻辑、`data/` 存档、`scripts/update.py`、`tests/` 与上游一致。

## 数据更新

上游维护者把双所小时快照（`snapshot.json`）放在仓库外，追加方式不变：

```bash
cd sites/depth
python3 -B scripts/update.py ../snapshot.json   # 仅追加新小时，重写 data/manifest.json
git status --short -- data
```

当前 merged 进来的是截至 2026-12-20 的上游公开存档（约 14 天，12 MB，每天约 0.95 MB）。
体积按线性增长，一年约 340 MB；到 50 MB 左右建议把 `data/` 拆到单独仓库或改按分支/发布页存放。

## 本地预览与测试

```bash
cd sites/depth && python3 -m http.server 8000 --bind 127.0.0.1   # http://localhost:8000/
python3 -B -m unittest discover -s tests
node --test tests/archive.test.js tests/book-model.test.js tests/wall-history.test.js
```
