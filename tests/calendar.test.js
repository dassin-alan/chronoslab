import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schedule, validate, sample } from '../src/calendar.js'

test('overnight, cooldown, lag, cross-resource conflicts',()=>{
 const s=sample(6)
 for(const method of ['greedy','local','neighborhood','exact']){
   const result=schedule(s,{method,budget:500})
   assert.deepEqual(validate(s,result.rows),[])
   assert.deepEqual(schedule(s,{method,budget:500}).rows,result.rows)
 }
 const t=s.tasks[0]
 t.start=95;t.duration=3;t.end=110
 const row={id:t.id,at:95,person:t.people[0]}
 assert.deepEqual(validate(s,[row]),[])
 assert.ok(validate(s,[row,row]).length)
 assert.equal(schedule(s,{method:'exact',budget:0}).status,'LIMIT_REACHED')
 assert.throws(()=>schedule({...s,tasks:[t,t]}))
})
test('offline equipment and cancelled prerequisites never appear',()=>{
 const input=sample(25)
 input.offline=[input.tasks[0].device]
 input.cancelled=[input.tasks[1].id]
 const r=schedule(input)
 assert.ok(r.rows.length>0)
 assert.deepEqual(validate(input,r.rows),[])
 assert.ok(!r.rows.some(x=>x.id===input.tasks[1].id))
})
test('conflicts, gap bounds, shifts and budgeted search',()=>{
 const s=sample(6)
 const t=s.tasks[0],u=s.tasks[1]
 const a={id:t.id,at:t.start,person:t.people[0]}
 u.room=t.room
 const b={id:u.id,at:t.start+1,person:u.people[0]}
 assert.ok(validate(s,[a,b]).some(([,v])=>v==='conflict:'+t.room))
 u.after=t.id
 assert.ok(validate(s,[a,b]).some(([,v])=>v==='dependency'))
 s.shifts[a.person]=[[0,4]]
 assert.ok(validate(s,[a]).some(([,v])=>v==='shift'))
 const d=sample(2)
 for(const task of d.tasks){task.end=task.start+task.duration;task.people=['P0']}
 const exact=schedule(d,{method:'exact'})
 assert.equal(exact.status,'OPTIMAL')
 assert.equal(exact.value,Math.max(...d.tasks.map(t=>t.priority)))
})
