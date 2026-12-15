// Which stopped agents hold their queue, from the statuses read on the last tick.
// A turn the person cut reads as `working` → `idle`; one that ended by itself
// reads as `working` → `done`, so only the first holds anything back. Only this
// file's logic, so node can test it (pause.test.mjs).

// seen: Map terminal → status read last tick (kept to the terminals read now);
// paused: {terminal: at}; agents: [{terminal, app, status}] for `waiting`;
// waiting: Set of terminals that still have queue items and a live pane. A hold
// outlives nothing else, so a hold with nothing to send, or a pane that is gone,
// is dropped. Returns `paused` itself when nothing changed.
export function pauseStep(seen, paused, agents, waiting) {
  const next = { ...paused };
  let changed = false;
  for (const terminal of Object.keys(next)) {
    if (waiting.has(terminal)) continue;
    delete next[terminal];
    changed = true;
  }
  // A status read now says where that agent is; one from a queue it no longer
  // holds would turn a fresh `idle` into a phantom stop.
  for (const terminal of [...seen.keys()]) if (!waiting.has(terminal)) seen.delete(terminal);
  for (const agent of agents) {
    // Only an agent reports a status; a shell is never "stopped".
    if (!agent.app) continue;
    const was = seen.get(agent.terminal);
    seen.set(agent.terminal, agent.status);
    if (was === "working" && agent.status === "idle") {
      next[agent.terminal] = Date.now();
      changed = true;
    } else if (agent.status === "working" && next[agent.terminal]) {
      // Started again by hand: the queue may go on.
      delete next[agent.terminal];
      changed = true;
    }
  }
  return changed ? next : paused;
}
