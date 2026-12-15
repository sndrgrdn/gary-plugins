export type PresentBattery = Gary.Battery & {
  readonly present: true;
  readonly percent: number;
};

export type BatteryMode = "draining" | "charging" | "full" | "holding";

const drainingGlyphs = [
  "\u{F007A}",
  "\u{F007B}",
  "\u{F007C}",
  "\u{F007D}",
  "\u{F007E}",
  "\u{F007F}",
  "\u{F0080}",
  "\u{F0081}",
  "\u{F0082}",
  "\u{F0079}",
] as const;

const chargingGlyphs = [
  "\u{F089C}",
  "\u{F0086}",
  "\u{F0087}",
  "\u{F0088}",
  "\u{F089D}",
  "\u{F0089}",
  "\u{F089E}",
  "\u{F008A}",
  "\u{F008B}",
  "\u{F0085}",
] as const;

export function hasBattery(battery: Gary.Battery | undefined): battery is PresentBattery {
  return battery?.present === true && battery.percent !== null;
}

export function batteryMode(battery: PresentBattery): BatteryMode {
  if (battery.source === "battery") return "draining";
  if (battery.charging) return "charging";
  return battery.percent >= 99 ? "full" : "holding";
}

export function batteryGlyph(battery: PresentBattery): string {
  const index = Math.max(0, Math.min(9, Math.floor(battery.percent / 10)));
  const mode = batteryMode(battery);
  if (mode === "charging") return chargingGlyphs[index];
  if (mode === "full") return chargingGlyphs[9];
  return drainingGlyphs[index];
}
