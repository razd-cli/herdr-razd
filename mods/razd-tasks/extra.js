// Taskfile v3 written as JSON: JSON is valid YAML, so `task` reads it, and the form
// can rewrite the whole file without a YAML dependency. Only this file's logic, so
// node can test it (extra.test.mjs).

export const EXTRA = "Taskfile.extra.yml";

// {rows: [{name, desc?, cmds: []}]}, or null for a file the panel did not write
// (hand-written YAML): its tasks still list through `task`, but the form must not
// rewrite it from an empty row list.
export function parseExtra(text) {
  if (text === null || text === undefined || !text.trim()) return { rows: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const tasks = data && typeof data.tasks === "object" && data.tasks ? data.tasks : {};
  return {
    rows: Object.entries(tasks).map(([name, t]) => ({
      name,
      ...(typeof t?.desc === "string" && t.desc ? { desc: t.desc } : {}),
      cmds: (Array.isArray(t?.cmds) ? t.cmds : t?.cmd ? [t.cmd] : []).map(String),
    })),
  };
}

export function extraText(rows) {
  const tasks = Object.fromEntries(rows.map((r) => [r.name, { ...(r.desc ? { desc: r.desc } : {}), cmds: r.cmds }]));
  return JSON.stringify({ version: "3", tasks }, null, 2) + "\n";
}

// What the form refuses: a row with no name, or a name used twice.
export function rowError(rows) {
  const seen = new Set();
  for (const r of rows) {
    if (!r.name) return "Every task needs a name";
    if (seen.has(r.name)) return `"${r.name}" is used twice`;
    seen.add(r.name);
  }
  return null;
}
