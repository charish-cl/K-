# 转折观察台

30 分钟 K 线 · 均线结构策略 · 全市场扫描，一个本地运行的股票策略研究与选股 Web 应用。

- **观察**：个股 30 分钟 K 线 + SMA30/SMA150 双均线结构、策略买卖点、防守位、动态止损
- **扫描**：全市场 A 股（沪主板 / 深主板 / 创业板 / 科创板 / 北交所 / ETF）逐只策略回测，按**区间收益**筛选达标个股
- **提醒**：买点 / 卖点分开勾选，邮件推送（含止损位），买入后只开卖点提醒即可

## 界面

本地 Web App，数据、界面和浏览器都在自己电脑上，不依赖任何云服务。

双击运行：

```bash
npm install     # 首次安装依赖（Node.js >= 18）
npm start       # 启动后自动打开 http://localhost:3000
```

可选：复制 `.env.example` 为 `.env` 填入 SMTP 配置后启用买/卖点邮件提醒（不配置不影响其他功能）。

## 两个页签

### 转折观察台

- 30 分钟 K 线 + **SMA30（快）/ SMA150（慢）** 双均线，各级别高低点、防守位（前高/前低）自动标注
- **策略买卖点**：突破买点标黄、买卖箭头、突破延伸线、动态止损线（黄色虚线，随前低上移）
- 顶部**动态止损状态条**：文本显示当前止损价、级别、现价距离，接近止损（≤2%）红色预警
- 结构形状副图（只看高低点抬升/降低，不比较绝对价格）、均线偏离度副图
- 自选股列表（红点 = 近期买入信号）、组合收益分配、交易记录
- **买点提醒 / 卖点提醒**独立开关：买点邮件含买入价与初始止损位；卖点邮件含卖出原因（跌破前低/动态止损）与本笔收益；每 30 分钟检查，同方向每天最多一封

### 扫描股市

- 全市场逐只跑**同一套转折策略回测**，筛选**区间收益 ≥ 阈值**（默认 10%，可调，本地即时过滤）
- 板块复选：沪主板 / 深主板 / 创业板 / 科创板 / 北交所 / **ETF 基金**（大盘宽基指数基金）
- 结果表：区间收益、**胜率**、胜负、交易数、K 线数、最近买入，**表头点击排序**（按"交易少 + 胜率高"挑标的）
- **龙头名单**视图：各行业市值第一的龙头股，含市值、策略收益与胜率，独立分页
- **龙头优先**开关：达标结果中行业龙头金色徽章置顶
- 悬停任意行 → 底部 K 线预览（与观察台同一套绘制：买卖点、防守位、止损线）
- 点击行 → 直达观察台深看；一键全部加入自选

## 策略（可插拔多策略体系）

项目内置两个策略，观察台 / 扫描 / 龙头名单 / 邮件提醒全部按**当前所选策略**运行：

| 策略 | id | 周期 | 规则 |
| --- | --- | --- | --- |
| K均转折 | `junxian` | 30 分钟 | 前高突破 + 斜 N 形态 + 动态前低止损 |
| 均线穿越 | `maCross` | 周线 | 收盘上穿 SMA30（30 周均线）买入、下穿卖出 |

- 观察台顶部"策略"下拉切换（自动联动 K 线周期），扫描页有独立策略下拉——不同策略的达标名单可直接对比
- 买卖点、交易记录、收益/胜率、持仓面板、标红、邮件提醒对任何策略通用

### 架构：信号生成与回测执行分离

```
策略层（可插拔）                     执行层（全策略通用）
STRATEGIES 注册表                    runStrategy 回测状态机
  └─ generateSignals(data)  →  统一信号格式  →  收益/胜率/交易记录/持仓
```

### 新增一个策略（三步）

1. 在 `strategy-core.js` 写信号生成函数，输出统一格式的信号数组：

```js
export function generateMySignals(data, options = {}) {
  // ...你的买卖规则...
  return [
    // 买点：noStop: true 表示该策略不做动态止损，由卖出信号直接平仓
    { type: 'buy', index, time: data[index].time, source: 'MyRule', pattern: '我的买点', noStop: true },
    // 卖点：K 均策略需加 rebuildN: true（卖出后等待新 N 结构），信号对策略不加
    { type: 'sell', index, time: data[index].time, source: 'MyRule', pattern: '我的卖点' },
  ];
}
```

2. 注册到 `STRATEGIES`：

```js
STRATEGIES.myStrategy = {
  id: 'myStrategy',
  name: '我的策略',
  description: '一句话规则说明',
  timeframe: '30m',            // 推荐周期：30m / day / week
  adjustDays: (days) => days,  // 观察天数 → 实际拉取天数（周线策略 ×7）
  minBars: 350,                // 最少 K 线数（信号预热需求）
  useStop: false,              // 是否使用动态止损
  generateSignals: generateMySignals,
};
```

3. 在 `public/index.html` 的两个策略下拉（`#strategy`、`#scan-strategy`）各加一个 `<option value="myStrategy">我的策略</option>`。

完成：观察台、扫描、龙头名单、邮件提醒全部自动支持新策略，交易记录/胜率/持仓等下游功能零改动。

> 注意：`strategy-core.js` 在根目录与 `public/` 各有一份（服务端与浏览器各用一份），修改后需同步复制。

