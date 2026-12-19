/* ---------------- frame coalescing and debouncing (pure, no DOM) ----------------
   Item 51: work that follows high-rate events (crosshair moves, resize notifications) runs at most
   once per animation frame, with the latest argument. The frame and timer sources are injected so
   tests drive them by hand (tests/hotpath.test.js); in the page they default to the browser's. */

/** fn(arg) at most once per frame, with the last arg pushed before that frame.
    push(arg) asks for it; `queued` says whether a frame is waiting. */
export function frameCoalescer(fn, raf = null){
  let queued = false, arg;
  const frame = cb => (raf || globalThis.requestAnimationFrame)(cb);
  const run = () => { queued = false; const a = arg; arg = undefined; fn(a); };
  return {
    push(a){ arg = a; if(!queued){ queued = true; frame(run); } },
    get queued(){ return queued; },
  };
}

/** fn() once `ms` after the last call (a burst of calls costs one run). */
export function trailing(fn, ms, setTimer = null, clearTimer = null){
  let h = null;
  const set = setTimer || ((f, t) => globalThis.setTimeout(f, t));
  const clear = clearTimer || (x => globalThis.clearTimeout(x));
  return () => {
    if(h != null) clear(h);
    h = set(() => { h = null; fn(); }, ms);
  };
}
