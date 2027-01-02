import { reduceState } from "./state.js"
self.onmessage=({data})=>self.postMessage(reduceState(data.state,data.action))
