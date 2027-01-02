"""Optional CP-SAT oracle for the original one-hour, seven-level model."""
import json
from pathlib import Path
import random
import subprocess
from ortools.sat.python import cp_model


def bounds(a):
    return a["start"], a["end"]


def solve(case):
    model = cp_model.CpModel()
    options = []
    for t in case["tasks"]:
        d = next(x for x in case["devices"] if x["id"] == t["deviceId"])
        for p in case["operators"]:
            if p["id"] not in t["operators"] or d["offline"]:
                continue
            for at in range(t["earliestStart"], 540, 15):
                end = at + t["duration"]
                if any(not any(i["start"] <= at and end <= i["end"] for i in x["available"])
                       for x in (p, d)):
                    continue
                if any(i["start"] < end and at < i["end"] for i in d["maintenance"]):
                    continue
                options.append((t, p["id"], at, end, model.new_bool_var(str(len(options)))))
    for i,(t,p,a,b,x) in enumerate(options):
        for u,q,c,d,y in options[:i]:
            if t == u or (a < d and c < b and (p == q or t["deviceId"] == u["deviceId"])):
                model.add(x+y <= 1)
        for dep in t["dependsOn"]:
            model.add(x <= sum(y for u,_,_,d,y in options if u["id"] == dep and d <= a))

    class Collector(cp_model.CpSolverSolutionCallback):
        best = None

        def on_solution_callback(self):
            picked = [(t,p,a,b) for t,p,a,b,x in options if self.value(x)]
            gaps = 0
            for dev in case["devices"]:
                seq = sorted((a,b) for t,_,a,b in picked if t["deviceId"] == dev["id"])
                gaps += sum(a > b for (_,b),(a,_) in zip(seq,seq[1:]))
            rank = [-sum(t[k] for t,_,_,_ in picked) for k in ("mandatory","priority","value")]
            rank += [sum(max(0,b-t["due"])*t["priority"] for t,_,_,b in picked),
                     max((b for _,_,_,b in picked), default=0),gaps,
                     "|".join(f'{t["id"]}@08:{a-480:02d}#{p}' for t,p,a,b in picked)]
            if self.best is None or rank < self.best:
                self.best = rank

    solver = cp_model.CpSolver()
    solver.parameters.enumerate_all_solutions = True
    solver.parameters.num_search_workers = 1
    record = Collector()
    if solver.solve(model,record) != cp_model.OPTIMAL:
        raise ValueError("incomplete enumeration")
    return record.best


def example(rng):
    iv = [{"start":480,"end":540}]
    devices = [dict(id=i,available=iv,offline=rng.random()<.1,
                    maintenance=[dict(start=495,end=510)] if rng.random()<.25 else []) for i in "DE"]
    operators = [dict(id=i,available=iv) for i in "XY"]
    tasks = [dict(id=str(i),deviceId=rng.choice("DE"),operators=rng.choice([["X"],["X","Y"]]),
                  earliestStart=rng.choice([480,495,510]),duration=rng.choice([15,30]),due=rng.choice([495,525]),
                  priority=rng.randint(1,3),value=rng.randrange(6),mandatory=rng.choice([True,False]),
                  dependsOn=[str(i-1)] if i and rng.random()<.3 else []) for i in range(rng.randint(2,4))]
    return dict(devices=devices,operators=operators,tasks=tasks)


if __name__ == "__main__":
    rng = random.Random(1701)
    cases = [example(rng) for _ in range(100)]
    script = """
    import {solveSchedule} from './src/scheduler.js'
    import fs from 'node:fs'
    console.log(JSON.stringify(JSON.parse(fs.readFileSync(0)).map(input=>{
      const {status,score:s}=solveSchedule(input)
      if(status!=='OPTIMAL')throw Error(status)
      return [-s.mandatoryCount,-s.prioritySum,-s.valueSum,s.weightedTardiness,s.makespan,s.idleFragments,s.deterministicKey]
    })))
    """
    found = json.loads(subprocess.check_output(["node","--input-type=module","-e",script],
                       cwd=Path(__file__).resolve().parents[1],input=json.dumps(cases).encode()))
    for i,case in enumerate(cases):
        rank = solve(case)
        if rank != found[i]:
            raise AssertionError((i,rank,found[i]))
    print(f"{len(cases)} calendars agree on seven levels (CP-SAT complete enumeration)")
