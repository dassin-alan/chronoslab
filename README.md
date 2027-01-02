# ChronosLab

多实验室科研设备智能排程与冲突恢复平台。

在单工作日（08:00—18:00、15 分钟网格）内，对多设备、多操作人员、带前置依赖的实验任务提供**精确搜索与快速排程**，并支持设备离线、优先级调整、维护窗口平移、人工改期、冲突检测、撤销/重做与状态导入导出。

纯原生 HTML / CSS / ES Modules + Node.js 内置模块，无第三方依赖、无 CDN、无外网请求。

## 运行要求

- Node.js **20+**（开发验证环境：Node v24.x）
- 现代浏览器（ES Modules）

## 安装与启动

本项目无 npm 依赖，无需 `npm install`。

```bash
# 启动本地静态服务器（默认 http://127.0.0.1:4173/）
npm start

# 运行自动化测试
npm test
```

可选环境变量：

- `PORT` — 端口（默认 `4173`）
- `HOST` — 监听地址（默认 `127.0.0.1`）

## 项目结构

```text
chronoslab/
├─ index.html          # 页面入口
├─ package.json
├─ server.js           # Node 内置 http 静态服务器（防目录穿越）
├─ README.md
├─ src/
│  ├─ data.js          # 原始样例数据（故意非规范格式）
│  ├─ normalize.js     # 数据规范化
│  ├─ scheduler.js     # 求解器 + 人工调整
│  ├─ validator.js     # 硬约束验证 + 七级评分
│  ├─ state.js         # 可预测状态机（含 undo/redo）
│  ├─ storage.js       # JSON 导入导出与校验
│  ├─ ui.js            # DOM 渲染
│  └─ main.js          # 应用装配
├─ styles/
│  └─ app.css
└─ tests/
   ├─ normalize.test.js
   ├─ scheduler.test.js
   ├─ optimality.test.js
   ├─ validator.test.js
   └─ state.test.js
```

## 数据规范化策略

`normalizeInput(rawDevices, rawOperators, rawTasks)` 是唯一入口，求解器内不解析原始杂格式。

| 字段 | 支持输入 | 输出 |
|------|----------|------|
| 名称 | 任意字符串 | `trim()` |
| 时间区间 | `"08:00-18:00"` / `["08:00","18:00"]` / `{start,end}` | `{start,end}` 分钟数 |
| 时长 | `90` / `"90"` / `"90min"` / `"60 min"` / `"01:30"` / `"0:45"` | 正整数分钟，须为 15 倍数 |
| operators | 字符串或数组 | 字符串数组 |
| dependsOn | `null` / `""` / `"T01"` / 数组 | 字符串数组 |
| priority | `HIGH/MEDIUM/LOW` 或数字/数字串 | 1—10 整数（HIGH=9, MEDIUM=5, LOW=2） |
| mandatory / value | 任意 | 布尔 / 有限非负数 |

错误（重复 ID、未知资源、环依赖、非法时间等）写入 `errors` 数组，**不静默忽略**。

内部时间统一为「自 00:00 起的分钟数」；UI 再格式化为 `HH:mm`。

## 排程算法说明

同一台设备上有两项必做实验，各需一小时。A 的操作员 08:00—10:00 有空，B 的操作员仅在 08:00—09:00 有空。如果先给优先级更高的 A 分配最早的 08:00，B 就无处可排。精确模式也会尝试 A 从 09:00 开始，把首小时留给 B。

两种模式都按依赖拓扑序处理任务，同层优先强制任务、较高优先级和 ID。每个任务均有跳过分支。排在拓扑序后面的独立任务可以占用更早的时间。

- `mode: "exact"` 为默认模式。枚举每位候选操作员和每个可行的 15 分钟网格起点。按下文的界排除不可能改善当前解的分支。
- `mode: "fast"` 只尝试每位操作员各段连续可行起点中的首个。它可能漏掉上例中的方案，因此只能报告可行性。

```js
const result = solveSchedule(normalizedInput, { mode: "exact", maxNodes: 100_000 });
console.log(result.status, result.stats.limitReason, result.score);
```

