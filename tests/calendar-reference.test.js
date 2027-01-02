import {test} from 'node:test'
import assert from 'node:assert/strict'
import {schedule,validate,sample} from '../src/calendar.js'

// Independent discrete-time oracle. Reserve individual ticks instead of
// comparing interval endpoints or sharing candidate generation with the solver.
function rank(input,rows,prior) {
  const used=new Set(), assignment=new Map(rows.map(r=>[r.id,r]))
  if(assignment.size!==rows.length)return null
  let score=0, late=0
  for(const row of rows){
    const job=input.tasks.find(t=>t.id===row.id)
    if(!job||input.offline.includes(job.device)||input.cancelled.includes(row.id))return null
    if(!job.people.includes(row.person)||row.at<job.start||row.end>job.end||
       !Number.isInteger(row.at)||row.end!==row.at+job.duration)return null
    const shifts=input.shifts[row.person]
    if(shifts&&!shifts.some(([a,b])=>a<=row.at&&b>=row.end))return null
    if(job.after){
      const parent=assignment.get(job.after)
      if(!parent||row.at<parent.end+job.minLag||row.at>parent.end+job.maxLag)return null
    }
    for(const resource of [job.device,job.room,job.aux,row.person]){
      const until=row.end+(resource===job.device?job.cooldown:0)
      for(let tick=row.at;tick<until;tick++){
        const token=JSON.stringify([resource,tick])
        if(used.has(token)||input.maintenance.some(m=>m.resource===resource&&m.start<=tick&&tick<m.end))return null
        used.add(token)
      }
    }
    score+=job.priority
    late+=job.priority*Math.max(0,row.end-job.due)
  }
  const changed=prior.filter(old=>!rows.some(r=>r.id===old.id&&r.at===old.at&&r.person===old.person)).length
  return [-score,-rows.length,late,changed]
}

function exhaustive(input,prior) {
  const choices=input.tasks.map(t=>{
    const list=[null]
    for(const person of t.people)for(let end=t.start+t.duration;end<=t.end;end++){
      list.push({id:t.id,person,at:end-t.duration,end})
    }
    return list
  })
  let best
  const count=choices.reduce((n,c)=>n*c.length,1)
  for(let k=0;k<count;k++){
    let x=k
    const rows=[]
    for(const list of choices){
      const row=list[x%list.length]
      x=Math.floor(x/list.length)
      if(row)rows.push(row)
    }
    const current=rank(input,rows,prior)
    if(!current)continue
    const at=best?best.findIndex((v,i)=>v!==current[i]):-1
    if(!best||(at>=0&&current[at]<best[at]))best=current
  }
  return best
}

test('256 two-day calendars agree on constraints and the complete four-part objective',()=>{
  let seed=20270102,overnight=0
  const draw=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n)}
  for(let i=0;i<256;i++){
    const input=sample(3)
    input.maintenance=i%3?[]:[{resource:'D0',start:97,end:99}]
    input.shifts={P0:[[90,96],[97,105]]}
    if(i%7===0)input.offline=['D1']
    if(i%11===0)input.cancelled=['T0']
    for(const [j,t] of input.tasks.entries()){
      t.start=93+draw(6)
      t.duration=1+draw(3)
      t.end=t.start+t.duration+draw(3)
      t.priority=1+draw(4)
      t.due=t.start+draw(4)
      t.device='D'+draw(2)
      t.room='R'+draw(2)
      t.aux='A'+draw(2)
      t.people=draw(2)?['P0','P1']:['P1']
      t.cooldown=draw(3)
      t.after=j>0&&draw(2)?'T'+(j-1):null
      t.minLag=draw(2);t.maxLag=t.minLag+draw(3)
    }
    if(i%2)input.tasks.reverse()
    const prior=input.tasks.slice(0,2).map(t=>({id:t.id,at:t.start,person:'P1'}))
    const expected=exhaustive(input,prior)
    for(const method of ['exact','greedy','local','neighborhood']){
      const result=schedule(input,{method,prior})
      assert.deepEqual(rank(input,result.rows,prior),result.rank,'invalid schedule or score at '+i)
      if(method==='exact'){
        assert.equal(result.status,'OPTIMAL')
        assert.deepEqual(result.rank,expected,'example '+i)
        if(result.rows.some(r=>r.at<96&&r.end>96))overnight++
      }else assert.equal(result.status,'FEASIBLE')
    }
  }
  assert.ok(overnight>0)
})

test('reject an edited finish time instead of silently recomputing it',()=>{
  const input=sample(1), row=schedule(input).rows[0]
  assert.deepEqual(validate(input,[row]),[])
  assert.deepEqual(validate(input,[{...row,end:row.end+10}]),[[row.id,'duration']])
})

test('invalid calendars cannot silently disable maintenance or gap constraints',()=>{
  const input=sample(2)
  assert.throws(()=>schedule({...input,maintenance:[{resource:'D0',start:38,end:32}]}))
  assert.throws(()=>schedule({...input,shifts:{P0:[[34,33]]}}))
  input.tasks[1].after=''
  assert.throws(()=>schedule(input))
})