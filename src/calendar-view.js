const byId=id=>document.getElementById(id)
let worker
function finish(label){
  worker?.terminate()
  worker=null
  byId("cancel").disabled=true
  byId("progress").textContent=label
}
byId("cancel").onclick=()=>finish("已取消，保留已完成的结果")
function start(){
  finish("计算中…")
  byId("cancel").disabled=false
  const main=document.querySelector("main")
  main.replaceChildren()
  const current=new Worker(new URL("./calendar-worker.js",import.meta.url),{type:"module"})
  worker=current
  current.onerror=()=>{if(worker===current)finish("求解出错")}
  current.onmessage=({data})=>{
    if(worker!==current)return
    if(data.done){finish("计算完成");return}
    const {method,input,result,ms}=data, {rows,curve}=result
    const panel=document.createElement("section")
    function add(tag,text){
      const node=document.createElement(tag)
      node.textContent=text
      panel.append(node)
      return node
    }
    add("header",method.toUpperCase()+" / "+result.status+" / "+ms+" ms")
    add("h2","已排 "+rows.length+" / "+input.tasks.length+" · 优先级 "+result.value)
    add("p","加权延迟 "+result.late+" 格 · 变更 "+result.changed+" 项 · 搜索步数 "+result.visited)
    const tasks=new Map(input.tasks.map(t=>[t.id,t]))
    for(const device of new Set(input.tasks.map(t=>t.device))){
      const group=rows.filter(r=>tasks.get(r.id).device===device)
      const lane=add("div",device+" · "+group.length+" 项")
      lane.className="row"
      const track=document.createElement("div")
      track.className="track"
      for(const r of group){
        const t=tasks.get(r.id),bar=document.createElement("i")
        bar.title=[t.id,r.person,"格 "+r.at+"–"+r.end,t.after?"依赖 "+t.after:""].join(" / ")
        bar.style.left=r.at/(input.days*96)*100+"%"
        bar.style.width=t.duration/(input.days*96)*100+"%"
        if(r.end>t.due)bar.className="late"
        track.append(bar)
      }
      lane.append(track)
    }
    add("p","人员负荷（小时） "+[...new Set(rows.map(r=>r.person))].sort().map(p=>p+" "+rows.filter(r=>r.person===p).reduce((sum,r)=>sum+(r.end-r.at)/4,0)).join(" · "))
    add("small","改进轨迹（步数 / 优先级 / 延迟） "+curve.map(c=>c.join(" / ")).join(" → "))
    main.append(panel)
  }
  current.postMessage({n:Number(byId("count").value),outage:byId("outage").checked})
}
byId("go").onclick=start
start()
