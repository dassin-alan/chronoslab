// Rolling calendar. One tick is fifteen minutes, measured from midnight on day 1.
export function sample(count) {
  const days = Math.max(2, Math.ceil(count / 45))
  const tasks = Array.from({length:count}, (_, i) => {
    const start = Math.floor(i / 45)*96 + 32 + i%6
    return {
      id:"T"+i, start, end:start+36, duration:2+(i*7)%6, due:start+10,
      device:"D"+i%6, room:"R"+i%4, aux:"A"+i%5, cooldown:i%2,
      people:["P"+i%7,"P"+(i+1)%7], priority:1+(7*i)%9,
      after:i%6===5?"T"+(i-1):null, minLag:1, maxLag:12
    }
  })
  return {days,tasks,offline:[],cancelled:[],maintenance:[{resource:"D2",start:34,end:42}],
          shifts:{P6:[[32,62],[128,160]]}}
}

function model(input){
  const byId=new Map(), horizon=input.days*96
  if(!Number.isSafeInteger(input.days)||input.days<1||input.days>366)throw Error("invalid horizon")
  const identifier=id=>typeof id==="string"&&id.trim().length>0
  const range=(lo,hi)=>Number.isSafeInteger(lo)&&Number.isSafeInteger(hi)&&lo>=0&&lo<hi&&hi<=horizon
  for(const m of input.maintenance){
    if(!identifier(m.resource)||!range(m.start,m.end))throw Error("invalid maintenance interval")
  }
  for(const [person,windows] of Object.entries(input.shifts)){
    if(!identifier(person)||!Array.isArray(windows)||
       windows.some(w=>!Array.isArray(w)||w.length!==2||!range(w[0],w[1])))throw Error("invalid shift")
  }
  for(const t of input.tasks){
    if(![t.id,t.device,t.room,t.aux].every(identifier)||
       !Array.isArray(t.people)||!t.people.every(identifier)||
       (t.after!=null&&!identifier(t.after)))throw Error("invalid resource or dependency")
    if(!t.id||byId.has(t.id)||!t.people.length||!t.device||!t.room||!t.aux||
       ![t.start,t.end,t.duration,t.due,t.priority,t.cooldown,t.minLag,t.maxLag].every(Number.isSafeInteger)||
       t.start<0||t.end>horizon||t.end<=t.start||t.duration<1||t.cooldown<0||t.priority<1||
       t.minLag<0||t.maxLag<t.minLag)throw Error("invalid task")
    byId.set(t.id,t)
  }
  const ordered=[],active=new Set(),done=new Set()
  function visit(t){
    if(!t||active.has(t.id))throw Error("cycle or missing dependency")
    if(done.has(t.id))return
    active.add(t.id)
    if(t.after)visit(byId.get(t.after))
    active.delete(t.id);done.add(t.id);ordered.push(t)
  }
  input.tasks.forEach(visit)
  return {byId,ordered,horizon}
}

function spans(t,r){
  return [t.device,t.room,t.aux,r.person].map(resource=>({
    resource, start:r.at, end:r.at+t.duration+(resource===t.device?t.cooldown:0)
  }))
}
const overlap=(a,b)=>a.start<b.end && a.end>b.start
function reasons(input,t,r,placed,busy) {
  const issues=[],end=r.at+t.duration
  if(r.end!==undefined&&r.end!==end)issues.push("duration")
  if(!Number.isInteger(r.at)||r.at<t.start||end>t.end)issues.push("window")
  if(!t.people.includes(r.person))issues.push("qualification")
  if(input.cancelled.includes(t.id)||input.offline.includes(t.device))issues.push("unavailable")
  const shifts=Object.hasOwn(input.shifts,r.person)?input.shifts[r.person]:undefined
  if(shifts&&!shifts.some(([lo,hi])=>lo<=r.at&&end<=hi))issues.push("shift")
  if(t.after){
    const previous=placed.get(t.after)
    if(!previous||r.at-previous.end<t.minLag||r.at-previous.end>t.maxLag)issues.push("dependency")
  }
  for(const s of spans(t,r)){
    if(input.maintenance.some(b=>s.resource===b.resource&&overlap(b,s)))issues.push("maintenance")
    if(busy.get(s.resource)?.some(b=>overlap(b,s)))issues.push("conflict:"+s.resource)
  }
  return issues
}

