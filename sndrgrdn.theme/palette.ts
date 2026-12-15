export type Palette = Record<string, string>;
export type Mode = "light" | "dark";

export function isHex(value: string) {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

export function rgb(hex: string): [number, number, number] | null {
  if (!isHex(hex)) return null;
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function channels(color: string) {
  const hex = (color.startsWith("#") ? color.slice(1) : color).toLowerCase();
  const digit = (i: number) => (i < hex.length && /[0-9a-f]/.test(hex[i]) ? parseInt(hex[i], 16) : -1);
  return [0, 2, 4].map((i) => digit(i) * 16 + digit(i + 1));
}

export function mix(start: string, end: string, amount: string) {
  const toNumber = (text: string) => (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text) ? Number(text) : 0);
  let fraction: number;
  if (amount.endsWith("%")) {
    fraction = toNumber(amount.slice(0, -1)) / 100;
  } else {
    fraction = toNumber(amount);
    if (fraction > 1) fraction /= 100;
  }
  fraction = Math.min(Math.max(fraction, 0), 1);
  const a = channels(start);
  const b = channels(end);
  const mixed = a.map((value, i) => Math.trunc(value * (1 - fraction) + b[i] * fraction + 0.5));
  return "#" + mixed.map((value) => (value >>> 0).toString(16).padStart(2, "0")).join("");
}

export function parsePalette(text: string): Palette {
  const colors: Palette = {};
  for (const line of text.split("\n")) {
    const equals = line.indexOf("=");
    const key = (equals < 0 ? line : line.slice(0, equals)).replace(/["' ]/g, "");
    if (!key || key.startsWith("#")) continue;
    let value = equals < 0 ? "" : line.slice(equals + 1);
    const open = value.search(/["']/);
    if (open >= 0) {
      value = value.slice(open + 1);
      const close = value.search(/["']/);
      if (close >= 0) value = value.slice(0, close);
    } else {
      value = value.replace(/^[ \t]+|[ \t]+$/g, "");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(key)) continue;
    if (!/^[A-Za-z0-9#(),._+/% -]*$/.test(value)) continue;
    colors[key] = value;
  }
  return colors;
}

export function resolvePalette(input: Palette, lightModeFile: boolean): Palette {
  const c: Palette = { ...input };
  const has = (key: string) => !!c[key];
  const get = (key: string) => c[key] ?? "";
  const firstSet = (...keys: string[]) => {
    const key = keys.find(has);
    return key ? get(key) : "";
  };
  const alias = (key: string, fallback: string) => {
    if (!has(key)) c[key] = get(fallback);
  };
  const derive = (key: string, value: () => string) => {
    if (!has(key)) c[key] = value();
  };

  const legacyPaletteAlias: Record<string, string> = {
    background: "bg",
    dark_background: "dark_bg",
    darker_background: "darker_bg",
    lighter_background: "lighter_bg",
    foreground: "fg",
    dark_foreground: "dark_fg",
    light_foreground: "light_fg",
    bright_foreground: "bright_fg",
  };
  for (const [key, short] of Object.entries(legacyPaletteAlias)) alias(key, short);

  derive("background", () => get("color0"));
  derive("foreground", () => get("color7"));
  if (has("background")) c.color0 = get("background");
  if (has("foreground")) c.color7 = get("foreground");

  const legacyAlias: Record<string, string> = {
    red: "color1",
    green: "color2",
    yellow: "color3",
    blue: "color4",
    magenta: "color5",
    cyan: "color6",
    bright_red: "color9",
    bright_green: "color10",
    bright_yellow: "color11",
    bright_blue: "color12",
    bright_magenta: "color13",
    bright_cyan: "color14",
  };
  for (const [key, ansi] of Object.entries(legacyAlias)) alias(key, ansi);
  alias("magenta", "purple");
  alias("bright_magenta", "bright_purple");

  derive("light_foreground", () => firstSet("color7", "foreground"));
  derive("bright_foreground", () => firstSet("color15", "foreground"));
  c.cursor = get("bright_foreground");
  derive("lighter_background", () => firstSet("color0", "background"));
  derive("dark_foreground", () => firstSet("color8", "foreground"));
  derive("muted", () => firstSet("color8", "dark_foreground"));
  derive("selection", () => firstSet("selection_background", "color8", "color0", "background"));
  derive("selection_background", () => get("selection"));
  derive("selection_foreground", () => get("bright_foreground"));
  derive("orange", () => get("yellow"));
  derive("brown", () => mix(get("orange"), "#000000", "50%"));

  derive("dark_background", () => mix(get("background"), "#000000", "25%"));
  derive("darker_background", () => mix(get("background"), "#000000", "50%"));
  for (const key of ["red", "yellow", "green", "cyan", "blue", "magenta"]) {
    derive(`bright_${key}`, () => mix(get(key), "#ffffff", "20%"));
  }
  alias("purple", "magenta");
  alias("bright_purple", "bright_magenta");

  const ansiAlias: Record<string, string> = {
    color0: "background",
    color1: "red",
    color2: "green",
    color3: "yellow",
    color4: "blue",
    color5: "magenta",
    color6: "cyan",
    color7: "foreground",
    color8: "muted",
    color9: "bright_red",
    color10: "bright_green",
    color11: "bright_yellow",
    color12: "bright_blue",
    color13: "bright_magenta",
    color14: "bright_cyan",
    color15: "bright_foreground",
  };
  for (const [key, semantic] of Object.entries(ansiAlias)) alias(key, semantic);
  alias("accent", "color4");

  for (const [key, short] of Object.entries(legacyPaletteAlias)) {
    if (has(key)) c[short] = get(key);
  }

  if (!has("mode")) c.mode = get("theme_type");
  if (!has("mode")) {
    const bg = rgb(get("background"));
    c.mode = lightModeFile ? "light" : bg ? (bg[0] + bg[1] + bg[2] > 382 ? "light" : "dark") : "dark";
  }
  c.theme_type = get("mode");
  return c;
}

export function createRenderer(palette: Palette) {
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(palette)) {
    values.set(`{{ ${key} }}`, value);
    values.set(`{{ ${key}_strip }}`, value.startsWith("#") ? value.slice(1) : value);
    const channelsRgb = rgb(value);
    if (channelsRgb) values.set(`{{ ${key}_rgb }}`, channelsRgb.join(","));
  }
  const mixPattern = /^\{\{\s*(mix|mix_strip|mix_rgb)\s+([A-Za-z0-9_]+)\s+([A-Za-z0-9_]+)\s+([0-9]+(?:\.[0-9]+)?%?)\s*\}\}$/;
  const mixValue = (token: string) => {
    const match = mixPattern.exec(token);
    if (!match) return undefined;
    const start = palette[match[2]];
    const end = palette[match[3]];
    if (start === undefined || end === undefined || !isHex(start) || !isHex(end)) return undefined;
    const mixed = mix(start, end, match[4]);
    if (match[1] === "mix_strip") return mixed.slice(1);
    if (match[1] === "mix_rgb") return rgb(mixed)!.join(",");
    return mixed;
  };
  return (template: string) => {
    let out = "";
    let index = 0;
    for (;;) {
      const open = template.indexOf("{{", index);
      if (open < 0) break;
      const close = template.indexOf("}}", open + 2);
      if (close < 0) break;
      const token = template.slice(open, close + 2);
      const value = values.get(token) ?? mixValue(token);
      if (value !== undefined) {
        out += template.slice(index, open) + value;
        index = close + 2;
      } else {
        out += template.slice(index, open + 1);
        index = open + 1;
      }
    }
    return out + template.slice(index);
  };
}

export function parseBarAlpha(text: string): number | null {
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = line.match(/^\[([A-Za-z0-9_-]+)\]\s*(?:#.*)?$/);
    if (header) {
      section = header[1];
      continue;
    }
    if (section !== "bar") continue;
    const equals = line.indexOf("=");
    if (equals < 0) continue;
    if (line.slice(0, equals).trim() !== "background-alpha") continue;
    const value = Number(line.slice(equals + 1).replace(/#.*$/, "").trim().replace(/^["']|["']$/g, ""));
    if (Number.isFinite(value)) return Math.min(1, Math.max(0, value));
  }
  return null;
}

export function extractPaletteLines(source: string) {
  return source.split("\n").filter((line) => /^\s*[a-z0-9_]+\s*=\s*"(light|dark|#[0-9a-fA-F]{3,8})"\s*$/.test(line)).join("\n") + "\n";
}

export function setJSONString(key: string, value: string, text: string) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`("${escaped}"\\s*:\\s*")[^"]*(")`);
  if (pattern.test(text)) return text.replace(pattern, (_, before, after) => before + value + after);

  const brace = text.indexOf("{");
  if (brace < 0) return `{\n  "${key}": "${value}"\n}\n`;
  const head = text.slice(0, brace + 1);
  const rest = text.slice(brace + 1);
  if (rest.trim().startsWith("}")) return `${head}\n  "${key}": "${value}"\n` + rest.replace(/^\s+/, "");
  const second = rest.split("\n")[1];
  const indent = second === undefined ? "  " : second.match(/^[ \t]*/)![0];
  return `${head}\n${indent}"${key}": "${value}",` + rest;
}

export function prettyJSON(value: unknown, indent = ""): string {
  const inner = indent + "  ";
  if (Array.isArray(value)) {
    return `[\n${value.map((each) => inner + prettyJSON(each, inner)).join(",\n")}\n${indent}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    const object = value as Record<string, unknown>;
    return `{\n${keys.map((key) => `${inner}${JSON.stringify(key)} : ${prettyJSON(object[key], inner)}`).join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

export function fnv1a(bytes: Uint8Array): number {
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return hash;
}
