# Gary WM

Shows the workspaces and active binding mode of Gary WM in the bar, one row per display, streamed live over `gary-wm subscribe --all`.

- The focused workspace shows a glyph for its layout: `󰝥` for accordion and `󱓻` for dwindle/tiles. Other workspaces show their number.
- Empty workspaces are dimmed.
- Click a workspace to switch to it.
- Right-click the workspace row to open the Gary WM menu (layout, re-tile, reload config, enable/disable, quit).
- Each display shows only its own workspaces.
- Non-`main` binding modes appear beside the workspace row.

The plugin has two parts. A service holds a single `gary-wm subscribe --all` stream, publishes workspaces, focused app, and mode as the `sndrgrdn.wm` topic, and reconnects automatically if Gary WM restarts. No `[hooks]` entries are needed in `~/.config/gary/wm.toml`. [Front App](../sndrgrdn.front-app) and [Theme](../sndrgrdn.theme) read the topic too.

## Setup

- Install `gary-wm` so it is on your `PATH` (for example via `just install`, which links `~/.local/bin/gary-wm`).
- Use a Nerd Font for the bar, such as `JetBrainsMono Nerd Font Mono`, so the layout glyphs show.
- Enable the plugin with `gary plugin enable sndrgrdn.wm`.

`gary call sndrgrdn.wm state` prints what the service knows.

## Develop

Gary reloads the plugin each time you save an entry file. Run `npm install` once at the repository root for the `effect` types, then type-check it with `npx tsc -p .`.
After you change `uses` or `subscribes` in `manifest.json`, run `gary plugin types .` to refresh `gary.d.ts`.
