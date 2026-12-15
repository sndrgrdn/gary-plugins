import { Data, Duration, Effect, Option, Schedule, Schema, Stream, fetch, host, settings, topic } from "gary:effect";
import type { Topic } from "./topic";

const fallbackGlyph = "\u{E33D}";
const defaultLocation = { latitude: 53.2, longitude: 5.8, place: "Leeuwarden" };
const refreshInterval = Duration.minutes(15);
const unlockDelay = Duration.seconds(10);
const retrySchedule = Schedule.exponential("10 seconds").pipe(Schedule.jittered, Schedule.upTo({ times: 5 }));

const weatherCodes: readonly {
  readonly codes: readonly number[];
  readonly condition: string;
  readonly day: string;
  readonly night: string;
}[] = [
  { codes: [0], condition: "Clear", day: "\u{E30D}", night: "\u{E32B}" },
  { codes: [1, 2], condition: "Partly cloudy", day: "\u{E302}", night: "\u{E32E}" },
  { codes: [3], condition: "Overcast", day: fallbackGlyph, night: fallbackGlyph },
  { codes: [45, 48], condition: "Fog", day: "\u{E313}", night: "\u{E346}" },
  { codes: [51, 53, 55, 61, 63, 65, 80, 81, 82], condition: "Rain", day: "\u{E318}", night: "\u{E318}" },
  { codes: [56, 57, 66, 67], condition: "Sleet", day: "\u{E318}", night: "\u{E318}" },
  { codes: [71, 73, 75, 77, 85, 86], condition: "Snow", day: "\u{E31A}", night: "\u{E31A}" },
  { codes: [95, 96, 99], condition: "Thunderstorm", day: "\u{E31D}", night: "\u{E31D}" },
];

const Forecast = Schema.fromJsonString(
  Schema.Struct({
    current: Schema.Struct({
      temperature_2m: Schema.Finite,
      weather_code: Schema.Finite,
      is_day: Schema.Finite,
    }),
    hourly: Schema.Struct({
      time: Schema.Array(Schema.String),
      temperature_2m: Schema.Array(Schema.Finite),
    }),
  }),
);

const Stored = Schema.Struct({
  url: Schema.String,
  checkedAt: Schema.Finite,
  weather: Schema.Struct({
    place: Schema.String,
    temperature: Schema.Finite,
    glyph: Schema.String,
    condition: Schema.String,
    hours: Schema.mutable(Schema.Array(Schema.Struct({ hour: Schema.String, temperature: Schema.Finite }))),
  }),
});

class RequestFailed extends Data.TaggedError("RequestFailed")<{
  readonly status: number;
  readonly message: string;
}> {}

type ForecastState =
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Loaded"; readonly weather: Topic; readonly checkedAt: number };

