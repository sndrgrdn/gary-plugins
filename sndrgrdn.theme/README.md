# Theme

Switches between the [Omarchy](https://github.com/omacom/omarchy) themes with a picker, and applies the chosen theme to Gary, the wallpaper, and your apps. It is the Gary version of [theme-switcher](https://github.com/sndrgrdn/theme-switcher).

![Theme picker over the Solitude wallpaper: the Solitude preview in the middle, the other themes as narrow slices on both sides, and its name below](screenshot.png)

## Use

- **ctrl+alt+cmd+space** opens the picker. The selected theme's preview fills the middle, and the other themes sit on both sides.
  - Type to filter by name.
  - Left and right, or tab and shift+tab, move the selection.
  - Return applies the theme.
  - Escape clears the filter, then closes the picker.
- **ctrl+alt+shift+cmd+space** shows the theme's next wallpaper.

## What a theme changes

Applying a theme updates each of these that is installed:

- macOS light or dark mode
- the wallpaper on every display; it is put back when a workspace switch changes it
- Gary's palette, `~/.config/gary/palette.toml`, so the bar, every plugin, and Gary WM (`gary:<key>` border colours) follow it
- Gary's bar opacity, from the theme's `shell.toml` `[bar] background-alpha`, unless `~/.config/gary/theme.json` sets `bar.background-alpha` itself, which wins
- dinky
- Rex
- pi
- Claude Code
- OpenCode
- Herdr
- Ghostty
- Hunk
- Helium
- Cursor
- T3 Code
- Superego

The first time it changes an app's config file, it keeps a copy of the original in `~/Library/Application Support/Gary/theme/backups`. It writes what it did to `apply.log` in the same folder.

T3 Code is themed through the theme the plugin publishes: `omarchy.json` in `~/.t3/userdata/themes`, which the plugin also selects in T3 Code's own settings. T3 Code watches that folder, so a running window retints on every switch. Its corners follow `radius` in `~/.config/gary/theme.json`, and its text follows `fonts` there.

Superego is themed the same way: the plugin publishes `omarchy.json` in `~/.superego/themes` (which Superego watches for live reload) and selects `omarchy` over `~/.superego/superego-app.sock` when Superego is running, or in `~/.superego/app-settings.json` when it is closed.

## Themes

The plugin downloads all 48 [Pristine](https://github.com/bjarneo/pristine) themes from bjarneo's latest `omarchy-*-theme` repositories into `~/Library/Application Support/Gary/theme/pristine`, with each theme's colors, preview and wallpapers, skipping the intro videos. Ids keep the repository version, such as `gruvbox-v2` and `tokyo-night-v3`, while names drop it, so the picker shows Gruvbox and Tokyo Night. Themes without a preview image or wallpaper are left out. The old Omarchy themes and their shared background clone are removed on start. Put your own themes in `~/.config/gary/themes`, using the same layout as an Omarchy theme. On first start it moves the data from the old `Theme Switcher` folders into these Gary ones.

## Commands

```sh
gary call sndrgrdn.theme list                  # every theme, marking the current one
gary call sndrgrdn.theme current               # the current theme and wallpaper
gary call sndrgrdn.theme set "Tokyo Night"    # apply a theme by name or id
gary call sndrgrdn.theme background previous   # or next
gary call sndrgrdn.theme update                # download the latest Pristine themes
gary call sndrgrdn.theme picker                # open the picker
gary call sndrgrdn.theme helium setup          # install the privileged helper for Helium
gary call sndrgrdn.theme helium status         # check the helper
gary call sndrgrdn.theme helium remove         # remove the helper
```

## Setup

Helium needs a privileged helper to set its colors. Install it with `gary call sndrgrdn.theme helium setup`, which asks for your password once. `helium status` checks it and `helium remove` deletes it. The helper is `/Library/PrivilegedHelperTools/com.sndrgrdn.gary.helium` with its rule in `/etc/sudoers.d/gary-helium`. Every other app needs no setup.

Name a Nerd Font `icon` in `~/.config/gary/theme.json`. The picker's search icon is one of its glyphs:

```json
{ "fonts": { "icon": { "family": "JetBrainsMono Nerd Font", "size": 13, "weight": "regular" } } }
```

## Install

This plugin ships in the `sndrgrdn/gary-plugins` package. Installing the package adds every plugin in it:

```sh
gary plugin install git:github.com/sndrgrdn/gary-plugins
```

To use only this plugin, turn the others off with `gary plugin disable <id>`.

## Develop

Gary reloads the plugin each time you save an entry file. Type-check it with `npx -p typescript tsc -p .`.
After you change `uses` or `subscribes` in `manifest.json`, run `gary plugin types .` to refresh `gary.d.ts`.
