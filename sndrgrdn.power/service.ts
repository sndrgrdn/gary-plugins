import { Effect, Stream, host, topic } from "gary:effect";
import { hasBattery, type PresentBattery } from "./battery";

const lowBatteryThreshold = 10;

function isLowBattery(battery: Gary.Battery): battery is PresentBattery {
  return (
    hasBattery(battery) &&
    battery.source === "battery" &&
    !battery.charging &&
    battery.percent <= lowBatteryThreshold
  );
}

const check = Effect.fn("Power.check")(
  function* (battery: Gary.Battery) {
    const warned = (yield* host.storage.get("warnedLowBattery")) === true;
    if (isLowBattery(battery)) {
      if (!warned) {
        yield* host.notify.post({
          title: "Time to recharge!",
          body: `Battery is down to ${battery.percent}%`,
          sound: true,
        });
        yield* host.storage.set("warnedLowBattery", true);
      }
      return;
    }
    if (warned) {
      yield* host.storage.set("warnedLowBattery", false);
    }
  },
  Effect.catchTag("HostError", (error) => host.log(error.message).pipe(Effect.ignore)),
);

export default {
  effect: topic("battery").pipe(Stream.runForEach(check)),
} satisfies Gary.Service;
