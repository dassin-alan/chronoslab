import assert from "node:assert/strict";
import test from "node:test";
import { scheduleLabel } from "../src/ui.js";
import { normalizeInput } from "../src/normalize.js";
import { solveSchedule } from "../src/scheduler.js";
import { validateSchedule } from "../src/validator.js";
import { createInitialState, reduceState, exportState } from "../src/state.js";

function twoTasks() {
  const input = normalizeInput(
    [{ id: "D", available: "08:00-10:00", maintenance: [] }],
    [{ id: "X", available: "08:00-10:00" }, { id: "Y", available: "08:00-09:00" }],
    ["A", "B"].map((id, i) => ({
      id, device: "D", operators: i ? "Y" : "X", duration: 60, earliestStart: "08:00",
      due: "10:00", priority: 10 - i, value: 1, mandatory: true, dependsOn: []
    }))
  );
  assert.deepEqual(input.errors, []);
  return input;
}

test("exact search can deliberately leave the first hour to the constrained task", () => {
  const input = twoTasks();
  const result = solveSchedule(input);
  assert.equal(result.score.mandatoryCount, 2);
  assert.equal(result.score.deterministicKey, "A@09:00#X|B@08:00#Y");
  assert.equal(result.status, "OPTIMAL");
  assert.equal(solveSchedule(input, { mode: "fast" }).status, "FEASIBLE");
  assert.equal(solveSchedule({ ...input, errors: ["invalid"] }).status, "INVALID");
});

test("budget stops never certify an optimum and retain a feasible incumbent", () => {
  const input = twoTasks();
  for (const options of [{ maxNodes: 1 }, { maxNodes: 0 }, { maxMs: 0 }]) {
    const r = solveSchedule(input, options);
    assert.equal(r.status, "LIMIT_REACHED");
    assert.equal(r.stats.limitReason, "maxMs" in options ? "time" : "nodes");
    assert.ok(r.stats.nodesExplored <= (options.maxNodes ?? Infinity));
    assert.ok(validateSchedule(input, r).valid);
  }
  const count = solveSchedule(input).stats.nodesExplored;
  assert.equal(solveSchedule(input, { maxNodes: count }).status, "OPTIMAL");
  assert.equal(solveSchedule(input, { maxNodes: count - 1 }).status, "LIMIT_REACHED");
  assert.throws(() => solveSchedule(input, { mode: "other" }), RangeError);
});

test("manual edits, history and untrusted imports cannot manufacture a proof", () => {
  let state = createInitialState(twoTasks());
  assert.equal(state.solveStatus, "OPTIMAL");
  const saved = exportState(state);
  state = reduceState(state, { type: "APPLY_MANUAL_MOVE", taskId: "A", newStart: 540, operatorId: "X" });
  assert.equal(state.solveStatus, "MANUAL");
  state = reduceState(state, { type: "UNDO" });
  assert.equal(state.solveStatus, "OPTIMAL");
  state = reduceState(state, { type: "REDO" });
  assert.equal(state.solveStatus, "MANUAL");
  state = reduceState(state, { type: "IMPORT_STATE", payload: { ...saved, explanation: "已证明最优", solveStatus: "OPTIMAL" } });
  assert.equal(state.solveStatus, "IMPORTED");
  assert.doesNotMatch(state.explanation, /已证明最优/);
  state = reduceState(state, { type: "SOLVE", mode: "fast" });
  assert.equal(state.solveStatus, "FEASIBLE");
  assert.equal(reduceState(state, { type: "RESET" }).solveStatus, "OPTIMAL");
});

// Independent oracle for a one-hour day. Enumerate the Cartesian product,
// including skips. No solver, validator, pruning or scoring helpers are used.
function reference(input) {
  let best;
  const picked = [];
  function visit(index) {
    if (index === input.tasks.length) {
      let mandatory = 0, priority = 0, value = 0, late = 0, end = 0, gaps = 0;
      for (const a of picked) {
        if (a.task.dependsOn.some(id => !picked.some(b => b.task.id === id && b.end <= a.start))) return;
        mandatory += Number(a.task.mandatory);
        priority += a.task.priority;
        value += a.task.value;
        late += Math.max(0, a.end - a.task.due) * a.task.priority;
        end = Math.max(end, a.end);
      }
      for (const d of input.devices) {
        const jobs = picked.filter(a => a.task.deviceId === d.id).sort((a, b) => a.start - b.start);
        for (let i = 1; i < jobs.length; i++) gaps += Number(jobs[i].start > jobs[i - 1].end);
      }
      const key = picked.map(a => a.task.id + "@08:" + String(a.start - 480).padStart(2, "0") + "#" + a.op).join("|");
      const rank = [-mandatory, -priority, -value, late, end, gaps, key];
      const first = best && rank.findIndex((v, i) => v !== best[i]);
      if (!best || (first >= 0 && rank[first] < best[first])) best = rank;
      return;
    }
    visit(index + 1);
    const task = input.tasks[index];
    const d = input.devices.find(x => x.id === task.deviceId);
    if (d.offline) return;
    for (const op of task.operators) {
      const worker = input.operators.find(x => x.id === op);
      for (let start = 480; start < 540; start += 15) {
        const end = start + task.duration;
        const covers = iv => iv.start <= start && iv.end >= end;
        const clashes = iv => start < iv.end && iv.start < end;
        if (start < task.earliestStart || !d.available.some(covers) ||
            !worker.available.some(covers) || d.maintenance.some(clashes)) continue;
        if (picked.some(b => (op === b.op || d.id === b.task.deviceId) && clashes(b))) continue;
        picked.push({ task, start, end, op });
        visit(index + 1);
        picked.pop();
      }
    }
  }
  visit(0);
  return best;
}

