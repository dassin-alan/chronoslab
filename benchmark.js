import {sample,schedule,validate} from "./src/calendar.js"
import {cpus,totalmem} from "node:os"
import {deepStrictEqual} from "node:assert"

const data=[]
for(const n of [4,20,80,300,1000]){
  const input=sample(n)
  const prior=schedule(input).rows
  input.offline=["D2"]
  for(const method of ["greedy","local","neighborhood",...(n<=20?["exact"]:[])]){
    const elapsed=[],budget=n<=20?3000:4
    let reference
    for(let trial=0;trial<5;trial++){
      const start=performance.now()
      const {rows,status,value,late,changed,visited}=schedule(input,{method,budget,prior})
      elapsed.push(performance.now()-start)
      deepStrictEqual(validate(input,rows),[])
      const record={n,method,budget,status,assigned:rows.length,value,late,changed,visited}
      if(reference)deepStrictEqual(record,reference)
      reference=record
    }
    const sorted=elapsed.toSorted((a,b)=>a-b)
    data.push({...reference,elapsedMs:elapsed,medianMs:sorted[2]})
  }
}
console.log(JSON.stringify({
  node:process.version,platform:process.platform,cpu:cpus()[0]?.model,ramBytes:totalmem(),
  scenario:"Deterministic sample(n), remove D2 after publishing the greedy calendar. Five in-process trials per strategy.",
  data
},null,2))