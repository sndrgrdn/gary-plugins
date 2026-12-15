import type { Binding, FocusedWindow } from "./topic";

const keyLabels: Record<string, string> = {
  left: "←",
  right: "→",
  up: "↑",
  down: "↓",
  esc: "⎋",
  tab: "⇥",
  enter: "↵",
  space: "␣",
  backspace: "⌫",
  "forward-delete": "⌦",
  "page-up": "PgUp",
  "page-down": "PgDn",
  home: "Home",
  end: "End",
  section: "§",
  minus: "-",
  equal: "=",
  "left-bracket": "[",
  "right-bracket": "]",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
  backtick: "`",
  "keypad-clear": "NumClear",
  "keypad-decimal": "Num.",
  "keypad-divide": "Num/",
  "keypad-enter": "Num↵",
  "keypad-equal": "Num=",
  "keypad-minus": "Num-",
  "keypad-multiply": "Num*",
  "keypad-plus": "Num+",
};

export function formatKey(key: string): string {
  if (key in keyLabels) return keyLabels[key];
  if (key.startsWith("keypad-")) return `Num${key.slice(7)}`;
  return key.toUpperCase();
}

export function formatShortcut(modifiers: readonly string[], key: string): string {
  const hasAlt = modifiers.includes("alt");
  const hasCtrl = modifiers.includes("ctrl");
  const hasCmd = modifiers.includes("cmd");
  const hasShift = modifiers.includes("shift");
  const keyText = formatKey(key);
  if (hasAlt && hasCtrl && hasCmd && hasShift) return `Hyper ⇧ ${keyText}`;
  if (hasAlt && hasCtrl && hasCmd) return `Hyper ${keyText}`;
  if (hasAlt && hasCtrl && hasShift) return `Meh ${keyText}`;
  const prefix = `${hasCtrl ? "⌃" : ""}${hasAlt ? "⌥" : ""}${hasShift ? "⇧" : ""}${hasCmd ? "⌘" : ""}`;
  return `${prefix}${keyText}`;
}

export function formatPath(path: string | null | undefined): string {
  if (!path) return "~/.config/gary/wm.toml";
  return path.replace(/^\/Users\/[^/]+/, "~");
}

export function readableLayout(win: FocusedWindow | null | undefined): string {
  if (!win) return "";
  if (win.fullscreen) return "Fullscreen";
  if (win.floating) return "Floating";
  if (win.layout === "h_accordion") return "Accordion H";
  if (win.layout === "v_accordion") return "Accordion V";
  if (win.layout === "h_tiles") return "Tiles H";
  if (win.layout === "v_tiles") return "Tiles V";
  return win.layout || "Tiled";
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function matchesQuery(modeName: string, binding: Binding, needle: string): boolean {
  if (!needle) return true;
  const cmdText = binding.commands.join(" ; ").toLowerCase();
  const shortcut = formatShortcut(binding.modifiers, binding.key).toLowerCase();
  return (
    cmdText.includes(needle) ||
    binding.combo.toLowerCase().includes(needle) ||
    shortcut.includes(needle) ||
    modeName.toLowerCase().includes(needle)
  );
}
