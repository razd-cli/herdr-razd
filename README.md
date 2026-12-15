# herdr-razd

herdr mod: lists the tasks of a `Razdfile.yml` (or `Taskfile.yml`) and runs them
where you want.

## Tell your agent

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout:
https://github.com/razd-cli/herdr-razd/tree/main
```

## Install

```sh
cp -r mods/razd-tasks ~/.config/herdr-app/mods/razd-tasks
```

`install.sh` installs the mods *and* wires the layout: the panel as a child of
the `panel-body` stack (the Files/Changes spot) and the tab row pointed at
`sheet-tabs-razd`, which draws the **Razd** button. Run `./install.sh` from the
repository root; it is safe to repeat.

## Panel

- Finds the nearest `Razdfile.yml`, `Razdfile.yaml`, `Taskfile.yml` or
  `Taskfile.yaml` walking up five folders from the focused pane; when a folder
  has both, chips at the top switch between them.
- `razd list --json` for a Razdfile, `task --list-all --json` for a Taskfile
  (tasks without a description get one `task --summary` each for their commands).
- Re-reads itself when the file's size or mtime changes (checked every 3 s while
  the window is visible), or immediately on `⟳`.
- The `Tasks N` / `File` chips at the top right switch the body: the task list,
  or the taskfile itself in a read-only editor (line numbers, YAML colors).
- A **global** Razdfile at `~/.razd/Razdfile.yml` (or `.yaml`) is listed too: its
  tasks come under a `Global` heading with the file's path, and a `global` chip
  next to the project's file chips shows it in `File`. Both files are listed in
  full even when they share a task name (`hello` appears in each section), and
  each row runs the file it came from with
  `-d` set to that file's folder, so a global task runs in `~/.razd`.
  The file is watched like the project's; creating or removing it updates the
  list within 3 s. On another machine the file comes from that machine's
  `$HOME`. Start from `examples/Razdfile.yml`:

  ```sh
  mkdir -p ~/.razd && cp examples/Razdfile.yml ~/.razd/Razdfile.yml
  ```
- Click a list's heading (or **Razd tasks: show or hide global tasks** /
  **… the project's tasks** in the palette) to fold that list away: the heading
  stays with its count, and the `global` file chip goes with the global tasks.
  Both choices are shared (`razd-tasks.global`, `razd-tasks.local`), so every
  copy of the panel agrees, and they survive a restart. The `Local` heading
  appears only when there is a second list, or when the project's own list is
  folded.
- **Extra**: a list of your own, one per folder, in `Taskfile.extra.yml` beside
  the project's taskfile. Its tasks come under an `Extra` heading with an
  `edit` link, and `Tasks N` counts them. The `edit` link (or **Razd tasks: edit
  the extra list**, or `+ Extra` when the folder has none yet) opens a form: one
  block per task with its name, its description and its commands, one command
  per line; `Add a task` and `×` add and drop rows; `Save` writes the file and
  the panel re-reads it within 3 s. `Enter` in the name jumps to the
  description, and there to the commands, where it starts a new line; the
  commands box is monospaced and grows to eight lines. A blank row or a blank
  line is dropped on save, so an untouched new list saves as empty. The list
  folds from its heading
  (`razd-tasks.extra`) and its `extra` chip opens it in `File`.
  The file is a Taskfile v3 written as JSON — JSON is valid YAML, so `task`
  reads and runs it (razd accepts no other file name, so an extra task runs
  through `task` even in a Razdfile project). Saving is refused when the file
  changed under the form, and when the file was written by hand (YAML): its
  tasks still list and run, but the form does not rewrite it — edit it in `File`
  instead. The form writes only on this machine; on another machine's space the
  panel lists the file but refuses to save.
- A task with more than one step (its `deps` plus its `cmds`) gets a chevron: it
  opens into one 18 px line per step, `dep` marked in the theme's blue. Closed,
  the row reads `N steps · <first step>`.

## The tab-row button

`razd-tasks` is a panel of the tab row beside **Files** and **Changes**: the
layout's `panel-body` stack holds it as `{"id":"razd","type":"block","content":
{"mod":"razd-tasks"}}`, and the tab row draws a button for every stack child it
finds there (its own list of known ids: `razd`, `files`, `changes`), so the
button needs no extra setting.

That button lives in a copy of the shipped `sheet-tabs` mod
(`mods/sheet-tabs-razd`, made with `mod.clone`), because Herdr replaces shipped
mods on every start; the layout's `tabs` block points at the copy. Without it,
`razd-tasks.toggle` (the palette entry below) still opens the panel.

`mod.json` registers **Razd tasks: open the panel** (`razd-tasks.toggle`) in the
command palette, which also works from `keys.json`:

```json
{ "global": { "ctrl-shift-r": "razd-tasks.toggle" } }
```

`toggle` shows the panel in the layout's stack when there is one, and splits a
pane on the right when there is not.

## Running a task

Each row has icons on the right:

| Icon | What it does |
| --- | --- |
| split down / split right | opens a new pane that way and runs the task there |
| ⏱ command, later | queues the command line; runs once the pane is free |
| ▶ command | runs the command line now: in the shell, or `!razd … hello` to the agent |
| 💬⏱ message, later (agents only) | queues one message per command (`cmds:` runs them in order); each is sent once the agent is free |
| 💬 message (agents only) | sends the task to the agent now as a message: `echo hi` → `hi`, anything else as its text |

Icons run left to right in that order; the messages are last, so from the right
edge of the row 💬 is first, with the queued one just inside it.

Right-clicking a task opens the same actions as a menu, each with its icon and
its words: Run below, Run right, Queue command, Run now / Send command, and for
an agent Queue message and Send message. The row's icons stay for a quick
click; the menu is there when the glyphs are not enough to tell them apart.

The `Run in` chips pick the target: the shells and agents of the tab being shown,
with the status dot of an agent. Clicking the row itself runs the task in
whichever way suits the target.

A **One-off message** row sits under them (also **Razd tasks: one-off message** in
the palette): it opens a small dialog with one field, addressed to the pane
`Run in` picks now. `Enter` or `Send` queues the text for that pane — a message to
an agent, a command line to a shell — and the dialog closes. Nothing is written
to any file, so it is for a unique message under this project.

A screenshot in the clipboard can go with it: `Ctrl+V` in the field (or **Paste an
image**) runs `wl-paste --type image/png` (xclip when there is no `wl-paste`) and
saves the picture as `$TMPDIR/razd-tasks/paste-<time>.png`, then appends that path
to the message — so the agent receives a file path it can open. An empty
clipboard says so instead of writing a file. The folder is never cleaned up; it
is in the temp folder, so the system's own cleanup takes it.

## Message queue

A task with several `cmds` is one task, not one shell line: each command goes to
an agent on its own, queued one entry per command, so the 2 s timer sends the
next only after the previous turn ends. A task's `deps` come first, each once,
the way razd runs them.
An `echo` step loses its `echo` and goes as its text — a message;
any other step goes as `!command`, so the agent runs it. A task with real commands
still goes as `!razd … <task>` when you click the row, so it runs in one go.

Waiting work lives in `shared("razd-tasks.queue")`, one entry per item
(`{terminal, name, text, kind}`; `kind` is `chat` or `cmd`). A 2 s timer sends the
next item to a free terminal — an agent whose status is `idle` or `done`, or a
shell whose foreground process is the shell itself — then holds that terminal for
5 s so it can start working. Entries for terminals that are gone are dropped. The
bottom of the panel lists the queue, one block per pane; the block's header names
the pane the way its `Run in` chip does (`2: oh-my-pi`), so two agents sharing a
program name stay apart. Clicking a row drops that item, and the `×` at the right
of a block's header drops everything waiting for that pane.

To an agent the panel sends `hc send <t> <text>` without `--force` (so a
dialog in front of it is never answered for you) and without `--wait`: herdr
stops a wait after 30 s, so a working agent would raise an error instead. A
working or blocked agent gets nothing typed: the lines wait in the queue, and
the timer sends them once it is `idle` or `done`. A shell gets `--force`
straight away, since there is nothing to wait for.

An agent that goes `working` → `idle` was stopped by hand (`working` → `done` is
a turn that ended by itself). Typing into a stopped agent starts it again, so
that agent's queue is held: its block says you stopped the turn and gets a
**Start queue** button, and nothing is sent until you press it or the agent
works again. Holds live in `shared("razd-tasks.paused")` as `{terminal: at}`;
a hold goes with its queue and with its pane. The statuses are read with
`hc get <t> --json` for the terminals that hold queue items, not from `panes()`:
the app turns a `done` into `idle` once someone looks at the pane, which would
make every finished turn look like a stop.

The panel lists only messages for the shown tab, one block per agent (status dot,
name, count) with its messages under it; messages queued for other tabs are
summed in `N more in other tabs` and still get delivered.

Below the tasks: the queue, then the run history of **the tab you are looking
at** — the newest six, with what ran, where and how long ago. An entry is filed
under the tab its pane is in, so a queue send to another tab stays there.
Clicking a history row runs that task again; `all` opens the same mod as a
dialog with every tab's runs (last 60), also from the command palette
(**Razd tasks: run history**); `clear` empties it. History lives in `shared("razd-tasks.history")`, one entry per run:
`{id, at, task, where, what, tab}`.

A shell is free when the process in front of it is the shell itself
(`hc get <t>`: `foreground.pid === pid`); while a task runs there, the foreground
process is that task, so a queued command waits.

Agents report their state with `OSC 7501;state=idle:app=<name>`; that is what
`idle` in the queue logic means.

## Development

Copy the folder into the mods home rather than symlinking it: herdr does not
reload a mod through a symlink, so edits would not show up until a restart.

```sh
cp -r mods/razd-tasks ~/.config/herdr-app/mods/razd-tasks
herdr-app check mods/razd-tasks
```
