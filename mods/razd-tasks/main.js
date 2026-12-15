// Tasks from the space's Razdfile.yml (Taskfile.yml when there is no Razdfile),
// run in a shell pane of the active space.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { spaces, panes, terminals, focused, exec, hc, readTextFile, writeTextFile, home, theme, checking, run, props, window, shared, setShared, settings, layout, nextCommand, openOverlay, closeOverlay } from "herdr";
import { EXTRA, parseExtra, extraText, rowError } from "./extra.js";
import { pauseStep } from "./pause.js";

const FILES = ["Razdfile.yml", "Razdfile.yaml", "Taskfile.yml", "Taskfile.yaml"];
// Tasks that belong to no project: the person's own file in ~.
const GLOBAL = [".razd/Razdfile.yml", ".razd/Razdfile.yaml"];
const DEPTH = 5;
const FILE_RE = /(Razdfile|Taskfile)\.ya?ml$/;

const parent = (dir) => dir.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// dir is the focused pane's folder; on is its space's machine.
function location() {
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active) ?? null;
  const dir = (pane?.cwd ?? f?.cwd ?? space?.folder ?? "").replace(/\/+$/, "");
  return { f, space, dir, on: space?.machine ?? null };
}

// The queue minus one terminal's entries.
const withoutTerminal = (queue, terminal) => queue.filter((item) => item.terminal !== terminal);

// What a context menu hands back to the panel: it may be a copy in another VM
// frame, so the choice travels through shared state.
const PICK = "razd-tasks.pick";
const findTask = (all, file, name) => all.find((t) => t.src.file === file && t.name === name) ?? null;

const fileOf = (dir, name) => ({ dir, file: `${dir}/${name}`, name, tool: name.startsWith("Razd") ? "razd" : "task" });

// The folder's extra list, if it exists. It is a Taskfile (razd refuses other file
// names), so it runs through `task` even when the folder's own taskfile is a Razdfile.
async function extraProject(dir, on) {
  const file = `${dir}/${EXTRA}`;
  if (!(await readTextFile(file, { on }).catch(() => null))) return null;
  return { ...fileOf(dir, EXTRA), id: "extra", tool: "task" };
}

// Saves the clipboard's image in the temp folder (Wayland's wl-paste, else xclip) and
// returns its path; null when the clipboard holds none. This machine only: a remote
// space's clipboard is not the one a paste came from.
async function saveClipboardImage() {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const script = [
    'd="${TMPDIR:-/tmp}/razd-tasks"',
    'mkdir -p "$d" || exit 1',
    'out="$d/paste-$1.png"',
    'if command -v wl-paste >/dev/null 2>&1; then wl-paste --type image/png --no-newline >"$out" 2>/dev/null',
    'elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -o >"$out" 2>/dev/null',
    'else exit 127; fi',
    '[ -s "$out" ] || { rm -f "$out"; exit 3; }',
    'printf %s "$out"',
  ].join("\n");
  const r = await exec("sh", ["-c", script, "paste", stamp]).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
}

// The nearest folder holding a taskfile; Razdfile.yml is preferred over Taskfile.yml.
async function findProject(dir, on) {
  for (let i = 0; i < DEPTH && dir && dir !== "/"; i++) {
    const files = [];
    for (const name of FILES) {
      if (await readTextFile(`${dir}/${name}`, { on }).catch(() => null)) files.push(fileOf(dir, name));
    }
    if (files.length) return files;
    const up = parent(dir);
    if (!up || up === dir) break;
    dir = up;
  }
  return [];
}

// The home folder on the space's machine (the local one needs no round trip).
async function homeOf(on) {
  if (!on) return home();
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : home();
}

// The global Razdfile in the home folder, if there is one. razd wants -d to be the
// file's folder, so the file is run from ~/.razd rather than from the pane.
async function globalProject(on) {
  const base = await homeOf(on);
  for (const rel of GLOBAL) {
    const file = `${base}/${rel}`;
    if (await readTextFile(file, { on }).catch(() => null)) {
      const dir = `${base}/${rel.slice(0, rel.lastIndexOf("/"))}`;
      return { ...fileOf(dir, rel.slice(rel.lastIndexOf("/") + 1)), id: "global" };
    }
  }
  return null;
}

// `task --list --json` has no commands, so each task's own commands come from its summary.
async function taskCommands(p, name, on) {
  const r = await exec("task", ["--taskfile", p.file, "--dir", p.dir, "--summary", name], { cwd: p.dir, on }).catch(() => null);
  if (r?.code !== 0) return [];
  const body = r.stdout.split(/^commands:$/m)[1] ?? "";
  return body
    .split("\n")
    .filter((line) => /^ - /.test(line))
    .map((line) => line.slice(3).trim())
    .filter((cmd) => !cmd.startsWith("Task: "));
}

async function listTasks(p, on) {
  if (p.tool === "razd") {
    const r = await exec("razd", ["--razdfile", p.file, "list", "--json"], { cwd: p.dir, on });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
    const data = JSON.parse(r.stdout.trim() || "[]");
    return (Array.isArray(data) ? data : (data.tasks ?? [])).map((t) => ({
      name: t.name,
      desc: t.description ?? t.desc ?? "",
      cmds: t.cmds ?? [],
      deps: t.deps ?? [],
    }));
  }
  const r = await exec("task", ["--taskfile", p.file, "--dir", p.dir, "--list-all", "--json"], { cwd: p.dir, on });
  // An empty task map exits 1 with valid JSON: parse first, and fail only on no JSON.
  let data;
  try {
    data = JSON.parse(r.stdout.trim() || "[]");
  } catch {
    throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
  }
  const tasks = Array.isArray(data) ? data : (data.tasks ?? []);
  // Only for tasks without a description: one extra `task --summary` each, in parallel.
  return Promise.all(
    tasks.map(async (t) => ({
      name: t.name,
      desc: t.desc ?? t.description ?? "",
      cmds: t.cmds ?? (t.desc ? [] : await taskCommands(p, t.name, on)),
      deps: t.deps ?? [],
    })),
  );
}

// Work waiting for a busy terminal: {terminal, name, text, kind} with kind "cmd" or "chat".
const QUEUE = "razd-tasks.queue";
// Agents the person stopped: {terminal: at}. Their queue waits for Start.
const PAUSE = "razd-tasks.paused";
const ready = (status) => status === "idle" || status === "done";
const COOLS = "razd-tasks.cooldown";
const HISTORY = "razd-tasks.history";
// Whether a file's tasks show (shared, so every copy of the panel agrees).
const GLOBAL_ON = "razd-tasks.global";
const LOCAL_ON = "razd-tasks.local";
const EXTRA_ON = "razd-tasks.extra";
const HISTORY_MAX = 60;
// Shared state comes back as copies, so a queue item is tracked by its id.
const timeAgo = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
};
const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// A shell is free when the process in front of it is the shell itself; while a
// task runs, the foreground process is that task.
async function shellFree(terminal) {
  const r = await hc(["get", terminal, "--json"]).catch(() => null);
  if (!r || r.code !== 0) return null;
  try {
    const d = JSON.parse(r.stdout);
    return d.foreground?.pid === d.pid;
  } catch {
    return null;
  }
}

// `program` follows the foreground process, so a shell running a task reads as
// `program: "sleep"`, not a shell. The terminal's own argv stays the shell.
const SHELLS = new Set(["bash", "zsh", "sh", "fish", "nu", "dash", "ksh", "tcsh", "elvish"]);
// The shell a terminal runs, or null: an agent runs under a shell too, so it is not one.
const shellOf = (terminal) => {
  const t = terminals().find((x) => x.address === terminal);
  const name = String(t?.argv?.[0] ?? "").split("/").pop();
  return SHELLS.has(name) ? name : null;
};

