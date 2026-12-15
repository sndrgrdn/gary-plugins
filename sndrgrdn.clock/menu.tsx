import { Effect, Option, Schema, Stream, host, topic } from "gary:effect";

type Agenda =
  | { readonly status: "loading" }
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "ready"; readonly events: readonly Gary.CalendarEvent[] };

const weekdays = ["M", "T", "W", "T", "F", "S", "S"];
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const cell = 28;
const cellGap = 4;
const width = 7 * cell + 6 * cellGap;

const CalendarEvent = Schema.Struct({
  id: Schema.String,
  calendar: Schema.String,
  title: Schema.String,
  start: Schema.Finite,
  end: Schema.Finite,
  allDay: Schema.Boolean,
  location: Schema.NullOr(Schema.String),
  color: Schema.String,
});

const Today = Schema.Struct({
  day: Schema.Finite,
  events: Schema.Array(CalendarEvent),
});

let offset = 0;
let travel = 0;
let agenda: Agenda = { status: "loading" };

function startOfDay(epoch: number) {
  const now = new Date(epoch);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

const loadCachedToday = Effect.fn("Clock.loadCachedToday")(
  function* () {
    const stored = yield* host.storage.get("today");
    const parsed = Schema.decodeUnknownOption(Today)(stored);
    if (Option.isSome(parsed) && parsed.value.day === startOfDay(Date.now()).getTime()) {
      agenda = { status: "ready", events: parsed.value.events };
    }
  },
  Effect.catchTag("HostError", (error) => host.log(`failed to read cached events: ${error.message}`)),
);

const fetchToday = Effect.fn("Clock.fetchToday")(
  function* ([calendar, day]: readonly [Gary.CalendarChange, Date]) {
    if (!calendar.available) {
      agenda = { status: "unavailable", reason: calendar.reason ?? "Calendar is unavailable" };
      return;
    }
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    const events = yield* host.calendar.events(day.getTime(), end.getTime());
    agenda = { status: "ready", events };
    yield* host.storage
      .set("today", { day: day.getTime(), events: [...events] })
      .pipe(Effect.catchTag("HostError", (error) => host.log(`failed to cache events: ${error.message}`)));
  },
  Effect.catchTag("HostError", (error) =>
    Effect.sync(() => {
      agenda = { status: "unavailable", reason: error.message };
    }),
  ),
);

const syncToday = Effect.gen(function* () {
  yield* loadCachedToday();
  yield* Stream.zipLatestAll(
    topic("calendar"),
    topic("clock").pipe(
      Stream.map((clock) => startOfDay(clock.epoch)),
      Stream.changesWith((a, b) => a.getTime() === b.getTime()),
    ),
  ).pipe(Stream.runForEach(fetchToday));
});

function formatEventTime(event: Gary.CalendarEvent) {
  return event.allDay ? "all day" : new Date(event.start).toTimeString().slice(0, 5);
}

function monthButton(action: "previous" | "next", glyph: string, radius: number): Gary.Node {
  return (
    <text
      key={action}
      font="icon"
      fontSize={21}
      style="dim"
      action={action}
      width={cell}
      height={cell}
      align="center"
      radius={radius}
      hovered={{ color: "foreground", background: "hover" }}
    >
      {glyph}
    </text>
  );
}

function dayCell(date: Date, month: number, today: Date, radius: number): Gary.Node {
  const current = date.toDateString() === today.toDateString();
  const weekend = date.getDay() === 0 || date.getDay() === 6;
  return (
    <text
      key={`${date.getMonth()}-${date.getDate()}`}
      width={cell}
      height={cell}
      align="center"
      radius={radius}
      color={date.getMonth() !== month ? "alpha(dim, 0.5)" : weekend ? "dim" : "foreground"}
      border={current ? { color: "alpha(foreground, 0.4)" } : undefined}
      font={current ? "strong" : undefined}
    >
      {date.getDate()}
    </text>
  );
}

function renderAgenda(current: Agenda): Gary.Node | null {
  switch (current.status) {
    case "loading":
      return null;
    case "unavailable":
      return <text key="reason" style="dim" height={20}>{current.reason}</text>;
    case "ready":
      if (current.events.length === 0) return <text key="none" style="dim" height={20}>No events today</text>;
      return (
        <column key="events" width={width}>
          {current.events.map((event) => (
            <row key={`${event.id}@${event.start}`} height={20}>
              <text font="mono" color="dim" width={56}>{formatEventTime(event)}</text>
              <text>{event.title}</text>
            </row>
          ))}
        </column>
      );
  }
}

export default {
  surface: { attach: true, margins: { top: 4, right: 4 }, anchors: { top: true, right: true } },

  effect: syncToday,

  render(state) {
    const today = new Date(state.clock?.epoch ?? Date.now());
    const first = new Date(today.getFullYear(), today.getMonth() + offset, 1);
    const start = 1 - ((first.getDay() + 6) % 7);
    const dates = Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), start + index));
    const { spacing, radius } = state.theme;
    return (
      <column padding={spacing.section} gap={spacing.section}>
        <row key="header" width={width} gap={cellGap}>
          <text key="month" style="title" action="today">{months[first.getMonth()]} {first.getFullYear()}</text>
          <spacer />
          {monthButton("previous", "\u{F0141}", radius.control)}
          {monthButton("next", "\u{F0142}", radius.control)}
        </row>
        <grid key="grid" columns={7} gap={cellGap} align="center">
          {weekdays.map((name, index) => <text key={`w${index}`} style="dim" width={cell} height={16} align="center">{name}</text>)}
          {dates.map((date) => dayCell(date, first.getMonth(), today, radius.control))}
        </grid>
        {renderAgenda(agenda)}
      </column>
    );
  },

  onAction(action) {
    if (action === "previous") offset -= 1;
    if (action === "next") offset += 1;
    if (action === "today") offset = 0;
  },

  onScroll(event) {
    if (event.phase === "momentum") return;
    if (event.phase === "began") travel = 0;
    travel += event.y;
    if (Math.abs(travel) < (event.precise ? 24 : 1)) return;
    offset -= Math.sign(travel);
    travel = 0;
  },
} satisfies Gary.Menu;
