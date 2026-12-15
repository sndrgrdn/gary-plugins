import { Effect, host } from "gary:effect";

export default {
  render() {
    return <text action="open" fontSize={13} width={28} align="center" tooltip="Menu  ⌥⇧Space">{"\u{F1677}"}</text>;
  },

  onAction() {
    return host.toggle().pipe(Effect.catchTag("HostError", (error) => host.log(`toggle failed: ${error.message}`)));
  },
} satisfies Gary.BarWidget;