// The layout node holding a panel stack, or null in a layout without one.
function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Panel button in the tab row, palette entry, or a key: show our stack child in the
// layout's panel when it has one (the shipped Files/Changes spot), else a pane beside.
function togglePanel() {
  const body = findNode(layout(), "panel-body");
  const panel = findNode(layout(), "panel");
  const mine = body?.children?.find((c) => c.content?.mod === "razd-tasks");
  if (mine && panel) {
    const on = !panel.hidden && body.active === mine.id;
    if (on) run("layout.hide", { id: panel.id });
    else {
      run("layout.select", { stack: body.id, child: mine.id });
      run("layout.show", { id: panel.id });
    }
    return;
  }
  run("pane.split", { direction: "right", mod: "razd-tasks" });
}

// The whole run history, as a dialog (its own mod no longer: one mod, two faces).
const openHistory = () => openOverlay({ mod: "razd-tasks", kind: "dialog", width: 680, height: 460 });

const commandLine = (p, name) =>
  p.tool === "razd"
    ? `razd -d ${quote(p.dir)} --razdfile ${quote(p.file)} ${quote(name)}`
    : `task --dir ${quote(p.dir)} --taskfile ${quote(p.file)} ${quote(name)}`;

export default class RazdTasks extends View {
  init(_props, cx) {
    // A right-click menu: a popup copy that only lists actions for one task.
    this.menu = props()?.menu ?? null;
    // The extra list's form, when this copy is that dialog.
    this.edit = props()?.edit ?? null;
    // The dialog copy only reads the history: no polling, no queue, no taskfile.
    this.isDialog = Boolean(props()?.overlay) && !this.menu;
    this.tested = null;
    this.dir = null;
    this.on = null;
    this.project = null;
    this.tasks = [];
    this.global = null;
    this.globalTasks = [];
    // The folder's own extra list, when the panel keeps one there.
    this.extra = null;
    this.extraTasks = [];
    this.filePick = null;
    this.error = null;
    this.note = null;
    this.target = null;
    this.pick = null;
    this.tab = "tasks";
    this.code = null;
    this.fileError = null;
    this.draining = false;
    this.hovered = null;
    this.expanded = new Set();
    this.watched = null;
    this.watchGen = 0;
    this.reloading = false;
    this.stamp = "";
    // The form: one row per task, each row's fields retained here.
    this.formRows = [];
    this.formText = null;
    this.formForeign = false;
    this.formBusy = false;
    this.formError = null;
    // The one-off message's dialog (`props().oneOff`): type text, paste a screenshot,
    // send it to the chosen pane — nothing is saved.
    this.oneOff = props()?.oneOff ?? null;
    this.oneOffText = null;
    this.oneOffImage = null;
    this.oneOffError = null;
    this.oneOffBusy = false;
    if (this.oneOff) return this.loadOneOff(cx);
    if (this.edit) return this.loadEdit(cx);
    if (this.isDialog || this.menu) return;
    cx.timer.every(1000, (cx) => {
      this.sync(cx);
      this.takePick(cx);
    });
    cx.timer.every(2000, (cx) => this.drain(cx));
    this.sync(cx);
    this.drain(cx);
    // `razd-tasks.toggle` / `.history` / `.global` from the palette or `keys.json`.
    if (checking() || this.isDialog) return;
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle") togglePanel();
        if (c === "history") openHistory();
        if (c === "global") { this.toggleGlobal(cx); cx.notify(); }
        if (c === "local") { this.toggleLocal(cx); cx.notify(); }
        if (c === "extra") { this.openExtra(cx); cx.notify(); }
        if (c === "oneoff") { this.openOneOff(cx); cx.notify(); }
      }
    });
  }

  // Reload when the pane's folder or space machine changes; the timer also re-arms a lost watch.
  sync(cx) {
    const { dir, on } = location();
    if (dir === this.dir && on === this.on) return;
    this.dir = dir;
    this.on = on;
    this.project = null;
    this.tasks = [];
    this.global = null;
    this.globalTasks = [];
    this.extra = null;
    this.extraTasks = [];
    this.filePick = null;
    this.error = null;
    this.note = null;
    this.watched = null;
    this.code?.release();
    this.code = null;
    this.fileError = null;
    ++this.watchGen;
    if (checking()) return;
    cx.spawn(async (cx) => {
      await this.load(cx);
      cx.notify();
    });
  }

  // Three sources of tasks: the project's taskfile, the global one in ~/.razd, and
  // the folder's extra list the panel writes. They are listed together; File shows
  // whichever chip is picked.
  async load(cx) {
    const dir = this.dir;
    const on = this.on;
    try {
      const found = await findProject(dir, on);
      const global = await globalProject(on);
      // The extra list sits beside the project's taskfile, else in the pane's folder.
      const extraFile = `${found[0]?.dir ?? dir}/${EXTRA}`;
      const extra = await extraProject(found[0]?.dir ?? dir, on);
      if (this.dir !== dir) return;
      const sources = [...found, ...(global ? [global] : []), ...(extra ? [extra] : [])];
      const watched = [...sources.map((f) => f.file), extraFile];
      this.stamp = await this.fileStamp(watched, on);
      this.project = found.length ? { ...(found.find((f) => f.file === this.pick) ?? found[0]), found } : null;
      this.global = global;
      this.extra = extra;
      this.error = null;
      const own = this.project ? await listTasks(this.project, on).catch((e) => { this.error = String(e?.message ?? e); return []; }) : [];
      const glob = global ? await listTasks(global, on).catch((e) => { this.error = String(e?.message ?? e); return []; }) : [];
      const mine = extra ? await listTasks(extra, on).catch((e) => { this.error = String(e?.message ?? e); return []; }) : [];
      if (this.dir !== dir) return;
      // Every file is listed, even when a name appears in each: the section and
      // each task's own `src` decide which file runs.
      for (const t of own) t.src = this.project;
      this.tasks = own;
      for (const t of glob) t.src = global;
      this.globalTasks = glob;
      for (const t of mine) t.src = extra;
      this.extraTasks = mine;
      // File shows the picked chip's file; without a pick, the project's (else global).
      const files = [
        ...(this.project?.found ?? []),
        ...(global && this.showGlobal ? [global] : []),
        ...(extra ? [extra] : []),
      ];
      const shown = files.find((f) => f.id === this.filePick)
        ?? files.find((f) => f.file === this.filePick)
        ?? this.project
        ?? global
        ?? extra;
      this.setCode(shown ? await readTextFile(shown.file, { on }).catch(() => null) : undefined);
      this.follow(cx, watched);
    } catch (e) {
      if (this.dir === dir) this.error = String(e?.message ?? e);
    }
  }

  // The taskfile itself, for the File tab: a read-only editor, replaced on reload.
  // undefined: no taskfile here; null: it could not be read.
  setCode(text) {
    this.code?.release();
    this.code = null;
    this.fileError = null;
    if (text === undefined) return;
    if (text === null) {
      this.fileError = "Cannot read the taskfile";
      return;
    }
    if (text.includes("\0")) {
      this.fileError = "Binary file";
      return;
    }
    const t = theme();
    this.code = EditorState.new({
      language: "yaml",
      readonly: true,
      value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
  }

  close() {
    this.oneOffText?.release();
    this.oneOffText = null;
    this.code?.release();
    this.code = null;
    for (const row of this.formRows) for (const state of [row.name, row.desc, row.cmds]) state.release();
    this.formRows = [];
  }

  queue() {
    const q = shared(QUEUE);
    return Array.isArray(q) ? q : [];
  }

  // Terminals whose queue is on hold because the person stopped the agent.
  stopped() {
    const p = shared(PAUSE);
    return p && typeof p === "object" ? p : {};
  }

  history() {
    const h = shared(HISTORY);
    return Array.isArray(h) ? h : [];
  }

  // The global file shows until someone hides it with the Global heading's chevron.
  get showGlobal() {
    return shared(GLOBAL_ON) !== false;
  }

  // The project's own file, hidden the same way (its heading stays for the return).
  get showLocal() {
    return shared(LOCAL_ON) !== false;
  }

  toggleGlobal(cx) {
    this.flip(GLOBAL_ON, () => this.showGlobal, cx);
  }

  toggleLocal(cx) {
    this.flip(LOCAL_ON, () => this.showLocal, cx);
  }

  // The folder's own extra list, hidden the same way.
  get showExtra() {
    return shared(EXTRA_ON) !== false;
  }

  toggleExtra(cx) {
    this.flip(EXTRA_ON, () => this.showExtra, cx);
  }

  // The source tag keeping a row's element ids apart: one name can sit in every file.
  tag(task) {
    return task.src === this.global ? "g-" : task.src === this.extra ? "x-" : "";
  }

  // The one-off dialog, addressed to the pane `Run in` picked now.
  openOneOff(cx) {
    const target = this.targetPane(location());
    if (!target) {
      this.note = "No pane in this space";
      cx.notify();
      return;
    }
    openOverlay({
      mod: "razd-tasks",
      kind: "dialog",
      width: 460,
      height: 240,
      props: { oneOff: { terminal: target.terminal, name: this.paneLabel(target), kind: this.isShell(target) ? "cmd" : "chat" } },
    });
  }

  // The form's dialog, for the extra list of this folder's taskfile folder.
  openExtra(cx) {
    const dir = this.extra?.dir ?? this.project?.dir ?? location().dir;
    if (!dir) {
      this.note = "No folder to keep a list in";
      cx.notify();
      return;
    }
    openOverlay({ mod: "razd-tasks", kind: "dialog", width: 660, height: 540, props: { edit: { dir, on: this.on } } });
  }

  // The extra list's form: one row per task, written back as a Taskfile v3 in JSON.
  // undefined text: not read yet; null: absent; a string the panel did not write is
  // kept as is (the form refuses to rewrite it).
  loadEdit(cx) {
    const { dir, on } = this.edit;
    this.formRows = [];
    this.formError = on ? "The extra list is written on this machine only" : null;
    this.formText = null;
    this.formForeign = false;
    this.formBusy = true;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(`${dir}/${EXTRA}`, { on }).catch(() => null);
        const parsed = parseExtra(text);
        this.formText = text;
        this.formForeign = text !== null && parsed === null;
        // A new or empty list opens with one blank row, so the form is usable as it appears.
        const rows = parsed && parsed.rows.length ? parsed.rows : [{}];
        this.formRows = rows.map((r) => this.formRow(r));
        if (this.formRows.length === 1 && !this.formRows[0].name.value()) this.formRows[0].name.focus();
      } catch (e) {
        this.formError = `Could not open the form: ${String(e?.message ?? e)}`;
      }
      this.formBusy = false;
      cx.notify();
    });
  }

  formRow(r = { name: "", desc: "", cmds: [] }) {
    const name = InputState.new({ value: r.name, placeholder: "task name" });
    const desc = InputState.new({ value: r.desc ?? "", placeholder: "what it does (optional)" });
    const cmds = TextareaState.new({ value: (r.cmds ?? []).join("\n"), placeholder: "one command per line" });
    // Grows with the content; a one-row box cut a task's steps to a slit.
    cmds.set_auto_grow(2, 8);
    for (const state of [name, desc, cmds]) state.on("change", (_e, cx) => { this.formError = null; cx.notify(); });
    // Enter walks name → description → commands; in the commands Enter is a new line.
    name.on("submit", () => desc.focus());
    desc.on("submit", () => cmds.focus());
    return { name, desc, cmds };
  }

  // The one-off dialog: a text field and a screenshot taken from the clipboard on
  // paste. The picture is saved first, so its path goes into the message as text.
  loadOneOff(cx) {
    this.oneOffText = InputState.new({ placeholder: "Message for the chosen pane" });
    this.oneOffText.on("change", (_e, cx) => { this.oneOffError = null; cx.notify(); });
    this.oneOffText.on("submit", (_e, cx) => this.sendOneOff(cx));
    // A picture pasted where no text was found: the clipboard's image/png.
    this.oneOffText.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.oneOffText.focus();
    cx.notify();
  }

  // Saves the clipboard's image to this machine's temp folder and appends its path.
  pasteImage(cx) {
    if (this.oneOffBusy) return;
    this.oneOffBusy = true;
    cx.spawn(async (cx) => {
      try {
        const file = await saveClipboardImage();
        if (!file) {
          this.oneOffError = "No image on the clipboard";
        } else {
          this.oneOffImage = file;
          const text = this.oneOffText.value();
          this.oneOffText.set_value(`${text}${text && !/\s$/.test(text) ? " " : ""}${file}`);
        }
      } catch (e) {
        this.oneOffError = String(e?.message ?? e);
      }
      this.oneOffBusy = false;
      cx.notify();
    });
  }

  sendOneOff(cx) {
    const text = this.oneOffText.value().trim();
    if (!text) return;
    const { terminal, name } = this.oneOff;
    this.enqueue(terminal, name, [text], this.oneOff.kind, text.slice(0, 40), cx);
    closeOverlay(props().overlay);
  }

  close() {
    this.oneOffText?.release();
    this.oneOffText = null;
    this.code?.release();
    this.code = null;
    for (const row of this.formRows) for (const state of [row.name, row.desc, row.cmds]) state.release();
    this.formRows = [];
  }

  addRow(cx) {
    const row = this.formRow();
    this.formRows.push(row);
    row.name.focus();
    cx.notify();
  }

  dropRow(index, cx) {
    const [row] = this.formRows.splice(index, 1);
    for (const state of [row.name, row.desc, row.cmds]) state.release();
    cx.notify();
  }

  saveEdit(cx) {
    const rows = this.formRows
      .map((r) => ({
        name: r.name.value().trim(),
        desc: r.desc.value().trim(),
        cmds: r.cmds.value().split("\n").map((s) => s.trim()).filter(Boolean),
      }))
      // A row nobody filled in is not an error: it just goes.
      .filter((r) => r.name || r.cmds.length);
    const bad = rowError(rows);
    if (bad) { this.formError = bad; cx.notify(); return; }
    if (this.formForeign) { this.formError = "Written by hand: edit it in the File tab"; cx.notify(); return; }
    if (this.edit.on) { this.formError = "The extra list is written on this machine only"; cx.notify(); return; }
    this.formBusy = true;
    cx.spawn(async (cx) => {
      try {
        // The text it read is the expected snapshot: a change under it rejects.
        await writeTextFile(`${this.edit.dir}/${EXTRA}`, extraText(rows), this.formText ?? null);
        closeOverlay(props().overlay);
      } catch (e) {
        this.formError = `Could not save: ${String(e?.message ?? e)}`;
        this.formBusy = false;
        cx.notify();
      }
    });
  }

  flip(key, reading, cx) {
    // Every shown copy hears the command in turn; only the first flips, or they
    // would flip it back (they share one VM and run sequentially).
    const now = Date.now();
    if (now - (shared(key + ".at") ?? 0) < 400) return;
    setShared(key + ".at", now);
    setShared(key, !reading());
    cx.notify();
  }

  // Newest first, capped: what was run and where, in the tab it ran in (the queue
  // reaches panes of other tabs too, and the history is shown per tab).
  log(task, where, what, tab = this.shownTab()) {
    setShared(HISTORY, [{ id: randomId(), at: Date.now(), task: task.name, where, what, tab }, ...this.history()].slice(0, HISTORY_MAX));
  }

  // Every task the panel lists, in the order it shows them.
  allTasks() {
    return [...this.tasks, ...this.globalTasks, ...this.extraTasks];
  }

  // A menu's choice, once: the popup writes it, the panel acts and clears it.
  takePick(cx) {
    const p = shared(PICK);
    if (!p?.id || p.id === this.tested) return;
    this.tested = p.id;
    setShared(PICK, null);
    const task = findTask(this.allTasks(), p.file, p.name);
    if (task) this.runMode(task, p.mode, cx);
  }

  // What an icon or a menu entry does: run it beside, or type it into the chosen pane.
  runMode(task, mode, cx) {
    const target = this.targetPane(location());
    if (!target) {
      this.note = "No pane in this space";
      cx.notify();
      return;
    }
    if (mode === "queue" || mode === "queue-chat") {
      const shell = this.isShell(target);
      const lines = mode === "queue"
        ? [shell ? commandLine(task.src, task.name) : this.agentLine(task, "cmd")]
        : this.agentLines(task);
      this.enqueue(target.terminal, this.paneLabel(target), lines, mode === "queue" ? "cmd" : "chat", task.name, cx);
      return;
    }
    this.launch(task, mode, cx);
  }

  // One queue entry per line, so a task with several commands runs them one at a time.
  enqueue(terminal, name, lines, kind, task, cx) {
    const list = Array.isArray(lines) ? lines : [lines];
    setShared(QUEUE, [
      ...this.queue(),
      ...list.map((text) => ({ id: randomId(), terminal, name, text, kind, task })),
    ]);
    this.note = list.length > 1 ? `Queued ${list.length} steps for ${name}` : `Queued for ${name}`;
    cx.notify();
  }

  unqueue(index, cx) {
    setShared(QUEUE, this.queue().filter((_, i) => i !== index));
    cx.notify();
  }

  // Drop what waits for one terminal, in one click.
  clearQueue(terminal, cx) {
    setShared(QUEUE, withoutTerminal(this.queue(), terminal));
    this.note = "Queue cleared";
    cx.notify();
  }

  // Let the held queue go: the person says the agent may be started again.
  resume(terminal, cx) {
    const paused = { ...this.stopped() };
    delete paused[terminal];
    setShared(PAUSE, paused);
    this.note = "Queue started";
    this.drain(cx);
    cx.notify();
  }

  // A turn cut by the person reads as `working` → `idle`, so that queue is held:
  // typing into a stopped agent would start it again. Only the terminals that hold
  // queue items are read, and through `hc`: the app turns a `done` into `idle` once
  // someone looks at the pane, which would make every finished turn a stop.
  // shortcut: a stop made before the panel saw the agent working reads as plain
  // idle; upgrading needs the core to report a stop, not a status change.
  async watchStopped(cx, queue) {
    const seen = this.seen ?? (this.seen = new Map());
    const paused = this.stopped();
    // Only terminals that still have a pane holding queue items are watched.
    const live = new Set(panes().filter((p) => p.terminal).map((p) => p.terminal));
    const waiting = new Set(queue.map((item) => item.terminal).filter((t) => live.has(t)));
    const agents = await Promise.all(
      [...waiting].map(async (terminal) => {
        const r = await hc(["get", terminal, "--json"]).catch(() => null);
        if (!r || r.code !== 0) return null;
        try {
          const s = JSON.parse(r.stdout).status;
          return s ? { terminal, app: s.app, status: s.state } : { terminal, app: null, status: null };
        } catch {
          return null;
        }
      }),
    );
    const next = pauseStep(seen, paused, agents.filter(Boolean), waiting);
    if (next !== paused) {
      setShared(PAUSE, next);
      cx.notify();
    }
    return next;
  }

  // Send what waits for a free terminal: an agent that is idle or done, or a shell
  // whose foreground process is the shell itself. One item per terminal per tick.
  drain(cx) {
    const q = this.queue();
    if (this.draining) return;
    this.draining = true;
    cx.spawn(async (cx) => {
      try {
        // Runs before the queue is checked: an empty queue drops every hold.
        const paused = await this.watchStopped(cx, q);
        if (!q.length) return;
        const live = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
        // Copies of the panel share one queue, so an item leaves it before it is sent.
        const taken = new Set();
        const cools = shared(COOLS) ?? {};
        for (const item of q) {
          const pane = live.get(item.terminal);
          if (!pane || taken.has(item.terminal)) continue; // gone, or handled in this pass
          // The agent was stopped by hand: nothing goes in until Start is pressed.
          if (paused[item.terminal]) continue;
          // A send takes a moment to make a terminal busy: don't send the next one early.
          if ((cools[item.terminal] ?? 0) > Date.now()) continue;
          if (!(pane.app ? ready(pane.status) : await shellFree(item.terminal))) continue;
          taken.add(item.terminal);
          cools[item.terminal] = Date.now() + 5000;
          setShared(COOLS, { ...cools });
          setShared(QUEUE, this.queue().filter((x) => x.id !== item.id));
          try {
            // --force would answer an agent's dialog; a shell has none to answer.
            await hc(["send", ...(pane.app ? [] : ["--force"]), item.terminal, item.text]);
            this.note = `Sent to ${item.name}`;
            this.log({ name: item.task ?? item.text.slice(0, 40) }, item.name, item.text, pane.tab);
          } catch (e) {
            this.note = String(e?.message ?? e);
            setShared(QUEUE, [...this.queue(), item]);
          }
        }
        cx.notify();
      } finally {
        this.draining = false;
      }
    });
  }

  // Forget the running poll and read everything again.
  async reload(cx) {
    this.watched = null;
    this.reloading = true;
    ++this.watchGen;
    await this.load(cx);
    cx.notify();
  }

  // size:mtime of the files we read, in one go; a save changes it. Also covers the
  // global file's folder, so creating ~/.razd/Razdfile.yml is noticed.
  async fileStamp(files, on) {
    const base = await homeOf(on);
    const paths = [...new Set([...files, ...GLOBAL.map((rel) => `${base}/${rel}`)])];
    const script = 'for f in "$@"; do stat -c "%s:%Y" "$f" 2>/dev/null || echo -; done';
    const r = await exec("sh", ["-c", script, "stamp", ...paths], { cwd: on ? undefined : base, on }).catch(() => null);
    return r?.code === 0 ? r.stdout.trim() : "";
  }

  // Re-list when a taskfile changes. One stat per 3 s while the window is visible; a
  // generation counter makes a reload's own follow take over from the old loop.
  follow(cx, files) {
    const key = files.join("|");
    if (this.watched === key && !this.reloading) return;
    this.reloading = false;
    this.watched = key;
    const gen = ++this.watchGen;
    cx.spawn(async (cx) => {
      for (;;) {
        await cx.sleep(3000);
        if (gen !== this.watchGen) return;
        if (window()?.visible === false) continue;
        if ((await this.fileStamp(files, this.on)) === this.stamp) continue;
        if (gen !== this.watchGen) return;
        await this.reload(cx);
        return;
      }
    });
  }

  // The tab the panel works in: the one a person is looking at.
  shownTab() {
    return focused()?.tab ?? spaces().find((s) => s.active)?.tabs.find((t) => t.active)?.id;
  }

  // Panes that take typing: shells and agents (an agent reports `app`), in the
  // tab a person is looking at, so a run stays where it can be seen.
  targets() {
    const tab = this.shownTab();
    return panes().filter((p) => p.terminal && p.tab === tab && (this.isShell(p) || p.app));
  }

  // A shell pane: its foreground program is a shell, or nothing claims it as an agent
  // and its terminal is one. `app` alone is not enough — the app can credit a plain bash
  // pane with a nearby agent's program — and a shell busy with a job is not `program.shell`.
  isShell(pane) {
    if (!pane) return false;
    return Boolean(pane.program?.shell) || (!pane.app && !pane.status && Boolean(shellOf(pane.terminal)));
  }

  // A shell busy with a task reports that task as its program; name the shell instead.
  paneLabel(pane) {
    if (!pane) return "shell";
    return this.isShell(pane) ? shellOf(pane.terminal) ?? "shell" : pane.name || pane.program?.name || "agent";
  }

  targetPane(ctx) {
    const list = this.targets();
    return list.find((p) => p.pane === this.target)
      ?? list.find((p) => p.pane === ctx.f?.pane)
      ?? list.find((p) => this.isShell(p))
      ?? list[0]
      ?? null;
  }

  // Show the pane the task runs in: its tab first, then focus.
  focusPane(pane) {
    const f = focused();
    if (f?.tab !== pane.tab) run("tab.select", { id: pane.tab });
    if (f?.pane !== pane.pane) run("pane.focus", { pane: pane.pane });
  }

  // A task's commands as separate lines. An echo step becomes just its text — a
  // message; any other step goes as `!cd <taskfile's folder> && command`. Dependencies
  // come first, the way razd runs them.
  agentLines(task) {
    const steps = this.withDeps(task);
    return steps.map(({ cmd, src }) => {
      const echo = /^\s*echo\s+(?:(?:-e|-n)\s+)?(.*)$/.exec(cmd);
      if (echo) return echo[1].replace(/^(["'])(.*)\1$/, "$2");
      // razd runs every step in the taskfile's folder; a step handed to an agent
      // starts in the pane's folder instead, so it needs that `cd` to match.
      const body = /^!/.test(cmd) ? cmd.slice(1) : cmd;
      return src ? `!cd ${quote(src.dir)} && ${body}` : `!${cmd}`;
    });
  }

  // The task's own commands preceded by each dependency's, depth first, once each.
  withDeps(task, seen = new Set()) {
    if (seen.has(task.name)) return [];
    seen.add(task.name);
    // A dependency resolves in the task's own file first, then in the other two.
    const own = task.src === this.global ? this.globalTasks : task.src === this.extra ? this.extraTasks : this.tasks;
    const before = (task.deps ?? []).flatMap((name) => {
      const dep = [...own, ...this.allTasks()].find((t) => t.name === name);
      return dep ? this.withDeps(dep, seen) : [];
    });
    return [...before, ...(task.cmds.length ? task.cmds : [task.name]).map((cmd) => ({ cmd, src: task.src }))];
  }

  // Every command is an echo, so the task is just things to say.
  echoOnly(task) {
    const steps = this.withDeps(task);
    return steps.length > 0 && steps.every(({ cmd }) => /^\s*echo\s+/.test(cmd));
  }

  // What an agent gets: "chat" the task's commands as messages, "cmd" a shell escape,
  // else the messages for an echo task and a shell escape otherwise.
  agentLine(task, mode) {
    const p = task.src;
    if (mode === "cmd") return `!${commandLine(p, task.name)}`;
    if (mode === "chat" || this.echoOnly(task)) return this.agentLines(task).join("\n");
    return `!${commandLine(p, task.name)}`;
  }

  // mode: "right" | "down" opens a new shell pane there and runs the task in it;
  // otherwise it types into the chosen pane (mode picks message, command or both).
  launch(task, mode, cx) {
    // A global task runs its own file, not the project's: each keeps its folder.
    const p = task.src;
    this.note = null;
    if (mode === "right" || mode === "down") return this.openPane(task, mode, cx);
    const target = this.targetPane(location());
    if (!target) {
      this.note = "No pane in this space";
      cx.notify();
      return;
    }
    this.target = target.pane;
    // A message task with several commands goes as one message per command, in order.
    const chat = !this.isShell(target) && (mode === "chat" || (mode === "auto" && this.echoOnly(task)));
    const lines = this.isShell(target)
      ? [commandLine(p, task.name)]
      : chat
        ? this.agentLines(task)
        : [this.agentLine(task, mode)];
    this.focusPane(target);
    // A working or blocked agent is not interrupted and not waited on (hc --wait stops
    // after 30 s): the lines wait in the queue, whose timer sends them once it is free.
    if (target.app && !ready(target.status)) {
      this.enqueue(target.terminal, this.paneLabel(target), lines, chat ? "chat" : "cmd", task.name, cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        for (const line of lines) {
          // A shell takes it now; an idle agent gets it and its dialog is never answered.
          const args = target.app ? ["send", target.terminal, line] : ["send", "--force", target.terminal, line];
          const r = await hc(args);
          if (r?.code) {
            this.note = String(r.stderr || r.stdout || `exit ${r.code}`).trim();
            break;
          }
          this.log(task, this.paneLabel(target), line, target.tab);
        }
        if (!this.note) {
          this.note = lines.length > 1
            ? `Sent ${task.name} to ${target.program?.name ?? "shell"} in ${lines.length} messages`
            : `Sent ${task.name} to ${target.program?.name ?? "shell"}`;
        }
      } catch (e) {
        this.note = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // A fresh shell pane beside the focused one, running the task; it closes with its program.
  openPane(task, direction, cx) {
    const p = task.src;
    const ctx = location();
    if (!ctx.f?.pane) {
      this.note = "No pane to split";
      cx.notify();
      return;
    }
    const tab = ctx.f.tab;
    const known = new Set(panes().filter((q) => q.tab === tab).map((q) => q.pane));
    run("pane.split", { direction, pane: ctx.f.pane });
    cx.spawn(async (cx) => {
      let pane;
      for (let i = 0; i < 40 && !pane; i++) {
        await cx.sleep(100);
        pane = panes().find((q) => q.tab === tab && q.terminal && !known.has(q.pane));
      }
      if (!pane) {
        this.note = "Could not open a pane";
        cx.notify();
        return;
      }
      this.target = pane.pane;
      // Let the new shell finish starting before it takes the line.
      for (let i = 0; i < 30 && pane.status; i++) {
        await cx.sleep(100);
        pane = panes().find((q) => q.pane === pane.pane);
      }
      await cx.sleep(300);
      try {
        await hc(["send", "--force", pane.terminal, commandLine(p, task.name)]);
        this.note = `${task.name} → ${direction === "down" ? "below" : "right"}`;
        this.log(task, direction === "down" ? "new pane below" : "new pane right", commandLine(p, task.name), pane.tab);
      } catch (e) {
        this.note = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // A pane's program icon: a one-color glyph tinted with the theme, or a picture.
  programIcon(program, size) {
    const t = theme();
    if (!program?.icon) return svg("mods/razd-tasks/play.svg").size(size).flex_none().text_color(program?.shell ? t.muted : t.accent);
    return program.tint
      ? svg(program.icon).size(size).flex_none().text_color(program.color && t[program.color] ? t[program.color] : program.shell ? t.muted : t.accent)
      : image(program.icon).w(size).h(size).flex_none();
  }

  iconButton(id, icon, label, onClick) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(20)
      .w(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label)
      .on_click(onClick)
      .child(svg(icon).size(13));
  }

  render(cx) {
    if (this.menu) return this.renderMenu(cx);
    if (this.oneOff) return this.renderOneOff(cx);
    if (this.edit) return this.renderEdit(cx);
    if (this.isDialog) return this.renderAll(cx);
    const t = theme();
    const ctx = location();
    const p = this.project;
    const target = this.targetPane(ctx);
    const candidates = this.targets();

    const chip = (pane, i) => {
      const on = pane.pane === target?.pane;
      return h_flex()
        .id(`pane-${pane.pane}`)
        .h(22)
        .px(7)
        .rounded(6)
        .items_center()
        .bg(on ? t.selected : t.raised)
        .text_color(on ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.target = pane.pane;
          this.focusPane(pane);
          cx.notify();
        })
        .when(pane.status, (el) => el.child(div().flex_none().mr(5).size(6).rounded(3).bg(t[pane.status])))
        .child(this.programIcon(this.isShell(pane) ? null : pane.program, 12))
        .child(div().ml(5).truncate().child(`${i + 1}: ${this.paneLabel(pane)}`));
    };

    const runIcon = () => this.programIcon(this.isShell(target) ? null : target?.program, 13);

    // One icon per way to run: beside (down), right, or into the chosen pane.
    // All of a row's icons are dim until the row is hovered.
    const modeIcon = (task, mode, icon, label) =>
      h_flex()
        .id(`task-${this.tag(task)}${task.name}-${mode}`)
        .h(20)
        .w(20)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_color(t.muted)
        // The target's main action stands out; the rest are faint until the row is hovered.
        .opacity(this.hovered === task.name ? 1 : this.isShell(target) ? (mode === "cmd" ? 0.8 : 0.4) : mode === "chat" ? 0.8 : 0.4)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(label)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.runMode(task, mode, cx);
        })
        .child(svg(icon).size(13));

    // A task with several steps expands into them, one line each; deps and cmds
    // nest one level under the task, so a longer taskfile stays scannable.
    const steps = (task) => {
      const out = [];
      for (const dep of task.deps ?? []) out.push({ text: dep, dep: true });
      for (const cmd of task.cmds) out.push({ text: cmd, dep: false });
      return out;
    };

    const stepRow = (task, step) =>
      h_flex()
        .id(`task-${this.tag(task)}${task.name}-step-${step.text}`)
        .h(18)
        .pl(30)
        .pr(8)
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_none()
            .text_size(10)
            .text_color(step.dep ? t.ansi4 : t.dim)
            .child(step.dep ? "dep" : "›"),
        )
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(step.text));

    // A list's heading: a chevron that folds it, its name, how many, and the file.
    const heading = (id, label, file, open, count, which, extra) =>
      h_flex()
        .id(id)
        .h(18)
        .mt(6)
        .gap(5)
        .items_center()
        .rounded(4)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(open ? `Hide the ${label.toLowerCase()} tasks` : `Show the ${label.toLowerCase()} tasks`)
        .on_click((_e, cx) => (which === "g" ? this.toggleGlobal(cx) : which === "x" ? this.toggleExtra(cx) : this.toggleLocal(cx)))
        .child(svg(`mods/razd-tasks/chevron-${open ? "down" : "right"}.svg`).size(9).text_color(t.dim))
        .child(div().flex_none().text_size(11).font_medium().text_color(open ? t.muted : t.dim).child(label))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(`${count}`))
        .child(svg("mods/razd-tasks/file.svg").size(10).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(file.file))
        .when(extra, (el) =>
          el.child(
            div()
              .id("extra-edit")
              .flex_none()
              .px(4)
              .rounded(4)
              .text_size(10)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Edit the extra list")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.openExtra(cx);
              })
              .child("edit"),
          ),
        );

    // The same task name can sit in each file: rows key off the source as well.
    const row = (task) => {
      const all = steps(task);
      const key = `${this.tag(task)}${task.name}`;
      const open = this.expanded.has(key);
      const many = all.length > 1;
      const first = div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim);
      return v_flex().flex_none().children([
        h_flex()
          .id(`task-${this.tag(task)}${task.name}`)
          .h(28)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_hover((hovered, cx) => {
            this.hovered = hovered ? task.name : null;
            cx.notify();
          })
          .on_click((_e, cx) => this.launch(task, "pane", cx))
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            openOverlay({
              mod: "razd-tasks",
              kind: "popup",
              at: "pointer",
              width: 260,
              props: { menu: { file: task.src.file, name: task.name, shell: this.isShell(target) } },
            });
          })
          .tooltip(!target ? "" : this.isShell(target) ? commandLine(task.src, task.name) : this.agentLine(task, "auto"))
          .when(many, (el) =>
            el.child(
              div()
                .id(`task-${this.tag(task)}${task.name}-toggle`)
                .flex_none()
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  if (open) this.expanded.delete(key);
                  else this.expanded.add(key);
                  cx.notify();
                })
                .child(svg(`mods/razd-tasks/chevron-${open ? "down" : "right"}.svg`).size(10)),
            ),
          )
          .child(runIcon())
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(task.name))
          .child(
            first.child(
              many && !open
                ? `${all.length} steps · ${all[0].text}`
                : many
                  ? `${all.length} steps`
                  : task.cmds.join(" && ") || task.desc,
            ),
          )
        .child(modeIcon(task, "down", "mods/pane/split-down.svg", "Run in a new pane below"))
        .child(modeIcon(task, "right", "mods/pane/split-right.svg", "Run in a new pane to the right"))
         .child(modeIcon(task, "queue", "mods/razd-tasks/queue.svg", "Queue the command: runs when the pane is free"))
        .child(modeIcon(task, "cmd", "mods/razd-tasks/play.svg", this.isShell(target) ? "Run the command now" : "Send the command now"))
        // Messages sit at the right edge, the plain one outermost, so they read first from there.
        .when(!this.isShell(target), (el) =>
          el
            .child(
              modeIcon(task, "queue-chat", "mods/razd-tasks/queue-chat.svg", "Queue the message: sent when the agent is free"),
            )
            .child(modeIcon(task, "chat", "mods/razd-tasks/chat.svg", "Send the message now")),
        ),
        ...(open ? all.map((step) => stepRow(task, step)) : []),
      ]);
    };

    const hint = (text) => div().p(2).text_size(11).text_color(t.dim).child(text);

    // Files the File tab can show: the project's pair, the global one, the extra list.
    const files = [
      ...(p?.found ?? []).map((f) => ({ id: f.file, label: f.name, file: f.file })),
      ...(this.global && this.showGlobal ? [{ id: "global", label: "global", file: this.global.file }] : []),
      ...(this.extra ? [{ id: "extra", label: "extra", file: this.extra.file }] : []),
    ];
    // The project's own file stays the default; "global" only after a click (or when
    // there is no project file at all).
    const filePick = files.some((f) => f.id === this.filePick) ? this.filePick : files[0]?.id ?? null;
    const fileShown = files.find((f) => f.id === filePick) ?? null;

    return v_flex().id("razd-tasks").size_full().min_h(0).bg(t.surface).p(10).gap(6).text_size(12.5).children([
      h_flex().gap(6).items_center().h(22).children([
        ...(files.length > 1
          ? files.map((f) =>
              div()
                .id(`file-${f.file}`)
                .px(5)
                .rounded(5)
                .cursor_pointer()
                .bg(filePick === f.id ? t.selected : t.raised)
                .text_color(filePick === f.id ? t.foreground : t.muted)
                .hover((s) => s.bg(t.hover))
                .tooltip(f.file)
                .on_click((_e, cx) => {
                  // A project chip also changes which task list we read.
                  this.filePick = f.id;
                  if (f.id !== "global" && f.id !== "extra") this.pick = f.file;
                  cx.spawn((cx) => this.reload(cx));
                })
                .child(f.label),
            )
          : [
              div().font_semibold().text_color(t.foreground).child(p?.tool ?? fileShown?.label ?? "razd"),
              div().flex_1().min_w(0).text_size(11).text_color(t.dim).truncate().child(p?.name ?? fileShown?.file ?? ""),
            ]),
        div().flex_1(),
        ...["tasks", "file"].map((id) =>
          div()
            .id(`razd-tab-${id}`)
            .px(6)
            .rounded(5)
            .cursor_pointer()
            .bg(this.tab === id ? t.selected : t.raised)
            .text_color(this.tab === id ? t.foreground : t.muted)
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.tab = id;
              cx.notify();
            })
            .child(id === "tasks" ? `Tasks ${this.allTasks().length}` : "File"),
        ),
        this.iconButton("razd-refresh", "mods/razd-tasks/refresh.svg", "Reload", (_e, cx) => {
          cx.spawn((cx) => this.reload(cx));
        }),
      ]),
      div().text_size(11).text_color(t.dim).truncate().child(this.dir || ""),
      h_flex().gap(4).items_center().overflow_hidden().children([
        div().flex_none().text_size(11).text_color(t.dim).child("Run in"),
        ...(candidates.length ? candidates.map(chip) : [hint("no shell or agent pane")]),
      ]),
      // A message for this run only: its own dialog, nothing saved.
      h_flex()
        .id("razd-oneoff")
        .h(18)
        .mt(2)
        .gap(5)
        .items_center()
        .rounded(4)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Send one message to the chosen pane; a screenshot pasted into it is saved first")
        .on_click((_e, cx) => this.openOneOff(cx))
        .child(svg("mods/razd-tasks/chat.svg").size(9).text_color(t.dim))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("One-off message")),
      // Tasks on top; the queue and then the run history below it.
      this.tab === "file"
        ? div()
            .flex_1()
            .min_h(0)
            .overflow_hidden()
            .text_size(12)
            .when(Boolean(this.code), (el) => el.child(Editor.new(this.code).flex_1().min_h(0).font_family(settings()?.font_family).text_size(settings()?.font_size)))
            .when(!this.code, (el) => el.child(hint(this.fileError ?? (fileShown ? "Loading the taskfile…" : "No Razdfile.yml or Taskfile.yml here"))))
        : div()
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .gap(1)
            .flex_col()
            .when(this.error, (el) => el.child(hint(this.error)))
            .when(!p && !this.error && !this.global && !this.extra, (el) => el.child(hint(this.dir ? "No Razdfile.yml or Taskfile.yml here" : "Open a space to see its tasks")))
            .when(p && !this.tasks.length && !this.error && this.showLocal, (el) => el.child(hint("No tasks")))
            // Both lists fold from their heading, which stays when hidden so its
            // chevron can bring the tasks back.
            .when(Boolean(p) && (Boolean(this.global) || !this.showLocal), (el) => el.child(heading("razd-local-head", "Local", p, this.showLocal, this.tasks.length, "l")))
            .when(this.showLocal, (el) => el.children(this.tasks.map(row)))
            // The global file's tasks, under their own heading.
            // The heading stays when hidden, so its chevron can bring them back.
            .when(Boolean(this.global), (el) =>
              el
                .child(heading("razd-global-head", "Global", this.global, this.showGlobal, this.globalTasks.length, "g"))
                .children(this.showGlobal ? this.globalTasks.map(row) : []),
            )
            // The folder's extra list, the one the panel edits; `+` when there is none yet.
            .when(Boolean(this.dir), (el) =>
              this.extra
                ? el
                    .child(heading("razd-extra-head", "Extra", this.extra, this.showExtra, this.extraTasks.length, "x", true))
                    .children(this.showExtra ? this.extraTasks.map(row) : [])
                : el.child(
                    h_flex()
                      .id("razd-extra-add")
                      .h(18)
                      .mt(6)
                      .gap(5)
                      .items_center()
                      .rounded(4)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .tooltip("Add an extra task list here")
                      .on_click((_e, cx) => this.openExtra(cx))
                      .child(svg("mods/razd-tasks/plus.svg").size(9).text_color(t.dim))
                      .child(div().flex_none().text_size(11).text_color(t.dim).child("Extra")),
                  ),
            ),
      this.renderQueue(t),
      this.renderHistory(t),
      this.note ? hint(this.note) : null,
    ].filter(Boolean));
  }

  // The one-off dialog: the message, the saved screenshot's path, and Send.
  renderOneOff(cx) {
    const t = theme();
    const id = props().overlay;
    const button = (key, text, primary, action) =>
      h_flex()
        .id(`oneoff-${key}`)
        .h(28)
        .px(12)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(action)
        .child(text);
    return v_flex()
      .id("razd-oneoff-form")
      .size_full()
      .min_h(0)
      .p(14)
      .gap(8)
      .bg(t.popover)
      .text_size(12.5)
      .children([
        h_flex()
          .h(22)
          .gap(6)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("One-off message"))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`to ${this.oneOff.name}`))
          .child(div().flex_1())
          .child(
            div()
              .id("oneoff-close")
              .h(20)
              .w(20)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => closeOverlay(id))
              .child(svg("mods/razd-tasks/close.svg").size(11)),
          ),
        Input.new(this.oneOffText)
          .h(30)
          .px(8)
          .rounded(6)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .text_size(12.5)
          .text_color(t.foreground),
        // Paste with the keyboard as usual; a picture in the clipboard becomes this.
        h_flex()
          .gap(6)
          .items_center()
          .child(
            div()
              .id("oneoff-image")
              .h(24)
              .px(8)
              .rounded(6)
              .border_1()
              .border_color(t.input)
              .bg(t.raised)
              .text_color(t.foreground)
              .text_size(11.5)
              .cursor_pointer()
              .hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => this.pasteImage(cx))
              .child(this.oneOffBusy ? "Reading the clipboard…" : "Paste an image"),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11)
              .text_color(t.dim)
              .child(this.oneOffImage ?? "Ctrl+V a screenshot here, or use the button"),
          ),
        this.oneOffError ? div().text_size(11).text_color(t.destructive ?? t.muted).child(this.oneOffError) : null,
        div().flex_1(),
        h_flex()
          .justify_end()
          .gap(8)
          .child(button("cancel", "Cancel", false, () => closeOverlay(id)))
          .child(button("send", "Send", true, (_e, cx) => this.sendOneOff(cx))),
      ].filter(Boolean));
  }

  // The extra list's form: one block per task (name, description, commands) and a save
  // button. A row's fields are retained Input/Textarea states, so they live here.
  renderEdit(cx) {
    const t = theme();
    const id = props().overlay;
    const field = (state) =>
      Input.new(state).h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground);
    const button = (key, text, primary, action) =>
      h_flex()
        .id(`edit-${key}`)
        .h(28)
        .px(12)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(action)
        .child(text);
    return v_flex()
      .id("razd-extra-form")
      .size_full()
      .min_h(0)
      .p(14)
      .gap(8)
      .bg(t.popover)
      .text_size(12.5)
      .children([
        h_flex()
          .h(22)
          .gap(6)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("Extra tasks"))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${this.edit.dir}/${EXTRA}`))
          .child(
            div()
              .id("edit-close")
              .h(20)
              .w(20)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => closeOverlay(id))
              .child(svg("mods/razd-tasks/close.svg").size(11)),
          ),
        div()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(6)
          .flex_col()
          .when(this.formBusy, (el) => el.child(div().p(2).text_size(11).text_color(t.dim).child("Reading…")))
          .when(this.formForeign, (el) => el.child(div().p(2).text_size(11).text_color(t.dim).child("This file was written by hand; edit it in the File tab")))
          .when(!this.formBusy && !this.formForeign, (el) =>
            el
              .when(!this.formRows.length, (el2) => el2.child(div().p(2).text_size(11).text_color(t.dim).child("No extra tasks yet")))
              .children(
                this.formRows.map((r, i) =>
                  v_flex()
                    .id(`edit-row-${i}`)
                    .gap(4)
                    .p(8)
                    .rounded(7)
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.border)
                    .children([
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(field(r.name).flex_1())
                        .child(
                          div()
                            .id(`edit-del-${i}`)
                            .h(20)
                            .w(20)
                            .flex_none()
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(4)
                            .cursor_pointer()
                            .text_color(t.muted)
                            .hover((s) => s.bg(t.hover).text_color(t.foreground))
                            .tooltip("Remove this task")
                            .on_click((_e, cx) => this.dropRow(i, cx))
                            .child(svg("mods/razd-tasks/close.svg").size(11)),
                        ),
                      field(r.desc),
                      Textarea.new(r.cmds)
                        .w_full()
                        .rounded(6)
                        .border(1)
                        .border_color(t.input)
                        .bg(t.background)
                        .p(6)
                        .font_family(settings()?.font_family ?? "monospace")
                        .text_size(settings()?.font_size ? Math.min(12, settings().font_size) : 12)
                        .text_color(t.foreground)
                        .tooltip("One command per line; blank lines are dropped when saving"),
                    ]),
                ),
              )
              .child(
                h_flex()
                  .id("edit-add")
                  .h(24)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.addRow(cx))
                  .child(svg("mods/razd-tasks/plus.svg").size(11).text_color(t.muted))
                  .child(div().text_size(11).text_color(t.muted).child("Add a task")),
              ),
          ),
        this.formError ? div().text_size(11).text_color(t.destructive ?? t.muted).child(this.formError) : null,
        h_flex()
          .justify_end()
          .gap(8)
          .child(button("cancel", "Cancel", false, () => closeOverlay(id)))
          .child(button("save", "Save", true, (_e, cx) => this.saveEdit(cx))),
      ].filter(Boolean));
  }

  // The right-click face: the row's actions with their icons and words, so they can
  // be read instead of guessed. A choice goes to the panel through shared state.
  renderMenu(cx) {
    const t = theme();
    const id = props().overlay;
    const { file, name, shell } = this.menu;
    const close = () => closeOverlay(id);
    const pick = (mode) => {
      cx.stop_propagation();
      setShared(PICK, { id: randomId(), file, name, mode });
      close();
    };
    const entry = (mode, icon, label, hint) =>
      h_flex()
        .id(`menu-${mode}`)
        .h(26)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(5)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => pick(mode))
        .child(svg(icon).size(13).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(12).text_color(t.foreground).child(label))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(hint));
    return v_flex()
      .id("razd-menu")
      .size_full()
      .bg(t.surface)
      .p(4)
      .gap(1)
      .text_size(12)
      .children([
        div().px(8).pt(2).pb(4).text_size(11).text_color(t.dim).truncate().child(name),
        entry("down", "mods/pane/split-down.svg", "Run below", "in a new pane"),
        entry("right", "mods/pane/split-right.svg", "Run right", "in a new pane"),
        entry("queue", "mods/razd-tasks/queue.svg", "Queue command", "when the pane is free"),
        entry("cmd", "mods/razd-tasks/play.svg", shell ? "Run now" : "Send command", "the chosen pane"),
        ...(shell
          ? []
          : [
              entry("queue-chat", "mods/razd-tasks/queue-chat.svg", "Queue message", "when the agent is free"),
              entry("chat", "mods/razd-tasks/chat.svg", "Send message", "the chosen pane"),
            ]),
      ]);
  }

  // The dialog face: every tab's runs, newest first (opened by `all` or `razd-tasks.history`).
  renderAll(cx) {
    const t = theme();
    const id = props().overlay;
    const history = this.history();
    const close = () => closeOverlay(id);
    return v_flex()
      .id("razd-history-dialog")
      .size_full()
      .bg(t.surface)
      .p(12)
      .gap(6)
      .text_size(12.5)
      .children([
        h_flex()
          .h(22)
          .gap(6)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("Run history"))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${history.length}`))
          .child(div().flex_1())
          .child(
            div()
              .id("clear-history")
              .px(6)
              .py(2)
              .rounded(5)
              .cursor_pointer()
              .text_size(11)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                setShared(HISTORY, []);
                cx.notify();
              })
              .child("clear all"),
          )
          .child(
            div()
              .id("close-history")
              .h(20)
              .w(20)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(close)
              .child(svg("mods/razd-tasks/close.svg").size(11)),
          ),
        div()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(1)
          .flex_col()
          .when(!history.length, (el) => el.child(div().p(2).text_size(11).text_color(t.dim).child("Nothing run yet")))
          .children(
            history.map((entry) =>
              h_flex()
                .id(`h-${entry.id}`)
                .h(22)
                .px(4)
                .gap(8)
                .items_center()
                .rounded(4)
                .hover((s) => s.bg(t.hover))
                .tooltip(`${entry.what}\n${new Date(entry.at).toLocaleString()}`)
                .child(div().flex_none().w(52).text_size(11).text_color(t.dim).child(timeAgo(entry.at)))
                .child(div().flex_none().max_w(140).truncate().font_semibold().text_color(t.foreground).child(entry.task))
                .child(div().flex_none().text_size(11).text_color(t.dim).child("→"))
                .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.accent).child(entry.where))
                .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(entry.what)),
            ),
          ),
      ]);
  }

  // What was run in this tab, newest first; a click runs it again.
  renderHistory(t) {
    const tab = this.shownTab();
    const history = this.history().filter((e) => e.tab === tab);
    if (!history.length) return null;
    const p = this.project;
    return v_flex()
      .id("razd-history")
      .flex_none()
      .max_h(160)
      .gap(1)
      .border_t(1)
      .border_color(t.border)
      .pt(4)
      .children([
        h_flex()
          .h(16)
          .gap(5)
          .items_center()
          .child(div().flex_1().text_size(11).text_color(t.dim).child("History"))
          .child(
            div()
              .id("history-all")
              .px(4)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip(`All ${history.length} runs`)
              .on_click((_e, _cx) => openHistory())
              .child("all"),
          )
          .child(
            div()
              .px(4)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Clear the history")
              .on_click((_e, cx) => {
                setShared(HISTORY, []);
                cx.notify();
              })
              .child("clear"),
          ),
        ...history.slice(0, 6).map((entry) =>
          h_flex()
            .id(`history-${entry.id}`)
            .h(18)
            .gap(6)
            .items_center()
            .rounded(4)
            .hover((s) => s.bg(t.hover))
            .tooltip(`${entry.what}\n${new Date(entry.at).toLocaleTimeString()} → ${entry.where}`)
            .on_click((_e, cx) => {
              if (!p) return;
              const task = this.allTasks().find((x) => x.name === entry.task);
              if (task) this.launch(task, this.isShell(this.targetPane(location())) ? "cmd" : "auto", cx);
            })
            .child(div().flex_none().text_size(11).text_color(t.dim).child(timeAgo(entry.at)))
            .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.foreground).child(entry.task))
            .child(div().flex_none().text_size(11).text_color(t.dim).child("→"))
            .child(div().flex_none().max_w(90).truncate().text_size(11).text_color(t.accent).child(entry.where))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(entry.what)),
        ),
      ]);
  }

  // Waiting messages of the shown tab, oldest first; a click on a row drops it.
  renderQueue(t) {
    const queue = this.queue();
    if (!queue.length) return null;
    const paused = this.stopped();
    const live = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const tab = this.shownTab();
    const shown = queue.map((item, i) => ({ item, i })).filter(({ item }) => live.get(item.terminal)?.tab === tab);
    const hidden = queue.filter((item) => live.has(item.terminal) && live.get(item.terminal).tab !== tab).length;
    if (!shown.length && !hidden) return null;
    // One block per pane: two agents can share a program name, so a group is
    // labelled with the same index its `Run in` chip has.
    const order = new Map(this.targets().map((p, i) => [p.terminal, i + 1]));
    const groups = new Map();
    for (const entry of shown) {
      const list = groups.get(entry.item.terminal) ?? [];
      list.push(entry);
      groups.set(entry.item.terminal, list);
    }
    return v_flex()
      .id("razd-queue")
      .flex_none()
      .max_h(180)
      .gap(3)
      .border_t(1)
      .border_color(t.border)
      .pt(4)
      .children(
        [...groups].slice(0, 6).map(([terminal, list]) => {
          const pane = live.get(terminal);
          return v_flex()
            .gap(1)
            .child(
              h_flex()
                .h(16)
                .gap(5)
                .items_center()
                .when(paused[terminal] ?? pane?.status, (el) =>
                  el.child(div().flex_none().size(6).rounded(3).bg(paused[terminal] ? t.blocked : t[pane?.status])),
                )
                .child(
                  div()
                    .flex_none()
                    .text_size(11)
                    .text_color(t.foreground)
                    .child(`${order.get(terminal) ?? ""}${order.has(terminal) ? ": " : ""}${this.paneLabel(pane) || list[0].item.name}`),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(paused[terminal] ? "stopped" : pane ? (pane.status ?? "shell") : "pane gone"),
                )
                .child(div().flex_none().text_size(11).text_color(t.dim).child(`${list.length}`))
                .when(paused[terminal], (el) =>
                  el.child(
                    h_flex()
                      .id(`queue-start-${terminal}`)
                      .h(16)
                      .px(7)
                      .flex_none()
                      .rounded(4)
                      .items_center()
                      .bg(t.solid)
                      .text_color(t.solid_foreground)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.accent).text_color(t.accent_foreground))
                      .tooltip("Start the queue: the agent gets the waiting messages")
                      .on_click((_e, cx) => this.resume(terminal, cx))
                      .child(svg("mods/razd-tasks/play.svg").size(10).flex_none())
                      .child(div().ml(4).text_size(10).child("Start queue")),
                  ),
                )
                .child(
                  div()
                    .flex_none()
                    .size(14)
                    .rounded(4)
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip("Clear this agent's queue")
                    .on_click((_e, cx) => this.clearQueue(terminal, cx))
                    .child(div().text_size(11).text_color(t.dim).child("×")),
                ),
            )
            .when(paused[terminal], (el) =>
              el.child(
                div()
                  .flex_none()
                  .pl(10)
                  .text_size(10)
                  .text_color(t.dim)
                  .child("You stopped this agent's turn: the queue waits until Start."),
              ),
            )
            .children(
              list.slice(0, 6).map(({ item, i }) =>
                h_flex()
                  .id(`queue-${i}`)
                  .h(18)
                  .pl(10)
                  .pr(2)
                  .gap(6)
                  .items_center()
                  .rounded(4)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .tooltip("Click to drop this message")
                  .on_click((_e, cx) => this.unqueue(i, cx))
                  .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(item.text))
                  .child(div().flex_none().text_size(11).text_color(t.dim).child("×")),
              ),
            );
        }),
      )
      .when(hidden > 0, (el) =>
        el.child(
          div()
            .flex_none()
            .px(4)
            .text_size(11)
            .text_color(t.dim)
            .child(`${hidden} more in other tabs`),
        ),
      );
  }
}