| 状态 | 含义 |
|---|---|
| `OPTIMAL` | 精确搜索完成，已证明在当前离散模型及七级目标下最优 |
| `FEASIBLE` | 快速搜索完成，未证明最优 |
| `LIMIT_REACHED` | 达到节点或时间预算，保留迄今最佳可行解，可能为空排程 |
| `INVALID` | 规范化失败或导入排程存在冲突 |
| `MANUAL` | 人工改期通过约束检查 |
| `IMPORTED` | 导入排程已重新校验，文件中的最优性声明不生效 |

`solveSchedule` 接受规范化结果。前四种状态可由求解器返回，界面另用后两种状态记录方案来源。是否满足约束由 `validateSchedule` 单独判定。强制任务个数是第一优化目标，即使一项都排不进，也可能有合法的空方案。

### 七级优化目标（字典序）

1. 最大化已安排**强制**任务数  
2. 最大化已安排任务**优先级总和**  
3. 最大化已安排任务**价值总和**  
4. 最小化**加权逾期** `Σ max(0, end−due)×priority`  
5. 最小化 **makespan**（最晚结束时间）  
6. 最小化设备**空闲碎片**数（相邻任务间 >0 的间隔，不含首尾）  
7. 最小化确定性方案键：`T01@08:00#Lin|T02@...`（按任务 ID 排序拼接）

### 搜索预算与可复现性

API 默认最多访问 2,000,000 个深度优先搜索节点，界面默认 100,000 个。先用一次贪心分配建立可行方案，贪心步骤不消耗节点预算。`maxMs` 是可选的软时间限制，包含初始化和贪心耗时，在搜索步骤之间检查。达到限制时 `stats.limitReason` 为 `nodes` 或 `time`，正常完成时为 `null`。

同一运行环境、规范化输入、模式及节点预算下，关闭时间限制可重复得到相同的排程、状态和节点数。耗时随运行环境变化，按时钟截断可能停在不同分支。最坏情况下，每项任务有至多“操作员数 × 网格起点数 + 1”个分支，搜索规模随任务数呈指数增长。

### 剪枝依据

1. 只在全部依赖已安排时尝试放置。对每个合法排程，沿拓扑序选择它的开始时间、人员或跳过分支，已放置任务构成的子集不会阻止这个选择。
2. 假设剩余任务全能放入，得到强制数、优先级、价值的乐观上界。已排任务的加权逾期与最晚完成时间只能不变或增加。按目标顺序比较，前面指标均打平后，才用后面的界排除严格更差的分支。碎片数可能因插入任务而下降，因此留到完整评分时比较。
3. 若已有全员按时完成的方案，所有优先级均为正，任何改进都必须排入全部任务且零逾期，最晚完成时间也不能增大。把各任务的最迟结束时间沿依赖边反向传递，即可排除超时起点。仍需比较并列方案的碎片数和确定性键。

## 状态管理

`createInitialState` / `reduceState` / `exportState`：

- 业务状态集中在 state，DOM 只渲染  
- Action：`SOLVE`、`SET_DEVICE_OFFLINE`、`SET_TASK_PRIORITY`、`SHIFT_MAINTENANCE`、`APPLY_MANUAL_MOVE`、`UNDO`、`REDO`、`RESET`、`IMPORT_STATE`  
- Undo/Redo 栈各保留 20 步；新操作清空 redo  
- 主题变更不入业务历史  
- 拒绝结构错误的导入和非法人工调整。存在排程冲突的导入保留为可撤销的 `INVALID` 状态，供检查与修正。

## 导入导出格式

导出 JSON 示例字段：

```json
{
  "version": 1,
  "exportedAt": "ISO-8601",
  "offlineDevices": [],
  "priorityOverrides": { "T07": 10 },
  "maintenanceShift": { "XRD-1": 15 },
  "schedule": {
    "assignments": [
      {
        "taskId": "T01",
        "start": 480,
        "end": 570,
        "deviceId": "SEM-1",
        "operatorId": "Lin"
      }
    ],
    "unscheduledTaskIds": []
  },
  "manualMode": false,
  "explanation": "..."
}
```

