import {sample,schedule,validate} from "./src/calendar.js"
const data=[]
for(const n of [4,20,80,300,1000]){
  const input=sample(n)
  for(const method of ["greedy","local","neighborhood",...(n<=20?["exact"]:[])]){
    const start=performance.now()
    const {rows,status,value,late,visited}=schedule(input,{method,budget:n<=20?3000:4})
    const elapsedMs=performance.now()-start
    if(validate(input,rows).length)throw Error("invalid output")
    data.push({n,method,status,assigned:rows.length,value,late,visited,elapsedMs})
  }
}
console.log(JSON.stringify({node:process.version,platform:process.platform,data},null,2))
