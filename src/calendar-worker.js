import { sample, schedule } from "./calendar.js"
self.onmessage=({data:{n,outage}})=>{
  const input=sample(n)
  const baseline=schedule(input)
  if(outage)input.offline=["D2"]
  for(const method of ["greedy","local","neighborhood",...(n<=30?["exact"]:[])]){
    const start=performance.now()
    const result=schedule(input,{method,budget:method==="exact"?5000:8,prior:baseline.rows})
    self.postMessage({method,input,result,ms:Math.round(performance.now()-start)})
  }
  self.postMessage({done:true})
}