test("10,000 seeded calendars agree on all seven objective levels", () => {
  let seed = 20270101;
  const pick = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
  };
  for (let i = 0; i < 10000; i++) {
    const devices = ["D", "E"].map(id => ({
      id, offline: pick(10) === 0, available: [{ start: 480, end: 540 }],
      maintenance: pick(4) === 0 ? [{ start: 495, end: 510 }] : []
    }));
    const operators = ["X", "Y"].map(id => ({
      id, available: [{ start: 480 + 15 * pick(2), end: 540 - 15 * pick(2) }]
    }));
    const tasks = Array.from({ length: 2 + pick(3) }, (_, j) => ({
      id: String(j), deviceId: devices[pick(2)].id, operators: [["X"], ["Y"], ["X", "Y"]][pick(3)],
      duration: 15 + 15 * pick(2), earliestStart: 480 + 15 * pick(3), due: 495 + 15 * pick(4),
      priority: 1 + pick(3), value: pick(6), mandatory: Boolean(pick(2)),
      dependsOn: j && pick(4) === 0 ? [String(pick(j))] : []
    }));
    const input = { devices, operators, tasks };
    const best = reference(input);
    const result = solveSchedule({ devices, operators, tasks: tasks.slice().reverse() });
    const s = result.score;
    assert.equal(result.status, "OPTIMAL", "case " + i);
    assert.ok(validateSchedule(input, result).valid, "case " + i);
    assert.deepEqual([-s.mandatoryCount, -s.prioritySum, -s.valueSum, s.weightedTardiness,
      s.makespan, s.idleFragments, s.deterministicKey], best, "case " + i);
  }
});

test("default example fits the interactive budget, tiny budgets retain an initial candidate", () => {
  const state = createInitialState();
  assert.equal(state.solveStatus, "OPTIMAL");
  assert.equal(state.score.scheduledCount, 8);
  const result = solveSchedule(twoTasks(), { maxNodes: 1 });
  assert.equal(result.score.scheduledCount, 1);
  assert.equal(result.status, "LIMIT_REACHED");
});

test("import cannot redirect a task to a different available device", () => {
  const input = twoTasks();
  input.devices.push({ ...input.devices[0], id: "other" });
  const state = createInitialState(input);
  const payload = exportState(state);
  payload.schedule.assignments[0].deviceId = "other";
  const imported = reduceState(state, { type: "IMPORT_STATE", payload });
  assert.equal(imported.solveStatus, "INVALID");
  assert.ok(imported.validation.conflicts.some(x => x.type === "DEVICE_MISMATCH"));
  assert.equal(reduceState(imported, { type: "UNDO" }).solveStatus, "OPTIMAL");
});

test("initial offline devices and limited solutions survive reset and history", () => {
  const input = twoTasks();
  input.devices[0].offline = true;
  let state = createInitialState(input);
  assert.equal(state.score.scheduledCount, 0);
  state = reduceState(state, { type: "SET_DEVICE_OFFLINE", deviceId: "D", offline: false });
  assert.equal(state.score.scheduledCount, 2);
  state = reduceState(state, { type: "SOLVE", maxNodes: 1 });
  assert.equal(state.solveStatus, "LIMIT_REACHED");
  const prev = reduceState(state, { type: "UNDO" });
  assert.equal(prev.solveStatus, "OPTIMAL");
  assert.equal(reduceState(prev, { type: "REDO" }).solveStatus, "LIMIT_REACHED");
  assert.equal(reduceState(state, { type: "RESET" }).score.scheduledCount, 0);
});

test("the same node budget reproduces the search and never mutates the input", () => {
  const input = twoTasks();
  const before = structuredClone(input);
  for (const mode of ["exact", "fast"]) {
    for (const maxNodes of [0, 1, 5, 50]) {
      const run = () => {
        const { assignments, status, stats, score } = solveSchedule(input, { mode, maxNodes });
        return { assignments, status, nodes: stats.nodesExplored, score };
      };
      assert.deepEqual(run(), run());
    }
  }
  assert.deepEqual(input, before);
});

test("only a completed exact solve can show an optimality badge", () => {
  const state = createInitialState(twoTasks());
  assert.equal(scheduleLabel(state), "已证明最优");
  for (const [action, label] of [
    [{ type: "SOLVE", mode: "fast" }, "可行方案"],
    [{ type: "SOLVE", maxMs: 0 }, "搜索已达上限"],
    [{ type: "IMPORT_STATE", payload: exportState(state) }, "导入方案"],
    [{ type: "APPLY_MANUAL_MOVE", taskId: "A", newStart: 540, operatorId: "X" }, "人工调整"]
  ]) {
    assert.equal(scheduleLabel(reduceState(state, action)), label);
  }
  assert.equal(scheduleLabel({ ...state, validation: { valid: false } }), "存在冲突");
  assert.equal(scheduleLabel({ ...state, normalizeErrors: ["bad"] }), "数据错误");
});
