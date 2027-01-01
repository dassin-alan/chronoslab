// Exact search enumerates every feasible grid slot. Fast search samples gap starts.
import { WORKDAY_START, WORKDAY_END, GRID, minutesToTime } from "./normalize.js";
import {
  scoreSchedule,
  compareScores,
  isFeasiblePlacement,
  validateSchedule
} from "./validator.js";

function topoOrder(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const indeg = new Map(tasks.map((t) => [t.id, 0]));
  const children = new Map(tasks.map((t) => [t.id, []]));

  for (const t of tasks) {
    for (const d of t.dependsOn) {
      if (!byId.has(d)) continue;
      indeg.set(t.id, (indeg.get(t.id) || 0) + 1);
      children.get(d).push(t.id);
    }
  }

  // Prefer mandatory, then higher priority, then id — among zero-indegree
  function readySort(ids) {
    return ids.sort((a, b) => {
      const ta = byId.get(a);
      const tb = byId.get(b);
      if (ta.mandatory !== tb.mandatory) return ta.mandatory ? -1 : 1;
      if (tb.priority !== ta.priority) return tb.priority - ta.priority;
      return a.localeCompare(b);
    });
  }

  let ready = readySort(
    tasks.filter((t) => (indeg.get(t.id) || 0) === 0).map((t) => t.id)
  );

  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    const ch = children.get(id) || [];
    for (const c of ch) {
      indeg.set(c, indeg.get(c) - 1);
      if (indeg.get(c) === 0) ready.push(c);
    }
    ready = readySort(ready);
  }

  if (order.length < tasks.length) {
    const left = tasks
      .map((t) => t.id)
      .filter((id) => !order.includes(id))
      .sort((a, b) => a.localeCompare(b));
    order.push(...left);
  }
  return order.map((id) => byId.get(id));
}

function snapUp(m) {
  if (m % GRID === 0) return m;
  return m + (GRID - (m % GRID));
}

function candidateStarts(task, placed, input, offlineDevices, operatorId, mode) {
  if (offlineDevices.has(task.deviceId)) return [];

  let minStart = Math.max(task.earliestStart, WORKDAY_START);
  for (const depId of task.dependsOn) {
    const dep = placed.get(depId);
    if (!dep) return [];
    minStart = Math.max(minStart, dep.end);
  }
  minStart = snapUp(minStart);
  const maxStart = WORKDAY_END - task.duration;
  if (minStart > maxStart) return [];

  const starts = [];
  let prevFeasible = false;
  for (let s = minStart; s <= maxStart; s += GRID) {
    const ok = isFeasiblePlacement(
      input,
      task,
      s,
      operatorId,
      placed,
      offlineDevices
    );
    if (ok && (mode === "exact" || !prevFeasible)) {
      starts.push(s);
    }
    prevFeasible = ok;
  }
  return starts;
}

function buildExplanation(score) {
  return [
    `强制任务 ${score.mandatoryCount} 项已安排`,
    `优先级总和 ${score.prioritySum}`,
    `价值总和 ${score.valueSum}`,
    `加权逾期 ${score.weightedTardiness} 分钟`,
    `makespan ${minutesToTime(score.makespan)}`,
    `设备空闲碎片 ${score.idleFragments}`,
    `确定性键 ${score.deterministicKey || "(空)"}`
  ].join("；");
}

