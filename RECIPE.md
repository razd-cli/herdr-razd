# herdr-razd

A panel beside Files and Changes that lists the `Razdfile.yml` /
`Taskfile.yml` of the space you are in, runs any task in a pane you pick, and
shows the taskfile itself.

![herdr-razd](preview.png)

## Install

One command, from the repository root:

```sh
./install.sh
```

It copies `mods/razd-tasks` into
`~/.config/herdr-app/mods/` (and removes the old `razd-tasks-history` folder),
makes `mods/sheet-tabs-razd` (a copy of the shipped
tab row with a Razd button added), wires the shown layout (`layouts/<name>.json`
from `shared.json`'s `layout`): the panel as the first child of the `panel-body`
stack and the `tabs` block pointed at the copy. Run it again after pulling: it
replaces the mods and re-checks; the copy and the layout are only patched when
they lack the change. `HERDR_APP_HOME` selects another Herdr home.

Requirements: `razd` for Razdfiles, `task` for Taskfiles, herdr-core (`hc`) —
the mods run `razd`/`task` with `exec` and type into panes with `hc send`.

Without a panel stack (another layout), the palette entry **Razd tasks: open the
panel** (`razd-tasks.toggle`, also usable from `keys.json`) opens the panel in a
split instead:

```json
{ "global": { "ctrl-shift-r": "razd-tasks.toggle" } }
```

## What you see

The Razd button sits in the tab row before Files and Changes; the panel opens in
the layout's right column (368 px by default, resizable), beside the terminal.
Its header: `razd` / `Taskfile` with the file name when a folder holds both,
`Tasks N` and `File` chips, `⟳`. Under it the folder path, a `Run in` strip of
chips for every shell and agent pane of the shown tab, then the task list.

A task row is 28 px: a chevron when it has more than one step, the program icon,
the name in semibold, then `N steps · <first step>` or its single command in
11 px dim text, then five 20 px icons (split down, split right, queue command,
run command, and for agents queue message / send message). Hover fills the row.

Open, a task gets one 18 px line per step — `dep` in the theme's blue for a
dependency, `›` for a command. Below the list: the queue, then the run history
of the shown tab (six newest, then `all` and `clear`). The `File` chip replaces
the list with the taskfile in a read-only editor: line numbers, YAML colors from
the theme, scrolled inside the panel.

## How it behaves

- Finds the nearest `Razdfile.yml`, `Razdfile.yaml`, `Taskfile.yml` or
  `Taskfile.yaml` walking up five folders from the focused pane; chips switch
  when a folder has both. Re-reads on `⟳`, or when a file's size/mtime changes
  (every 3 s while the window is visible) — both the list and `File`.
- Also reads `~/.razd/Razdfile.yml` (or `.yaml`) on that machine: its tasks are
  listed under a `Global` heading and a `global` chip opens it in `File`; a name
  both files use appears in both sections (rows and their chevrons key off the
  source, `project:hello` vs `global:hello`), and a dependency resolves in the
  task's own file first. razd needs `-d` to be the
  file's folder, so a global task runs with `-d ~/.razd`. Clicking the `Global`
  or `Local` heading (or the palette's **Razd tasks: show or hide global
  tasks** / **… the project's tasks**) folds that list away; the states are
  `shared("razd-tasks.global")` and `shared("razd-tasks.local")` (`false`=hidden),
  default shown. `Local` shows only when a second list exists or it is folded.
- `razd list --json` (Razdfile) or `task --list-all --json` (Taskfile; a task
  with no description gets one `task --summary` for its commands).
- `Taskfile.extra.yml` beside the project's taskfile is the folder's own list:
  an `Extra` heading with `edit`, a `+ Extra` row when the file is absent, and a
  form (`props().edit`) that writes it. The file is Taskfile v3 as JSON, so
  `task` reads it; the form refuses hand-written YAML, a stale snapshot, and a
  remote machine. Its tasks fold from the heading (`razd-tasks.extra`) and have
  an `extra` chip in `File`.
- Under `Run in`, a **One-off message** row opens the dialog (`props().oneOff`):
  a field, **Paste an image**, Cancel/Send. `Enter`/Send adds one
  `razd-tasks.queue` entry for the pane `Run in` picked (chat to an agent, cmd
  to a shell); nothing is saved. A paste runs `sh` + `wl-paste --type image/png`
  (xclip fallback) into `$TMPDIR/razd-tasks/paste-<time>.png` and appends that
  path to the text; an empty clipboard (exit 3) reports it and leaves no file.
  The dialog is this machine's only: a remote space's clipboard is not this one.
- `Run in` picks the target; clicking a row runs the task there. Shell: one
  command line. Agent: an `echo` step becomes its text, any other step goes as
  `!command`, dependencies first, each once.
- Split down/right opens a pane and runs the task in it. The queue is
  `shared("razd-tasks.queue")`; a 2 s timer sends an entry once its pane is free
  (agent `idle`/`done`, or a shell at its prompt), holding that pane 5 s after.
- To an agent: `hc send <t> <text>` without `--force` (a dialog is never
  answered for you) and never with `--wait`: herdr stops a wait after 30 s, which
  showed up as an error. A working or blocked agent gets nothing typed — the
  lines queue and the 2 s timer sends them once it is `idle` or `done`. A shell
  gets `--force` at once.
- `working` → `idle` means the person stopped the agent (`working` → `done` is a
  turn that ended by itself), so that agent's queue is held: the block gets a
  **Start queue** button and a line saying you stopped the turn. `pause.js`
  does the transition (`pauseStep(seen, paused, agents, waiting)`), the panel
  keeps the statuses it saw, `resume` drops a hold, and a hold also goes away
  once the agent works again. Holds live in `shared("razd-tasks.paused")`.
  Statuses come from `hc get <t> --json` for the terminals holding queue items:
  `panes()` reports `done` as `idle` once the pane is looked at, so it cannot
  tell a finished turn from a stopped one.
- History is per tab: `{id, at, task, where, what, tab}`, filed under the tab
  its pane is in, so a queue send to another tab stays there. `all` opens the
  same mod as a dialog, with every tab's runs.
- The chevron state lives in the view (`this.expanded`), so it resets on reload.

## Built from

One mod and one patched copy:

- `mods/razd-tasks` — one mod, five faces: the panel, the history dialog (`props().overlay`),
  the extra-list form (`props().edit`), the one-off message dialog
  (`props().oneOff`) and the right-click task menu (`props().menu`). `extra.js` holds the extra file's format (and
  `extra.test.mjs` tests it). `mod.json`:
  `{"place":"right","size":300,"title":"Razd tasks","palette":[{"title":"Razd tasks: open the panel","command":"razd-tasks.toggle"},{"title":"Razd tasks: run history","command":"razd-tasks.history"},{"title":"Razd tasks: show or hide global tasks","command":"razd-tasks.global"},{"title":"Razd tasks: show or hide the project's tasks","command":"razd-tasks.local"},{"title":"Razd tasks: edit the extra list","command":"razd-tasks.extra"},{"title":"Razd tasks: one-off message","command":"razd-tasks.oneoff"}]}`
  (`words` cut here for space). The dialog copy skips the timers and the
  taskfile: it only reads `shared("razd-tasks.history")`.
- `mods/sheet-tabs-razd` — made by `install.sh` from the shipped `sheet-tabs`:
  a `PANELS`/`PANEL_LABEL`/`PANEL_ICON` table, buttons built from the layout's
  `panel-body` children (so a stack child gets a button), and the row's own
  popup retargeted to the copy.

`herdr` functions: `spaces`, `panes`, `terminals`, `focused`, `exec`, `hc`,
`readTextFile`, `writeTextFile`, `theme`, `checking`, `run`, `props`, `window`,
`shared`, `setShared`, `settings`, `layout`, `nextCommand`, `openOverlay`.
`gpui-kit`/`gpui-base`: `View`, `div`, `svg`, `image`, `v_flex`, `h_flex`,
`Editor`, `EditorState`, `InputState`, `Input`, `TextareaState`, `Textarea`.

Commands: `pane.split`, `pane.focus`, `tab.select`, `layout.show`,
`layout.hide`, `layout.select`. Programs: `razd`, `task`, `sh` (file stamps),
`hc` (`send`, `get`). Art: `razd.svg` (the Razd logo, recolored to
`currentColor`), `play.svg`, `queue.svg`, `queue-chat.svg`, `chat.svg`,
`refresh.svg`, `close.svg`, `plus.svg`, `file.svg`, `chevron-{right,down}.svg`.

## Watch out

- `hc` and Herdr's TUI are separate servers: herdr-core terminals have `t7`
  addresses, the TUI has `w1:p1` panes. The panel talks to herdr-core, so
  `herdr agent prompt` cannot see its panes — `hc send` is the primitive.
- A message to a blocked agent is refused on purpose; answer the dialog or queue
  it. To an agent the panel never passes `--force`.
- `EditorState` is a retained native handle: it is released when the file
  changes or the view closes, or a reload leaks one per read.
- The tab-row button only exists where the layout has a `panel-body` stack with
  a `razd` child: that is why the installer edits the layout. Herdr replaces
  shipped mods on every start, so the button lives in the copy, never in
  `mods/sheet-tabs` itself.
- `razd-tasks.toggle` is answered by a shown copy of the panel; a layout with
  several copies has several listeners, and each just shows the panel.
- The `File` tab is read-only. It shows the file as saved; an editor with
  unsaved changes is not seen until it writes.
- A `cmds` entry with `$` variables is sent literally to an agent (razd would
  have expanded it in a shell).
- The panel is not a terminal: it has no `nextCommand` focus handling beyond
  `toggle`, and the chevron state is not saved.

## Done when

`./install.sh` ends with both `check passed:` lines and `panel wired`. The tab
row shows **Razd** left of Files; clicking it opens the panel beside the
terminals with the tasks of that space. A multi-step task (`hi` in this repo's
Razdfile: 5 steps) shows a chevron and opens into five lines. Clicking `hello`
puts `hi` into the chosen pane (shell: `razd … hello`; agent: the message
`hi`), and the run appears under History for that tab only. Editing the
Razdfile updates both `Tasks N` and `File` within 3 s.
