# depth.btchao.com — BTC 现货挂单深度（六所 10 分钟）

六家交易所 BTC 现货订单簿的 10 分钟挂单均值：分价热力图、买卖盘强弱指数、区间挂单统计与走势、
盘口拆解（±0.5% / 1% / 2% / 5%）、大额挂单记录、强弱与分档增减排行、统一 PNG 导出。

- 交易所：Binance、OKX、Bybit、Upbit（BTC/USDT 与 BTC/USD）与 Coinbase、Kraken（BTC/USD）
- 每段 10 分钟，500 美元一档，最长回看 7 天（1008 段）；时间为 GMT+8
- 指北：`50` 为买卖均衡；强弱指数是买单金额占买卖挂单合计的百分比，不代表上涨概率

## 来源与署名

页面、图表与统计口径来自 [nisen0808-web/btc-spot-depth](https://github.com/nisen0808-web/btc-spot-depth)
（作者 @PhyrexNi，2026-12-20 的六所 10 分钟版）。并入时保留原署名、图表水印与统计口径；
上游仓库未附 LICENSE 文件，再发布以作者授权为准，若作者提出异议，下掉 `sites/depth` 即可（不影响其他分站）。

## 数据链路（不复用上游的公共接口）

上游公开版把六所分钟级订单簿聚合在作者自己的云端（onrender），只对 GitHub Pages 源开放 CORS，
国内直连也慢（实测首包 7s）。本分站改成自己托管数据：

```
六所订单簿 ──作者云端 /public-ten/latest──▶ 甲骨文 deploy/depth-ten/mirror.py（每 30 秒）
                                                ├─▶ 发布目录 depth/ten/latest.json  → https://depth.btchao.com/ten/latest.json
                                                ├─▶ /opt/btchao-state/depth-ten/tail.json（本地副本，发布目录被清时自动恢复）
                                                ├─▶ /opt/btchao-state/depth-ten/meta.json（上次最新段）
                                                └─▶ /opt/btchao-state/depth-ten/archive/rows-YYYY-MM.jsonl（按 GMT+8 月份归档，留作 7 天窗口以外的历史）
```

- 镜像脚本只做结构校验与窗口合并（`?after=` 增量、缺段补 `n=0` 空行、保留最近 1008 段、原子写盘），
  不改上游任何数值口径；上游不可用时保留上一份数据并返回非零，journal 里可见 `btchao-depth-mirror`。
- 浏览器只请求同源 `/ten/latest.json`（`js/data.js` 的 `ENDPOINT`），CSP 为 `connect-src 'self'`，
  页面不直连任何第三方，也不依赖 GitHub。
- 发布时 `sync.py` 依据 `deploy/sites.json` 的 `"keep": ["/ten/"]` 保护该目录不被 rsync 覆盖或 `--delete` 清掉。
- 首次安装镜像定时器见 `deploy/README.md`（`deploy/install.sh` 已包含两个 systemd 单元）。

## 相对上游的改动

| 改动 | 原因 |
|---|---|
| `js/data.js`：`ENDPOINT` 改为同源 `/ten/latest.json` | 上游云端不允许跨域，且国内直连慢；改由甲骨文镜像 |
| 删除 GitHub 留言区（`js/comments.js`、`styles/comments.css`、`index.html` 的 `#comments` 段与页头入口） | 原留言写进作者仓库的 issue #1，不适用于 btchao 分站 |
| 新增 `js/summary.js`（首屏「盘口速览」卡） | 一眼看清当前时段的结论：强弱分档与多空差、较 10 分钟 / 1 / 4 / 24 小时前的变化、最大买墙卖墙、六所中间价与 24h 涨跌、各所强弱；随所选时段联动（`dashboard.js` 的 `show()` 派发 `depth:slot`） |
| 新增 `styles/theme.css` | btchao 纸白 / 近黑 / 品牌橙配色，卡片式层次；买盘绿 `#00775E`、卖盘红 `#BF1B55` 与画布一致；移动端 390px 无横向溢出 |
| CSP 收紧为 `connect-src 'self'`、`img-src 'self' https://tc.xiaowuleyi.com`、`style-src 'self' 'unsafe-inline'` | 只留同源数据；放行统一页脚注入样式与赞助二维码 |
| 接入统一页脚 `btc-shared/footer.js`、`_template` favicon、meta description / theme-color | btchao 分站规范 |
| `tests/archive.test.js` 改为断言同源镜像地址；新增 `tests/summary.test.js` | 跟随上述改动 |

其余页面结构、统计口径、图表与测试逻辑均与上游一致（上游自带的 16 项测试保留）。

## 本地预览与测试

```bash
# 1) 取一份镜像数据（或直接跑 deploy/depth-ten/mirror.py --dry-run 看窗口）
mkdir -p /tmp/depth-preview/ten && cp <latest.json> /tmp/depth-preview/ten/latest.json
rsync -a sites/depth/ /tmp/depth-preview/
cd /tmp/depth-preview && python3 -m http.server 8000 --bind 127.0.0.1   # http://localhost:8000/

# 2) 测试
cd sites/depth && node --test tests/*.test.js
cd deploy/depth-ten && python3 -B -m unittest discover -s . -p 'test_*.py'
```

## 统计口径提要

- 每 10 分钟一段，只使用已结束且六所至少 8 次同步采样的时段；金额为可见挂单的 10 分钟算术平均，不能跨段累加。
- 强弱指数按各所中间价上下最多 1% 的共同可见范围计算（深度不足时缩小并标明实际范围）；选单所时只算该所。
- 星号 / 橙色表示只看得到部分挂单，金额是可见下限；灰色表示缺测或未覆盖。挂单变化不能区分撤单、成交或改价。
