# depth.btchao.com — BTC 现货挂单深度（六所 10 分钟）

六家交易所 BTC 现货订单簿的 10 分钟挂单均值：分价热力图、买卖盘强弱指数、区间挂单统计与走势、
盘口拆解（±0.5% / 1% / 2% / 5%）、大额挂单记录、强弱与分档增减排行、统一 PNG 导出。

- 交易所：Binance、OKX、MEXC、Upbit（BTC/USDT）与 Coinbase、Kraken（BTC/USD）
- 每段 10 分钟，500 美元一档，最长回看 7 天（1008 段）；时间为 GMT+8
- 指北：`50` 为买卖均衡；强弱指数是买单金额占买卖挂单合计的百分比，不代表上涨概率
- 上游第六所用 Bybit；Bybit 的 CloudFront 对甲骨文所在的美国 IP 返回 403，改用 MEXC 顶替第六所（同为 BTC/USDT，±1% 深度约 $8M）

## 来源与署名

页面、图表与统计口径来自 [nisen0808-web/btc-spot-depth](https://github.com/nisen0808-web/btc-spot-depth)
（作者 @PhyrexNi，2026-12-20 的六所 10 分钟版）。并入时保留原署名、图表水印与统计口径；
上游仓库未附 LICENSE 文件，再发布以作者授权为准，若作者提出异议，下掉 `sites/depth` 即可（不影响其他分站）。

## 数据链路：甲骨文自采（不经过任何第三方云端）

作者云端（onrender）与 GitHub 都不再参与运行：甲骨文服务器上的 `deploy/depth-ten/collect.py`
每分钟直接并发抓取六所公开订单簿，自己算 10 分钟均值并写静态 JSON。

```
六所公开订单簿 REST ──每分钟 :03 并发抓取──▶ deploy/depth-ten/collect.py
（btchao-depth-collect.service，常驻）           ├─▶ <发布目录>/depth/ten/latest.json  最近 1008 段（7 天）
                                                  ├─▶ <发布目录>/depth/ten/recent.json  末 4 段（约 10KB，前端增量轮询）
                                                  ├─▶ /opt/btchao-state/depth-collect/history.json（重启恢复窗口）
                                                  └─▶ /opt/btchao-state/depth-collect/archive/rows-YYYY-MM.jsonl（月度归档）
```

- 六所接口（均公开只读、无需 key）：Binance `data-api.binance.vision`（5000 档）、Coinbase `level=2` 全量、
  OKX `books-full sz=5000`、MEXC `limit=5000`、Kraken `count=500`、Upbit `USDT-BTC`（30 档）。
- 每次抓取后按中间价 ±20% 裁剪，剔除极远垃圾单；仅当六所**同一分钟都成功**才算一次同步观测（单分钟最多重试 3 次）。
- 前端只读同源 `/ten/latest.json`（首屏）与 `/ten/recent.json`（15 秒增量），CSP `connect-src 'self'`；
  不访问作者云端、不访问 GitHub、不直连任何交易所。
- 发布时 `sync.py` 依据 `deploy/sites.json` 的 `"keep": ["/ten/"]` 保护该目录不被 rsync 覆盖或 `--delete` 清掉。
- 运行日志：`journalctl -u btchao-depth-collect -n 30 --no-pager`（每段一行，空行/异常会写明）；
  重启、断网恢复后从 `history.json` 续接，缺的时段自动补 `[t, 0, null, null]` 空行。
- 安装单元：`deploy/systemd/btchao-depth-collect.service`（`deploy/install.sh` 已包含，并会清理旧 mirror 单元）。

## 统计口径（自采实现）

- 每分钟：中间价 `mid=(买一+卖一)/2`；每所可见范围 `[最低买价, 最高卖价]`；挂单金额（价×量）按 10 美元细档聚合。
- 每段（n≥8 次同步观测；不足 8 次输出 `[t, n, null, null]` 缺测行，时间轴保持连续）：
  - 中间价 = n 次中间价的算术平均（保留 2 位小数）；
  - 可见范围 = n 次可见范围的**交集**（最高下限、最低上限，向下/向上取整到 10 美元）；
  - 每 500 美元档金额 = 落在该档的 10 美元细档均值；只统计共同可见范围内的档；
  - 覆盖比例 `R = min_所( min(mid-下限, 上限-mid) / mid )`；`extra` 的 ±0.5% / 1% / 2% / 5% 窗口
    统一取 `min(目标, R)`，六所比例完全一致（强弱指数要求同 span）；窗口内金额按 10 美元细档重叠比例加权后再除以 n；
  - `depth = [min(1%, R), 六所在该比例的 [买, 卖] 金额]`。
- 与上游的差异：上游对超出覆盖的 extra 比例截断得更保守（略低于其可见覆盖），本实现直接取可见覆盖上限；
  金额在 10 美元细档上聚合，窗口边界误差不超过一档（约 $10），对百万美元级金额可忽略。档宽、n≥8、交集定义一致。

## 上游跟进（2026-12-30 评估）

上游 2026-12-25 起改为单页三标签（实时订单簿 / 历史挂单 / 合约与清算），并加入 K 线墙图、AI 看大单、经济日历、强平与 Hyperliquid 持仓等；截至 12-29 比我们并入的 12-20 版多 50 个提交、90 个文件、约 +1.1 万行。新增功能依赖作者云端 9 个接口（`public-ten/day`、`public-minute/{latest,day,perps,event}`、`public-orders/{walls,latest,levels,ai,here}`）与访客浏览器直连十多个交易所 WebSocket，无法在「脱离作者云端」前提下整体跟进，也与简洁、重点突出的定位冲突。

因此本站保持「六所自采 10 分钟」单页，只 cherry-pick 不依赖新数据源、能修正统计口径的改动（2026-12-30）：

- `metrics.js`：新增 `outranks`（六所合计最大墙优先取六所都完整覆盖的价档，远端只有一所看得到的档不再当最大墙）、`breadth` + `MIN_SHARE=0.005`（挂单占比低于 0.5% 的交易所不计入分差与多空家数，分数照常列出）；
- `book-model.js`：跨期强弱拆解要求两端统计半径一致（`span` 相同），否则不给对比结论；`frame` 改用 `outranks`；
- `book-lens.js`：分差/多空家数改用 `breadth` 并注明「深度太小未计入」；统计半径不同时写明无法拆分；两期最大墙覆盖完整度不同时不比较移动；
- 资源版本 `?v=54` → `?v=55`；`tests/book-model.test.js` 新增 3 项覆盖上述规则。

## 相对上游的改动

| 改动 | 原因 |
|---|---|
| `js/data.js`：`ENDPOINT` 改为同源 `/ten/latest.json`，`nextTen` 改读 `/ten/recent.json` | 静态托管无法按 `?after=` 过滤；增量文件仅 4 段约 10KB |
| 删除 GitHub 留言区（`js/comments.js`、`styles/comments.css`、`index.html` 的 `#comments` 段与页头入口） | 原留言写进作者仓库的 issue #1，不适用于 btchao 分站 |
| 第六所 Bybit → MEXC（`format.js` / `index.html` / `charts.js` / 测试 / CSS `.ob-mexc`） | Bybit 对美国 IP 403，甲骨文直连不到 |
| 新增 `js/summary.js`（首屏「盘口速览」卡） | 一眼看清当前时段的结论：强弱分档与多空差、较 10 分钟 / 1 / 4 / 24 小时前的变化、最大买墙卖墙、六所中间价与 24h 涨跌、各所强弱；随所选时段联动（`dashboard.js` 的 `show()` 派发 `depth:slot`） |
| 新增 `styles/theme.css` | btchao 纸白 / 近黑 / 品牌橙配色，卡片式层次；买盘绿 `#00775E`、卖盘红 `#BF1B55` 与画布一致；移动端 390px 无横向溢出 |
| CSP 收紧为 `connect-src 'self'`、`img-src 'self' https://tc.xiaowuleyi.com`、`style-src 'self' 'unsafe-inline'` | 只留同源数据；放行统一页脚注入样式与赞助二维码 |
| 接入统一页脚 `btc-shared/footer.js`、`_template` favicon、meta description / theme-color | btchao 分站规范 |
| 数据源：作者云端镜像 → 甲骨文自采 `deploy/depth-ten/collect.py` + `btchao-depth-collect.service` | 完全脱离作者云端；不再受 onrender 可用性/延迟/CORS 影响 |
| 采纳上游统计口径修正：`outranks` / `breadth` / 跨期同半径 / 最大墙覆盖不同不比较移动（2026-12-30） | 上游 12-22、12-23 修复了最大墙被远端部分覆盖档带偏、薄盘交易所带偏分差、覆盖变化时仍比较强弱等问题；均为纯前端逻辑，不依赖作者云端 |
| `tests/archive.test.js` 改为同源自采地址与 `recent.json`；新增 `tests/summary.test.js`、`deploy/depth-ten/test_collect.py` | 跟随上述改动 |

其余页面结构、统计口径、图表与测试逻辑均与上游一致（上游自带的 16 项测试保留）。

## 本地预览与测试

```bash
# 0) 快速看六所接口是否都通（不写盘）
python3 -B deploy/depth-ten/collect.py --once --state /tmp/dc-state --out /tmp/dc-out/latest.json

# 1) 用一份真实数据本地预览（latest.json + recent.json 一起放）
mkdir -p /tmp/depth-preview/ten
cp <latest.json> /tmp/depth-preview/ten/latest.json
cp <recent.json> /tmp/depth-preview/ten/recent.json
rsync -a sites/depth/ /tmp/depth-preview/
cd /tmp/depth-preview && python3 -m http.server 8000 --bind 127.0.0.1   # http://localhost:8000/

# 2) 测试
cd sites/depth && node --test tests/*.test.js
cd deploy/depth-ten && python3 -B -m unittest discover -s . -p 'test_*.py'
```

## 运行与限制

- 自采服务：`systemctl status btchao-depth-collect`、`journalctl -u btchao-depth-collect -n 30`。
- 历史从 2026-12-21 切换自采起累积：`latest.json` 只含自有数据，7 天窗口约需 7 天补满（默认 24 小时视图约 1 天后完整）。
- 某分钟某所接口失败或超时：该分钟整组不计入（n 减 1）；一段内有效同步观测 <8 次则该段记为缺测行，下一段自动恢复。
- 月度归档 `archive/rows-YYYY-MM.jsonl` 只存有效行（每行约 2-3KB，约 12MB/月），长期留存可用于 7 天以外历史。
- Upbit 公开接口只有 30 档，`USDT-BTC` 盘口较薄，在六所合计中占比很小（保留它是为了与上游口径一致）。
