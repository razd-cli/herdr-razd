# herdr-razd

herdr mod: lists the tasks of a `Razdfile.yml` (or `Taskfile.yml`) and runs them
where you want.

## Install

```sh
cp -r mods/razd-tasks ~/.config/herdr-app/mods/razd-tasks
```

The layout entry (`layouts/space-lists.json`) adds the panel on the right and a
28px bar at the bottom of the workspace, carrying `New terminal` / `Split right` /
`Run default`.

## Panel

- Finds the nearest `Razdfile.yml`, `Razdfile.yaml`, `Taskfile.yml` or
  `Taskfile.yaml` walking up five folders from the focused pane; when a folder
  has both, chips at the top switch between them.
- `razd list --json` for a Razdfile, `task --list-all --json` for a Taskfile
  (tasks without a description get one `task --summary` each for their commands).
- Re-reads itself when the file's size or mtime changes (checked every 3 s while
  the window is visible), or immediately on `⟳`.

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

The `Run in` chips pick the target: the shells and agents of the tab being shown,
with the status dot of an agent. Clicking the row itself runs the task in
whichever way suits the target.

## Message queue

A task with several `cmds` is one task, not one shell line: each command goes to
an agent on its own (queued one entry per command, or sent in order with 1.5 s
between them). When every step is an `echo` the task is just things to say, so
each becomes its text; as soon as one step is a real command the whole task is a
script and every step goes as `!command`, echoes included. A task with real
commands still goes as `!razd … <task>` when you click the row, so it runs in one
go.

Waiting work lives in `shared("razd-tasks.queue")`, one entry per item
(`{terminal, name, text, kind}`; `kind` is `chat` or `cmd`). A 2 s timer sends the
next item to a free terminal — an agent whose status is `idle` or `done`, or a
shell whose foreground process is the shell itself — then holds that terminal for
5 s so it can start working. Entries for terminals that are gone are dropped. The
bottom of the panel lists the queue; clicking a row drops that item.

The panel lists only messages for the shown tab, one block per agent (status dot,
name, count) with its messages under it; messages queued for other tabs are
summed in `N more in other tabs` and still get delivered.

Below the tasks: the queue, then the run history — the newest six, with what ran,
where and how long ago. Clicking a history row runs that task again; `all` opens
`mods/razd-tasks-history` in a dialog with the whole list (last 60); `clear`
empties it. History lives in `shared("razd-tasks.history")`.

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
