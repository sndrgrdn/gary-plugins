export type ControlledDisplay = Gary.BrightnessDisplay & { brightness: number };

const singleDisplayGlyph = "\u{F0379}";
const multiDisplayGlyph = "\u{F037A}";
const minBrightness = 0.01;
const maxBrightness = 1;

export function displayGlyph(brightness: Gary.Brightness | undefined): string {
  return (brightness?.displays.length ?? 0) > 1 ? multiDisplayGlyph : singleDisplayGlyph;
}

export function controlledDisplays(brightness: Gary.Brightness | undefined): ControlledDisplay[] {
  return (brightness?.displays ?? []).filter((display): display is ControlledDisplay => display.brightness !== null);
}

export function clampBrightness(value: number): number {
  return Math.min(maxBrightness, Math.max(minBrightness, value));
}