const parseCoordinate = (value: Gary.Json | undefined, fallback: number, min: number, max: number) => {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

const hasCustomCoordinates = settings.latitude !== undefined || settings.longitude !== undefined;
const latitude = parseCoordinate(settings.latitude, defaultLocation.latitude, -90, 90);
const longitude = parseCoordinate(settings.longitude, defaultLocation.longitude, -180, 180);
const place =
  typeof settings.place === "string" && settings.place.trim() !== ""
    ? settings.place
    : hasCustomCoordinates
      ? `${latitude}, ${longitude}`
      : defaultLocation.place;
const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,is_day&hourly=temperature_2m&forecast_hours=13&timezone=auto`;

let forecastState: ForecastState = { _tag: "Empty" };

const log = (message: string) => Effect.ignore(host.log(message));

const publishWeather = (value: Topic) =>
  host.publish(value).pipe(
    Effect.tapError((error) => log(`weather publish failed: ${error.message}`)),
    Effect.ignore,
  );

const describeWeather = (code: number, isDay: boolean) => {
  const match = weatherCodes.find((entry) => entry.codes.includes(code));
  return {
    condition: match?.condition ?? "Unknown",
    glyph: match ? (isDay ? match.day : match.night) : fallbackGlyph,
  };
};

const toTopic = ({ current, hourly }: typeof Forecast.Type): Topic => {
  const { condition, glyph } = describeWeather(current.weather_code, current.is_day !== 0);
  const hourCount = Math.min(hourly.time.length, hourly.temperature_2m.length);
  return {
    place,
    temperature: Math.round(current.temperature_2m),
    glyph,
    condition,
    hours: Array.from({ length: hourCount }, (_, index) => ({
      hour: hourly.time[index].slice(11, 13),
      temperature: hourly.temperature_2m[index],
    })),
  };
};

const request = Effect.fn("Weather.request")(function* () {
  const response = yield* fetch(url);
  if (response.status !== 200) {
    return yield* new RequestFailed({ status: response.status, message: `status ${response.status}: ${response.text.trim()}` });
  }
  return yield* Schema.decodeUnknownEffect(Forecast)(response.text);
});

const restore = Effect.gen(function* () {
  const raw = yield* host.storage.get("weather").pipe(
    Effect.tapError((error) => log(`weather storage read failed: ${error.message}`)),
    Effect.option,
  );
  if (Option.isNone(raw)) return;
  const stored = Schema.decodeUnknownOption(Stored)(raw.value);
  if (Option.isNone(stored) || stored.value.url !== url) return;
  forecastState = { _tag: "Loaded", weather: stored.value.weather, checkedAt: stored.value.checkedAt };
  yield* publishWeather(stored.value.weather);
});

const refresh = Effect.gen(function* () {
  const forecast = yield* request().pipe(
    Effect.tapError((error) => log(`weather request failed: ${error.message}`)),
    Effect.retry({
      schedule: retrySchedule,
      while: (error) =>
        error._tag === "HostError" ||
        (error._tag === "RequestFailed" && (error.status === 429 || error.status >= 500)),
    }),
    Effect.option,
  );
  if (Option.isNone(forecast)) return;
  const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
  const next = toTopic(forecast.value);
  forecastState = { _tag: "Loaded", weather: next, checkedAt: now };
  yield* publishWeather(next);
  yield* host.storage.set("weather", { url, checkedAt: now, weather: next }).pipe(
    Effect.tapError((error) => log(`weather storage write failed: ${error.message}`)),
    Effect.ignore,
  );
});

const poll = (afterUnlock: boolean) =>
  Effect.gen(function* () {
    if (afterUnlock) {
      yield* Effect.sleep(unlockDelay);
    } else if (forecastState._tag === "Loaded") {
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const remaining = forecastState.checkedAt + Duration.toMillis(refreshInterval) - now;
      if (remaining > 0) yield* Effect.sleep(remaining);
    }
    yield* Effect.repeat(refresh, Schedule.spaced(refreshInterval));
  });

export default {
  effect: Effect.gen(function* () {
    yield* restore;
    yield* topic("session").pipe(
      Stream.map((session) => session.locked),
      Stream.changes,
      Stream.zipWithIndex,
      Stream.switchMap(([locked, index]) => (locked ? Stream.empty : Stream.fromEffect(poll(index > 0)))),
      Stream.runDrain,
    );
  }),

  render() {
    const current = forecastState._tag === "Loaded" ? forecastState.weather : null;
    return (
      <row gap={4} action="forecast">
        <text key="glyph" fontSize={13} width={20} align="center" color="foreground">{current?.glyph ?? fallbackGlyph}</text>
        <text key="temperature" minWidth={36} color={current ? "foreground" : "dim"}>{current ? `${current.temperature}°C` : "--°C"}</text>
      </row>
    );
  },

  onAction() {
    return host.toggle().pipe(Effect.catchTag("HostError", (error) => log(`weather toggle failed: ${error.message}`)));
  },
} satisfies Gary.BarWidget;