### K均转折（junxian）规则

在 30 分钟 K 线上画两条均线：**M30 小线（快）** 和 **M150 大线（慢）**。

- **一条均线代表一个级别**：顺着同一条均线画出的高低点（均线曲线附近的局部极值）才是同级别高低点
- **趋势**：新高不新低 = 上涨；新低不新高 = 下跌；其余为盘整
- **防守位**：上涨画前低（支撑），下跌画前高（压力）
- **买点**：收盘价同时站上均线、突破前高（颈线），突破必须是明显的（大实体或后续站稳确认）
- **N 形态买点**：斜 N（抬高低点/新低）突破前高
- **卖点**：收盘跌破前低（主动卖出）或**动态止损**（止损位随买入后确认的前低上移，只上不下）
- 全部以**收盘价**为准，长影线不算

### 均线穿越（maCross）规则

周线上收盘价与 SMA30（即 30 周均线）的穿越：**上穿买入、下穿卖出**，信号对平仓（无动态止损）；数据来自本地日线数据集重采样。

### 本地数据集（日线/周线）

日线与周线数据来自 [QuantDB](https://modelscope.cn/datasets/qusong0627/LightGBM_Alpha300)（ModelScope，2016 至今，每月更新），首次使用需要下载：

```bash
git clone --filter=blob:none --no-checkout --depth 1 https://www.modelscope.cn/datasets/qusong0627/LightGBM_Alpha300.git data/quantdb/.repo
cd data/quantdb/.repo
git sparse-checkout init --cone
git sparse-checkout set 1_kline_data/daily_forward 4_bond_etf/etf_kline
git checkout   # 触发 LFS 下载（约 460MB，只拉所需子目录）
cd ../../..
```

数据集路径可配置（默认项目内 `data/quantdb/.repo`）：

- 环境变量 `QUANTDB_ROOT`（或写入 `.env`，参考 `.env.example`）指向任意本地目录
- 数据集每月更新：`cd data/quantdb/.repo && git pull` 增量拉取

另需 Python 环境（`read_quantdb.py` 依赖 `pyarrow`）：`pip install pyarrow`。
## 数据源

| 用途 | 数据源 | 说明 |
| --- | --- | --- |
| 全市场清单 / 行业 / 市值 | 东方财富公开行情接口 | 含重试与限流退避 |
| 30 分钟 K 线（主） | 东方财富历史接口 | 半年内单请求取全 |
| 30 分钟 K 线（备） | 新浪财经 / 腾讯 | 多通道互备 |
| ETF 清单 | 新浪财经 ETF 节点 | 约 1300+ 只沪深 ETF |

内置**数据完整性校验**：行情源限流时可能返回截断数据，自动识别并切换备用通道；仍不完整的股票在扫描结束后**二轮重试**。K 线按股票落盘缓存，重复扫描秒级完成；同股并发请求自动合并（single-flight）。

## 目录结构

```text
stock/
├── server.js           # HTTP 服务：行情接口、扫描 SSE、买卖点提醒、静态页面
├── strategy-core.js    # 策略引擎：均线、高低点、双突破、N 形态、动态止损、回测（纯数据，无 DOM）
├── backtest.js         # 多标的批量回测脚本
├── public/
│   ├── index.html      # 页面（观察台 / 扫描两个页签）
│   ├── app.js          # 前端逻辑：图表、扫描、预览、提醒
│   ├── styles.css      # 深色主题样式
│   └── lightweight-charts.js  # 本地图表库
└── .cache/             # 运行时缓存（K 线、清单、扫描结果、拉取日志，自动生成）
```

## 常见问题

- **首次扫描慢**：需对 5000+ 只股票建 30 分钟 K 线缓存，约 20-40 分钟（取决于行情源状况），之后全量扫描约 2 分钟
- **拉取日志在哪**：`.cache/scan-pull.log`，记录每只股票的数据源、根数、首末日期与达标情况
- **邮件收不到**：检查 `.env` 中的 SMTP 配置；不支持授权码登录的邮箱换 163/QQ 企业邮箱
- **行情源临时抽风**：内置重试与多通道备份，稍后重新扫描即可

## GitHub Actions 部署提醒（无人值守）

本地不开机也能收买卖点邮件：用 GitHub Actions 定时跑 `alerts-cron.js`。

1. 仓库 Settings → Secrets and variables → Actions，添加（值同 `.env`）：
   `ALERT_SMTP_HOST` / `ALERT_SMTP_PORT` / `ALERT_SMTP_SECURE` / `ALERT_SMTP_USER` / `ALERT_SMTP_PASS` / `ALERT_RECEIVER`
2. 编辑 `alerts.json` 填订阅：`{ "buy": ["600519"], "sell": ["000001"] }`
3. 推送到 GitHub。`.github/workflows/alerts.yml` 会在工作日北京时间 13:40 / 15:40 自动检查并邮件提醒，去重状态（`alerts-state.json`）由 workflow 自动提交回仓库，跨运行生效
4. 也可在 Actions 页面手动 Run workflow 立即测试

> 本工具数据来自公开行情源，仅供研究学习，不构成投资建议。信号不是买卖指令，请自行核对行情后独立决策。