导入经 `JSON.parse` + 结构校验；拒绝 HTML/脚本；导入后重新 `validateSchedule`。时间字段为**分钟数**，不执行 JSON 内任何代码。

## 核心 API

| 函数 | 模块 |
|------|------|
| `normalizeInput` | `src/normalize.js` |
| `validateSchedule` / `scoreSchedule` | `src/validator.js` |
| `solveSchedule` / `applyManualMove` | `src/scheduler.js` |
| `createInitialState` / `reduceState` / `exportState` | `src/state.js` |
| `importState` | `src/storage.js` |

## 测试与适用范围

运行 `npm test` 执行完整测试，或运行 `node --test tests/optimality.test.js` 复现上述反例和预算边界。[GitHub Actions](.github/workflows/ci.yml) 在 Windows 与 Ubuntu 上使用 Node 20 和 24。

[独立对照程序](tests/optimality.test.js) 使用固定种子 20270101 生成 10,000 组一小时日历，每组 2—4 项任务、两台设备、两位操作员。参考实现独立枚举选择、验证约束并计算七级目标，不调用生产求解器、校验器或评分函数。它覆盖离线、维护、依赖、人员冲突和时间限制等组合。小规模对照用于发现回归，完整搜索的依据仍是候选覆盖和剪枝条件。

主页面处理一个工作日，不拆分任务。手动发起的求解和停机调整在 Web Worker 运行，可取消并保留旧结果。初始示例仍在主线程加载。需要稳定对比时请固定节点预算、关闭时间限制，并单独记录耗时。页面上的测试摘要不能代替当前版本的测试运行。

## 跨日排程与独立核验

运行 npm start 后，从首页进入[跨日实验室](calendar.html)。可以模拟 D2 停机并对照三种启发式和有预算的精确搜索。独立的滚动日历以午夜起算的 15 分钟为单位，支持连续跨日作业、维护、冷却、房间、辅助资源、人员班次、限定前后间隔、取消和改期成本。场景生成器给出固定输入。比较顺序为优先级、已排数量、加权延迟、改期数量。大于 30 项只运行启发式。

运行 node benchmark.js 可复现[分级实验](docs/bench.json)。单次耗时受平台影响。LIMIT_REACHED 保留可行解，不能证明最优。

The original seven-level one-day model and rolling calendar have different objectives. Run npm test for 10,000 independent one-hour enumerations. For a second check install reference/requirements.txt into an isolated Python environment and run python reference/check.py. CP-SAT enumerates all feasible solutions on 100 separate tiny single-day instances and independently ranks them. Neither comparison establishes optimality for the rolling heuristic. No Python packages are needed for the web app.

## 跨日结果怎样复核

运行 `node --test tests/calendar-reference.test.js`。独立程序在午夜前后生成 256 组三任务实例，按时间格占用逐个排除冲突，枚举分配与放弃的笛卡尔积。它在四种策略上核对可行性与得分，仅将完整搜索同穷举最优值比较。跨日四级目标依次为最大优先级总和、最大任务数、最小加权延误和最小已发布任务变更数。已发布任务取消计入变化，新增任务不计。结束时间若显式提供，必须等于开始时间加时长。非法班次或维护窗口会直接报错。

`node benchmark.js` 先发布贪心排程，再将 D2 停机。在每组规模和策略下重复五次，保留单次用时与中位数。复现时请比较目标值、状态、变更数和访问步数。用时会随运行环境改变。

The [independent calendar oracle](tests/calendar-reference.test.js) enumerates 256 three-job cases near midnight with seed 20270102. It uses individual resource ticks to check all four methods. Only the exact search is compared with the exhaustive optimum. The rolling objective orders total priority, job count, weighted lateness and changes to previously published jobs. The [outage benchmark](docs/bench.json) includes five timings per method and size. Check the recorded status before claiming optimality. A budget limit preserves a feasible incumbent.