function add(t,r,placed,busy){
  placed.set(t.id,{...r,end:r.at+t.duration})
  for(const s of spans(t,r)){
    if(!busy.has(s.resource))busy.set(s.resource,[])
    busy.get(s.resource).push(s)
  }
}
export function validate(input,rows){
  const {byId,ordered}=model(input), issues=[],placed=new Map(),busy=new Map(), selected=new Map()
  for(const r of rows){
    if(!byId.has(r.id)||selected.has(r.id))issues.push([r.id,"unknown or repeated"])
    selected.set(r.id,r)
  }
  for(const t of ordered)if(selected.has(t.id)){
    const r=selected.get(t.id)
    for(const issue of reasons(input,t,r,placed,busy))issues.push([t.id,issue])
    add(t,r,placed,busy)
  }
  return issues
}

export function schedule(input,{method="greedy",budget=20000,prior=[]}={}){
  const {byId,ordered}=model(input)
  if(!["greedy","local","neighborhood","exact"].includes(method)||
      !Number.isSafeInteger(budget)||budget<0)throw Error("invalid method or budget")
  if(method==="exact"&&ordered.length>30)throw Error("use a heuristic above 30 jobs")
  const old=new Map(prior.map(r=>[r.id,r]))
  let best=null, visited=0, limited=false
  const curve=[]
  function consider(placed){
    const rows=[...placed.values()]
    let value=0,late=0,changed=0
    for(const row of rows){
      const t=byId.get(row.id), previous=old.get(row.id)
      value+=t.priority
      late+=Math.max(0,row.end-t.due)*t.priority
      if(previous&&(previous.at!==row.at||previous.person!==row.person))changed++
    }
    for(const id of old.keys())if(!placed.has(id))changed++
    const rank=[-value,-rows.length,late,changed]
    const d=best?rank.findIndex((v,i)=>v!==best.rank[i]):-1
    if(!best||(d>=0&&rank[d]<best.rank[d])){
      best={rows,rank,value,late,changed}
      curve.push([visited,value,late])
    }
  }
  function* options(t,placed,busy){
    if(input.cancelled.includes(t.id)||input.offline.includes(t.device))return
    if(t.after&&!placed.has(t.after))return
    for(let at=t.start;at+t.duration<=t.end;at++)for(const person of t.people){
      const r={id:t.id,at,person}
      if(!reasons(input,t,r,placed,busy).length)yield r
    }
  }
  function build(order,keep=[]){
    const placed=new Map(),busy=new Map()
    for(const r of keep)add(byId.get(r.id),r,placed,busy)
    for(const t of order){
      if(placed.has(t.id))continue
      const r=options(t,placed,busy).next().value
      if(r)add(t,r,placed,busy)
    }
    consider(placed)
  }
  build(ordered)
  if(method==="local"||method==="neighborhood"){
    const priority=[...ordered].sort((a,b)=>b.priority-a.priority)
    build(model({...input,tasks:priority}).ordered)
    for(let i=0;i<Math.min(budget,ordered.length,32);i++){
      visited++
      const pivot=ordered[i], remove=new Set([pivot.id])
      if(method==="neighborhood")for(const t of ordered)
        if(t.device===pivot.device||t.room===pivot.room)remove.add(t.id)
      for(const t of ordered)if(remove.has(t.after))remove.add(t.id)
      const keep=best.rows.filter(r=>!remove.has(r.id))
      const order=model({...input,tasks:[pivot,...priority.filter(t=>t!==pivot)]}).ordered
      // Reinsert all missing tasks. Frozen rows never depend on removed tasks.
      build(order,keep)
    }
  }
  if(method==="exact"){
    const placed=new Map(),busy=new Map(),remaining=[...ordered.map(t=>t.priority),0]
    for(let i=ordered.length-1;i>=0;i--)remaining[i]+=remaining[i+1]
    function search(i,value){
      if(visited>=budget){limited=true;return}
      visited++
      if(value+remaining[i]<best.value)return
      if(i===ordered.length){consider(placed);return}
      const t=ordered[i]
      for(const r of options(t,placed,busy)){
        add(t,r,placed,busy)
        search(i+1,value+t.priority)
        placed.delete(t.id)
        for(const s of spans(t,r))busy.get(s.resource).pop()
        if(limited)return
      }
      search(i+1,value)
    }
    search(0,0)
  }
  const issues=validate(input,best.rows)
  if(issues.length)throw Error(JSON.stringify(issues))
  return {...best,curve,visited,status:limited?"LIMIT_REACHED":method==="exact"?"OPTIMAL":"FEASIBLE"}
}
