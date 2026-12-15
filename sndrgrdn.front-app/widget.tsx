function parseIcons(tsv: string): (app: string) => string {
  const exact = new Map<string, string>();
  const prefixes: [prefix: string, glyph: string][] = [];
  let fallback = "";

  for (const line of tsv.split("\n")) {
    const [glyph, app] = line.split("\t");
    if (!glyph) continue;
    if (!app) fallback = glyph;
    else if (app.endsWith("*")) prefixes.push([app.slice(0, -1), glyph]);
    else if (!exact.has(app)) exact.set(app, glyph);
  }

  return (app) => exact.get(app) ?? prefixes.find(([prefix]) => app.startsWith(prefix))?.[1] ?? fallback;
}

const iconFor = parseIcons(host.readFile("app_icons.tsv"));

export default {
  render(state) {
    const app = state["sndrgrdn.wm"]?.app ?? state["sndrgrdn.dinky"]?.app;
    if (!app) return null;
    return (
      <row gap={4} padding={[0, 0, 0, state.theme.spacing.item]} opacity={0.85}>
        <text key="icon" font="app-icon" color="foreground" width={20} align="center">{iconFor(app)}</text>
        <text key="name" color="foreground">{app}</text>
      </row>
    );
  },
} satisfies Gary.BarWidget;
