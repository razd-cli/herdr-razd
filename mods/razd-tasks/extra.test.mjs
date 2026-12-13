// node --test extra.test.mjs  (from this folder)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseExtra, extraText, rowError } from "./extra.js";

test("parseExtra: a JSON Taskfile keeps names, descriptions and commands", () => {
  assert.deepEqual(parseExtra(JSON.stringify({ version: "3", tasks: { hi: { desc: "d", cmds: ["echo hi"] } } })), {
    rows: [{ name: "hi", desc: "d", cmds: ["echo hi"] }],
  });
});

test("parseExtra: empty or absent text is an empty list; hand-written YAML is null", () => {
  assert.deepEqual(parseExtra(null), { rows: [] });
  assert.deepEqual(parseExtra("  \n"), { rows: [] });
  assert.equal(parseExtra('version: "3"\ntasks:\n  hi:\n    cmds: [echo hi]\n'), null);
});

test("extraText round-trips through parseExtra, with cmd as a one-command list", () => {
  const rows = [{ name: "a b", desc: "", cmds: ["echo one", 'echo "two"'] }];
  assert.deepEqual(parseExtra(extraText(rows)), { rows: [{ name: "a b", cmds: ["echo one", 'echo "two"'] }] });
  assert.equal(JSON.parse(extraText([{ name: "x", cmds: [] }])).version, "3");
});

test("rowError: needs a name, and no name twice", () => {
  assert.equal(rowError([{ name: "a" }, { name: "b" }]), null);
  assert.match(rowError([{ name: "" }]), /name/);
  assert.match(rowError([{ name: "a" }, { name: "a" }]), /twice/);
});
