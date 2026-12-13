#!/usr/bin/env bash
# Install the razd-tasks panel, and put its button in the tab row beside
# Files / Changes. Safe to run again.
set -euo pipefail

app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
here=$(cd "$(dirname "$0")" && pwd)

mkdir -p "$app/mods/razd-tasks"
cp -r "$here/mods/razd-tasks/." "$app/mods/razd-tasks/"
rm -f "$app/mods/razd-tasks"/gpui-kit.d.ts "$app/mods/razd-tasks"/jsconfig.json
# One mod now; an install that had the old dialog mod drops it.
rm -rf "$app/mods/razd-tasks-history"

# Herdr replaces its shipped mods on every start, so the tab row with our button is
# a copy of sheet-tabs, with its own paths and popup retargeted.
clone=$app/mods/sheet-tabs-razd
[ -f "$clone/main.js" ] || {
  cp -r "$app/mods/sheet-tabs" "$clone"
  sed -i -e 's|mods/sheet-tabs/|mods/sheet-tabs-razd/|g' -e 's|"sheet-tabs"|"sheet-tabs-razd"|g' "$clone/main.js"
  printf '{\n  "place": "none",\n  "title": "Sheet tabs (Razd)"\n}\n' > "$clone/mod.json"
}

# The patch: a Razd panel in the row's panel list, and one button per panel the
# layout's panel stack actually holds.
python3 - "$clone/main.js" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p).read()
if "PANEL_LABEL" not in s:
    s = s.replace(
        "const TAB_HEIGHT = 35;",
        "const TAB_HEIGHT = 35;\n"
        "// The panel stack's children this tab row can switch, in button order.\n"
        'const PANELS = ["razd", "files", "changes"];\n'
        'const PANEL_LABEL = { razd: "Razd", files: "Files", changes: "Changes" };\n'
        'const PANEL_ICON = { razd: "mods/razd-tasks/razd.svg", files: "mods/files/file.svg", changes: "mods/changes/changes.svg" };\n',
        1)
    s = re.sub(r'    const panelWidths = \(enabled\.includes\("files"\) \? 64 : 0\) \+ \(enabled\.includes\("changes"\) \? 86 : 0\);\n    const iconWidths = enabled\.filter\(panel => panel === "files" \|\| panel === "changes"\)\.length \* 32;',
        '    // "razd" is this mod\'s own panel: the razd-tasks mod docked in the layout\'s panel stack.\n'
        '    const panels = PANELS.filter(id => enabled.includes(id));\n'
        '    const panelWidths = panels.reduce((n, id) => n + PANEL_LABEL[id].length * 7 + 34, 0);\n'
        '    const iconWidths = panels.length * 32;', s)
    s = s.replace('    const enabled = shared("workspace.panels") ?? ["files", "changes"];',
        '    // The stack is what exists; the welcome\'s list only gates the shipped pair, so a\n'
        '    // panel added to the layout by hand (razd-tasks) gets its button without extra state.\n'
        '    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");\n'
        '    const stack = (body?.children ?? []).map(c => c.id);\n'
        '    const shipped = shared("workspace.panels") ?? ["files", "changes"];\n'
        '    const enabled = PANELS.filter(id => stack.includes(id) && (id === "razd" || shipped.includes(id)));', 1)
    s = s.replace('    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");\n    this.syncPanel(space, panel, body, enabled, cx);',
        '    this.syncPanel(space, panel, body, enabled, cx);', 1)
    s = s.replace('''        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))''',
        '        .children(panelIcons ? panels.map((id) => panelButton(id, PANEL_LABEL[id], PANEL_ICON[id])) : [])', 1)
    open(p, "w").write(s)
    print("patched", p)
else:
    print("already patched", p)
PY

# Wire the shown layout: our mod as a child of its panel stack (the Files/Changes
# spot) and the tab row pointed at the patched copy. A layout that also has the
# old 28px "work-bottom" bar block loses it. Idempotent.
python3 - "$app" <<'PY'
import json, os, sys
app = sys.argv[1]
try:
    name = json.load(open(f"{app}/shared.json")).get("layout") or "main"
except OSError:
    name = "main"
path = f"{app}/layouts/{name}.json"
try:
    doc = json.load(open(path))
except OSError:
    print(f"no layout at {path}; add the panel by hand")
    raise SystemExit(0)

def nodes(node):
    yield node
    for child in node.get("children") or []:
        yield from nodes(child)

changed = False
allnodes = list(nodes(doc))
body = next((n for n in allnodes if n.get("id") == "panel-body" and n.get("type") == "stack"), None)
if body is None:
    print(f"{name}: no panel stack; the palette entry still opens the panel")
else:
    kids = body.setdefault("children", [])
    if not any((c.get("content") or {}).get("mod") == "razd-tasks" for c in kids):
        kids.insert(0, {"id": "razd", "type": "block", "content": {"mod": "razd-tasks"}})
        changed = True
for n in allnodes:
    if n.get("id") == "tabs" and (n.get("content") or {}).get("mod") == "sheet-tabs":
        n["content"]["mod"] = "sheet-tabs-razd"
        changed = True
    kids = n.get("children") or []
    def is_bar(c):
        content = c.get("content") or {}
        return content.get("mod") == "razd-tasks" and (content.get("props") or {}).get("bar")
    keep = [c for c in kids if not is_bar(c)]
    if len(keep) != len(kids):
        n["children"] = keep
        changed = True
if changed:
    json.dump(doc, open(path, "w"), indent=2)
    print(f"{name}: panel wired" + ("; tab row switched to sheet-tabs-razd" if any((n.get("content") or {}).get("mod") == "sheet-tabs-razd" for n in allnodes) else ""))
else:
    print(f"{name}: already wired")
PY

herdr-app check "$clone" >/dev/null && echo "check passed: sheet-tabs-razd"
herdr-app check "$app/mods/razd-tasks" >/dev/null && echo "check passed: razd-tasks"

cat <<'TXT'

Installed. The Razd button sits in the tab row before Files; the panel opens in
the layout's right panel. Without a panel stack (another layout), use "Razd
tasks: open the panel" in the command palette, or bind `razd-tasks.toggle`:

  { "global": { "ctrl-shift-r": "razd-tasks.toggle" } }

Restart Herdr after an update of the shipped mods if the tab row looks plain:
the patch lives in mods/sheet-tabs-razd, a copy Herdr does not replace.
TXT
