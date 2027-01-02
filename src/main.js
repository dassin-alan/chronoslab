/**
 * Application entry — wires state, UI, import/export.
 */

import { createInitialState, reduceState, exportState } from "./state.js";
import { serializeState, importState } from "./storage.js";
import { mountApp } from "./ui.js";

// Expose storage helpers for export button without circular imports
window.__chronosStorage = { serializeState, exportState, importState };

let state;
let ui;

function getState() {
  return state;
}

let worker
const notice=document.getElementById("solver-state")
function stop(){
  worker?.terminate()
  worker=null
  document.getElementById("app").inert=false
  document.getElementById("stop").hidden=true
}
document.getElementById("stop").onclick=()=>{
  stop()
  notice.textContent="已取消，保留上次排程"
}
function dispatch(action) {
  if(worker) return
  if(typeof Worker!=="undefined"&&["SOLVE","SET_DEVICE_OFFLINE","SET_TASK_PRIORITY","SHIFT_MAINTENANCE","RESET"].includes(action?.type)){
    const current=new Worker(new URL("./solver-worker.js",import.meta.url),{type:"module"})
    worker=current
    document.getElementById("app").inert=true
    document.getElementById("stop").hidden=false
    notice.textContent="正在求解…"
    current.onmessage=({data})=>{
      if(current!==worker)return
      stop()
      state=data
      notice.textContent=state.lastError?.message||"已完成"
      ui.render()
    }
    current.onerror=()=>{
      if(current!==worker)return
      stop()
      notice.textContent="后台求解失败，保留上次排程"
    }
    current.postMessage({state,action})
    return
  }
  // Intercept bogus IMPORT with null from UI race — real import goes through payload
  if (action?.type === "IMPORT_STATE" && action.payload == null) {
    state = {
      ...state,
      lastError: { message: action._error || "导入失败" }
    };
    ui.render();
    return;
  }

  try {
    state = reduceState(state, action);
  } catch (err) {
    console.error(err);
    state = {
      ...state,
      lastError: { message: err.message || String(err) },
      status: "error"
    };
  }
  ui.render();
}

function boot() {
  const root = document.getElementById("app");
  if (!root) {
    document.body.textContent = "缺少 #app 根节点";
    return;
  }

  try {
    state = createInitialState();
  } catch (err) {
    root.textContent = `初始化失败: ${err.message}`;
    console.error(err);
    return;
  }

  // Optional: show last known test summary from localStorage (display only)
  try {
    const raw = localStorage.getItem("chronoslab-test-summary");
    if (raw) {
      const summary = JSON.parse(raw);
      state = reduceState(state, { type: "SET_TEST_SUMMARY", summary });
    }
  } catch {
    /* ignore */
  }

  ui = mountApp(root, getState, dispatch);
  ui.render();

  window.addEventListener("chronos-import-error", (e) => {
    state = {
      ...state,
      lastError: { message: `导入失败: ${e.detail}` }
    };
    ui.render();
  });

  // Keyboard: Ctrl+Z / Ctrl+Y
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      dispatch({ type: "UNDO" });
    }
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.key.toLowerCase() === "y" ||
        (e.key.toLowerCase() === "z" && e.shiftKey))
    ) {
      e.preventDefault();
      dispatch({ type: "REDO" });
    }
  });
}

boot();
