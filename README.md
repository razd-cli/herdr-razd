# herdr-razd

herdr mod: lists the tasks of a `Razdfile.yml` (or `Taskfile.yml`) and runs them
where you want.

## Install

```sh
ln -s "$PWD/mods/razd-tasks" ~/.config/herdr-app/mods/razd-tasks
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
| 💬 chat (agents only) | sends the task to the agent as a message: `echo hi` → `hi`, anything else as its text |
| ▶ cmd | sends the command line, escaped for the agent (`!razd … hello`) |
| ⏱ queue (agents only) | queues the chat message; it is sent once the agent is idle or done |

The `Run in` chips pick the target: any terminal of the active space, shell or
agent, with the agent's status dot. Clicking the row itself runs the task in
whichever way suits the target.

## Message queue

Waiting messages live in `shared("razd-tasks.queue")`, one entry per message
(`{terminal, name, text}`). A 2 s timer sends the next one to an agent whose
status is `idle` or `done`, then holds that terminal for 5 s so the agent can
start working. Entries for panes that are gone are dropped. The bottom of the
panel lists the queue; clicking a row drops that message.

Agents report their state with `OSC 7501;state=idle:app=<name>`; that is what
`idle` in the queue logic means.
