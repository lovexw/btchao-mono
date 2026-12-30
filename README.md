# btchao-mono

> 一个仓库，装下整个 btchao.com 宇宙。
> 一个子目录 = 一个分站 = 一个子域名。改哪个站，就动哪个文件夹。

## 站点目录映射

| 目录 | 子域名 | 说明 |
|---|---|---|
| `sites/www` | [www.btchao.com](https://www.btchao.com) | **主站**：比特币导航（迁自 www.btchao.com 仓库，watch paths 仅 `sites/www/**`，不参与 sync-shared） |
| `sites/paper` | [paper.btchao.com](https://paper.btchao.com) | 比特币白皮书（小吴乐意翻译） |
| `sites/timeline` | [timeline.btchao.com](https://timeline.btchao.com) | 比特币大事记 |
| `sites/yuyan` | [yy.btchao.com](https://yy.btchao.com) | 比特币预言收录 |
| `sites/quantum` | [quantum.btchao.com](https://quantum.btchao.com) | 量子计算威胁 |
| `sites/hold` | [hold.btchao.com](https://hold.btchao.com) | 慢者生存 |
| `sites/log` | [log.btchao.com](https://log.btchao.com) | 比特币投资日记（本地版） |
| `sites/ma` | [ma.btchao.com](https://ma.btchao.com) | 均线面板 |
| `sites/wiki` | [wiki.btchao.com](https://wiki.btchao.com) | 比特币百科（VitePress） |
| `sites/ahr999` | [ahr.btchao.com](https://ahr.btchao.com) | AHR999 指数 |
| `sites/ahr-dca` | [ahr-dca.btchao.com](https://ahr-dca.btchao.com) | 定投回报对比 |
| `sites/etf` | [etf.btchao.com](https://etf.btchao.com) | 美国现货比特币 ETF 数据面板（迁自 btc-etf-dashboard 仓库） |
| `sites/brand` | [brand.btchao.com](https://brand.btchao.com) | 比特币品牌素材库（Logo / 颜色 / 规范 / 语录，源仓库 bitcoin-brand-kit） |
| `sites/draw` | [lottery.btchao.com](https://lottery.btchao.com) | BTC 区块开奖平台（哈希末尾往前取 6 个数字，迁自 btc-draw 仓库；子域名 lottery 为登记例外）。**开放查询 API**，接口文档见 [sites/draw/API.md](sites/draw/API.md) |
| `sites/qday` | [qday.btchao.com](https://qday.btchao.com) | 比特币金丝雀 · 量子威胁看板（链上 P2PK 金丝雀 / ECDLP 论文预警 / 量子电路成本 / 公钥暴露）。数据由 `scripts/qday/collect.py` 定时采集 |
| `sites/papers` | [papers.btchao.com](https://papers.btchao.com) | 比特币密码学论文雷达：每日检查 IACR ePrint 新稿，只挑比特币相关论文，翻成中文并给出「意味着什么」；数据在 `data/papers.json` |
| `sites/depth` | [depth.btchao.com](https://depth.btchao.com) | BTC 现货挂单深度（六所 10 分钟）：Binance / Coinbase / OKX / MEXC / Kraken / Upbit 订单簿的 10 分钟挂单均值、买卖盘强弱指数、分价热力图、区间走势、盘口拆解与大额挂单记录，首屏盘口速览。页面与图表来自 [nisen0808-web/btc-spot-depth](https://github.com/nisen0808-web/btc-spot-depth)（@PhyrexNi）；数据由甲骨文 `deploy/depth-ten/collect.py` 每分钟直采六所并自行聚合到站点 `/ten/`（不依赖作者云端） |
| `sites/chart` | [chart.btchao.com](https://chart.btchao.com) | ChartDesk 看盘台：在线 K 线图表 + 29 种指标 + 18 种划线工具 + 四图联动；默认 BTC-USD，数据 Yahoo/FRED/Coinbase。融合自 [0xh0ll0w/ChartDesk](https://github.com/0xh0ll0w/ChartDesk)（AGPL-3.0），Python API 跑在 `deploy/chart-api` 容器 |
| `workers/orderflow` | [btcgo.btchao.com](https://btcgo.btchao.com) | BTC 实时订单流（Worker，二期） |
| `shared/` | assets 站 | 全站统一风格资产（tokens.css / footer.js） |

完整迁移背景、分批计划与操作步骤见 [docs/MIGRATION.md](docs/MIGRATION.md)。

> **2026-11-05 起：分站已迁往甲骨文自托管。** 部署方式、目录约定、切 DNS 与回滚步骤见
> [deploy/README.md](deploy/README.md)；站点清单的真相源是 [deploy/sites.json](deploy/sites.json)。
> **2026-11-15：Cloudflare Pages 项目（14 个）已全部删除**，自托管链路是唯一上线通道；
> `btc.habfut.com` / `btc.xiaowuleyi.com` 也已改由甲骨文承接（并入 www 站的 aliases）。

## 目录结构

```
sites/        静态分站（目录名 = 子域名前缀；_template/ 为新站脚手架）
workers/      Cloudflare Workers 项目
shared/       统一风格资产，单独部署为 assets.btchao.com
docs/         迁移方案 / 风格规范 / 新站 SOP
scripts/      迁移与运维脚本
```

## 快速开始

```bash
# 迁移第一批分站（详见 docs/MIGRATION.md §5）
./scripts/migrate-batch1.sh paper timeline

# 新增一个分站（详见 docs/NEW-SITE-SOP.md）
cp -r sites/_template sites/mysite

# 改统一风格后分发到全部站点（详见 docs/STYLE-GUIDE.md）
./scripts/sync-shared.sh
```

## 本地预览某个站

各分站相互独立，直接进对应目录起静态服务即可：

```bash
cd sites/paper && python3 -m http.server 8080
```
