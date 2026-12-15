import { Effect, Stream, host, settings } from "gary:effect";

const trigger = typeof settings.key === "string" ? settings.key : "alt+space";
const menu = (method: string) => host.call({ kind: "menu" }, method);
const log = (message: string) => host.log(message).pipe(Effect.ignore);
const openFromHotkey = () =>
  menu("open").pipe(
    Effect.catchTag("HostError", (error) => log(`opening the launcher with ${trigger} failed: ${error.message}`)),
  );

export default {
  effect: host.hotkeys([trigger]).pipe(
    Stream.runForEach(openFromHotkey),
    Effect.catchTag("HostError", (error) => log(`registering ${trigger} failed: ${error.message}`)),
  ),
  methods: {
    open: () => menu("open"),
    state: () => menu("state"),
  },
} satisfies Gary.Service;
