const bars = ["\u{F092F}", "\u{F091F}", "\u{F0922}", "\u{F0925}", "\u{F0928}"] as const;
const disconnected = "\u{F092E}";

export function glyph(wifi: Gary.WiFi | undefined): string {
  if (!wifi?.power || !wifi.connected) return disconnected;
  if (wifi.rssi == null) return bars[4];
  const strength = Math.min(100, Math.max(0, 2 * (wifi.rssi + 100)));
  return bars[Math.max(0, Math.min(4, Math.ceil(strength / 20) - 1))];
}