function search(input, options, started) {
  const { mode = "exact", maxNodes = 2_000_000, maxMs = Infinity } = options;
  if (!["exact", "fast"].includes(mode)) throw new RangeError("unknown search mode");
  if (!Number.isSafeInteger(maxNodes) || maxNodes < 0 ||
      typeof maxMs !== "number" || !(maxMs >= 0)) {
    throw new RangeError("invalid search budget");
  }
  const offline = new Set(options.offlineDevices ?? input.devices.filter(d => d.offline).map(d => d.id));
  const tasks = topoOrder(input.tasks);
  const placed = new Map();
  let nodes = 0;
  let limitReason = null;
  let best = { assignments: [], score: scoreSchedule(input, { assignments: [] }) };

  function expired() {
    if (maxMs !== Infinity && performance.now() - started >= maxMs) limitReason = "time";
    return limitReason !== null;
  }

  // Even if all later tasks fit, a skipped task can never be recovered.
  // Build the value bound in the same order as the leaf score to avoid
  // changing a floating point sum. All normalized values are nonnegative.
  const sorted = [...tasks].sort((a, b) => a.id.localeCompare(b.id));
  const index = new Map(tasks.map((t, i) => [t.id, i]));
  const operators = new Map(tasks.map(t => [t.id, [...t.operators].sort((a, b) => a.localeCompare(b))]));
  const latest = new Map();
  function consider() {
    const assignments = sorted.map(t => placed.get(t.id)).filter(Boolean);
    const score = scoreSchedule(input, { assignments });
    if (compareScores(score, best.score) <= 0) return;
    best = { assignments, score };
    // With every positive-priority task on time, no winner can skip a task,
    // miss a due date or finish later. Propagate these necessary deadlines.
    if (score.scheduledCount === tasks.length && score.weightedTardiness === 0) {
      for (const t of tasks) latest.set(t.id, Math.min(t.due, score.makespan));
      for (let i = tasks.length - 1; i >= 0; i--) {
        const t = tasks[i];
        const lastStart = latest.get(t.id) - t.duration;
        for (const id of t.dependsOn) latest.set(id, Math.min(latest.get(id), lastStart));
      }
    }
  }

  function dominated(i) {
    let mandatory = 0, priority = 0, value = 0, tardiness = 0, makespan = 0;
    for (const t of sorted) {
      const a = placed.get(t.id);
      if (!a && index.get(t.id) < i) continue;
      mandatory += Number(t.mandatory);
      priority += t.priority;
      value += t.value;
      if (a) {
        tardiness += Math.max(0, a.end - t.due) * t.priority;
        makespan = Math.max(makespan, a.end);
      }
    }
    const s = best.score;
    if (mandatory !== s.mandatoryCount) return mandatory < s.mandatoryCount;
    if (priority !== s.prioritySum) return priority < s.prioritySum;
    if (value !== s.valueSum) return value < s.valueSum;
    if (tardiness !== s.weightedTardiness) return tardiness > s.weightedTardiness;
    return makespan > s.makespan;
  }

  function visit(i) {
    if (expired()) return;
    if (nodes >= maxNodes) {
      limitReason = "nodes";
      return;
    }
    nodes++;
    if (dominated(i)) return;
    if (i === tasks.length) {
      consider();
      return;
    }

    const task = tasks[i];
    if (task.dependsOn.every(id => placed.has(id))) {
      for (const op of operators.get(task.id)) {
        if (expired()) return;
        for (const start of candidateStarts(task, placed, input, offline, op, mode)) {
          if (latest.has(task.id) && start + task.duration > latest.get(task.id)) break;
          placed.set(task.id, {
            taskId: task.id, deviceId: task.deviceId, operatorId: op,
            start, end: start + task.duration
          });
          visit(i + 1);
          placed.delete(task.id);
          if (limitReason) return;
        }
      }
    }
    visit(i + 1);
  }

  // Seed before spending the DFS node budget. The time budget includes this pass.
  for (const task of tasks) {
    if (expired()) break;
    for (const op of operators.get(task.id)) {
      const [start] = candidateStarts(task, placed, input, offline, op, "fast");
      if (start === undefined) continue;
      placed.set(task.id, {
        taskId: task.id, deviceId: task.deviceId, operatorId: op,
        start, end: start + task.duration
      });
      break;
    }
  }
  consider();
  placed.clear();
  visit(0);
  const status = limitReason ? "LIMIT_REACHED" : mode === "exact" ? "OPTIMAL" : "FEASIBLE";
  return {
    ...best, status, unscheduledTaskIds: best.score.unscheduledTaskIds,
    stats: { mode, limitReason, nodesExplored: nodes, taskOrder: tasks.map(t => t.id) }
  };
}

export function solveSchedule(input, options = {}) {
  const start = performance.now();
  if (input.errors?.length) {
    return {
      status: "INVALID", assignments: [], unscheduledTaskIds: input.tasks.map(t => t.id),
      score: null, stats: { nodesExplored: 0, elapsedMs: 0, limitReason: null },
      explanation: "输入数据未通过规范化，请先修正错误。"
    };
  }
  const result = search(input, options, start);
  const { limitReason, nodesExplored } = result.stats;
  const summary = limitReason
    ? (limitReason === "time" ? "时间" : "节点") + "预算已用尽，当前可行方案未证明最优。"
    : result.status === "OPTIMAL" ? "精确搜索完成，已证明最优。" : "快速搜索完成，当前可行方案未证明最优。";
  result.stats.elapsedMs = Math.round(performance.now() - start);
  result.explanation = [
    summary, `搜索节点 ${nodesExplored}。`, buildExplanation(result.score),
    `计算耗时 ${result.stats.elapsedMs} ms。`
  ].join(" ");
  return result;
}

function parseTimeString(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function applyManualMove(input, schedule, taskId, newStart, operatorId) {
  const tasks = new Map((input.tasks || []).map((t) => [t.id, t]));
  const task = tasks.get(taskId);
  if (!task) {
    return {
      ok: false,
      schedule,
      conflicts: [
        {
          type: "UNKNOWN_TASK",
          taskIds: [taskId],
          resourceId: null,
          message: `未知任务 ${taskId}`
        }
      ]
    };
  }

  const startMin = parseTimeString(newStart);
  if (startMin == null) {
    return {
      ok: false,
      schedule,
      conflicts: [
        {
          type: "INVALID_TIME",
          taskIds: [taskId],
          resourceId: null,
          message: "非法开始时间"
        }
      ]
    };
  }

  const end = startMin + task.duration;
  const assignments = (schedule.assignments || [])
    .filter((a) => a.taskId !== taskId)
    .map((a) => ({ ...a }));

  assignments.push({
    taskId,
    start: startMin,
    end,
    deviceId: task.deviceId,
    operatorId
  });

  const next = {
    assignments: assignments.sort((a, b) => a.taskId.localeCompare(b.taskId))
  };

  const result = validateSchedule(input, next);
  if (!result.valid) {
    return {
      ok: false,
      schedule,
      conflicts: result.conflicts
    };
  }

  const score = scoreSchedule(input, next);
  return {
    ok: true,
    schedule: {
      assignments: next.assignments,
      unscheduledTaskIds: score.unscheduledTaskIds
    },
    score,
    conflicts: []
  };
}
