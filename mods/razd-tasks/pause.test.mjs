// node --test pause.test.mjs  (from this folder)
import { test } from "node:test";
import assert from "node:assert/strict";
import { pauseStep } from "./pause.js";

const agent = (status) => ({ terminal: "t1", app: "omp", status });
const waiting = new Set(["t1"]);

test("a turn cut by hand (working → idle) holds the queue", () => {
  const seen = new Map();
  assert.deepEqual(pauseStep(seen, {}, [agent("working")], waiting), {});
  assert.deepEqual(Object.keys(pauseStep(seen, {}, [agent("idle")], waiting)), ["t1"]);
});

test("a turn that ended by itself (working → done) holds nothing", () => {
  const seen = new Map();
  pauseStep(seen, {}, [agent("working")], waiting);
  assert.deepEqual(pauseStep(seen, {}, [agent("done")], waiting), {});
});

test("an agent already idle when the panel saw it first is not a stop", () => {
  assert.deepEqual(pauseStep(new Map(), {}, [agent("idle")], waiting), {});
});

test("a hold is let go once the agent works again, and when nothing waits for it", () => {
  assert.deepEqual(pauseStep(new Map([["t1", "idle"]]), { t1: 1 }, [agent("working")], waiting), {});
  assert.deepEqual(pauseStep(new Map([["t1", "idle"]]), { t1: 1 }, [], new Set()), {});
});

test("a status from a queue the terminal no longer holds does not count as a stop", () => {
  const seen = new Map([["t1", "working"]]);
  const paused = pauseStep(seen, {}, [], new Set());
  assert.deepEqual(paused, {});
  // Same agent seen again, now idle: the old `working` must not turn it into a stop.
  assert.deepEqual(pauseStep(seen, paused, [agent("idle")], waiting), {});
});

test("a shell never holds, and an unchanged map is the same object back", () => {
  const paused = {};
  const shell = { terminal: "t1", app: null, status: null };
  assert.equal(pauseStep(new Map([["t1", "working"]]), paused, [shell], waiting), paused);
});
