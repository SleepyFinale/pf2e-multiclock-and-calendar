# Architecture & internal contracts

Target: **Foundry VTT V14 (14.371)**, **PF2e 8.7.x** (also SF2e). ES modules, no build step, no dependencies.
UI is **ApplicationV2 + HandlebarsApplicationMixin** only (`foundry.applications.api.*`). Hook callbacks for AppV2 receive
`HTMLElement`; AppV1 render hooks (PF2e actor sheets are still AppV1) receive jQuery → normalize with `html[0] ?? html`.
Never use deprecated globals (`renderTemplate`, `loadTemplates`, `mergeObject`, …): use `foundry.applications.handlebars.*`, `foundry.utils.*`.

Module id: `pf2e-multiclock-and-calendar` (`MODULE_ID` in `scripts/constants.mjs`). i18n prefix `MULTICLOCK`.

## Layout

```text
scripts/
  main.mjs                    entry: init → creates api, registers settings/apps/integrations; ready → store.initialize(), effects, first-run seed
  constants.mjs               MODULE_ID, SETTINGS, FLAGS, HOOKS, QUERY, TIME_OF_DAY
  api.mjs                     createApi() → public API object (also globalThis.MultiClock)
  settings.mjs                user-facing settings
  helpers/handlebars.mjs      mcPad, mcPlusOne, mcRange, mcEq, mcColor
  calendar/engine.mjs         CalendarEngine (pure), normalizeCalendar, MOON_PHASES
  calendar/presets.mjs        PRESETS, getPreset(id) → {calendar, defaultDate}, buildUniformCalendar({...})
  data/clock-data.mjs         sanitizeClock, sanitizeEvent, randomId, CLOCK_COLORS
  data/store.mjs              ClockStore (settings storage, time read/write, GM queue, player queries, change hooks)
  data/resolver.mjs           ClockResolver (which clock a doc uses, visibility)
  integrations/effects.mjs    per-clock PF2e/AE durations, rebaseActorEffects(actor, fromId, toId, api), refreshClockActors
  integrations/combat.mjs     combat rounds advance the combat's clock instead of core time
  integrations/pf2e.mjs       PF2e World Clock takeover + first clock seeding
  integrations/assignment.mjs actor/scene assignment, token forcing, sheet/directory/scene-config UI hooks
  apps/*.mjs                  ApplicationV2 windows
  features/*.mjs              darkness, announcements, events, enrichers, chat stamps, real-time
templates/<area>/*.hbs
styles/<area>.css             (all listed in module.json)
lang/en.json                  (built by merging lang/parts/*.json — see tools/merge-lang.py)
```

## Data

`ClockData` (see `data/clock-data.mjs` for the authoritative doc comment):
`{ id, name, color, icon, sort, calendar, time, linked, offset, hidden, playersCanAdvance: "default"|"enabled"|"disabled",
   announce: "none"|"gm"|"all", announceThreshold, darknessSync, realtime: {enabled, rate, pauseInCombat}, events: ClockEvent[], description }`

`ClockEvent`: `{ id, title, description, year, month (0-based), day (1-based), hour|null, minute, repeat: "none"|"yearly"|"monthly"|"weekly"|"daily", visibility: "gm"|"players", announce, color }`

Calendar definition (see `normalizeCalendar` in `calendar/engine.mjs`):

```text
{ name,
  time: { hoursPerDay, minutesPerHour, secondsPerMinute, secondsPerRound },
  weekdays: [{ name, abbreviation, isRestDay }],
  months:   [{ name, abbreviation, days, leapDays|null, intercalary }],
  leapYear: { enabled, interval, start, skipInterval, unskipInterval },   // Gregorian = 4 / 0 / 100 / 400
  years:    { yearZero, era, eraBefore },     // time 0 = first instant of displayed year `yearZero`
  weeks:    { firstWeekday, mode: "continuous"|"month"|"year" },
  seasons:  [{ name, month (0-based), day (1-based), icon }],
  daylight: { dawn|null, dusk|null (hours; null = auto 1/4 and 3/4 of the day), variation (0–0.9 seasonal swing), peakMonth, peakDay, twilight|null (hours) },
  moons:    [{ name, cycle (days), offset (days), color }],
  format:   { date, intercalaryDate, short }   // tokens: {weekday} {weekdayShort} {day} {dayPad} {dayOrdinal} {month} {monthShort} {monthNumber} {monthPad} {year} {era} {season} {hour} {minute} {second} {ampm}
}
```

`normalizeCalendar` accepts arrays given as objects keyed "0","1",… (what `foundry.utils.expandObject(formData.object)` produces), so form handlers can pass expanded form data straight in.

Flags (`flags["pf2e-multiclock-and-calendar"]`):

- Actor / Scene: `clockId` (string; absent/"" = default)
- Scene: `enforce` "default"|"enabled"|"disabled", `darknessSync` "default"|"enabled"|"disabled"
- ChatMessage: `stamp` `{clockId, time}`

## Engine (`CalendarEngine`)

`timeToComponents(t)` → `{ time, year, yearIndex, leap, month, dayOfMonth, day, dayOfYear, weekday (-1 on intercalary), intercalary, hour, minute, second, secondsOfDay, totalDays, season }`
`componentsToTime({year, month, day, hour, minute, second})`, `add(t, {years, months, weeks, days, hours, minutes, seconds, rounds})`,
`daysInMonth(year, month)`, `daysInYear(year)`, `isLeapYear(year)`, `daylight(comps|t)` → `{midnight, dawn, noon, dusk, twilight}` (seconds of day),
`diffToTimeOfDay(t, "dawn"|"noon"|"dusk"|"midnight", "advance"|"retract")`, `darknessAt(t)` (0–1), `periodOfDay(t)` → "night"|"dawn"|"morning"|"noon"|"afternoon"|"dusk",
`moonPhases(t)` → `[{name, color, fraction, index, key, icon, label}]`, `season(comps|t)`, `formatDate(t)`, `formatShortDate(t)`, `formatTime(t, {convention, seconds})`,
`yearOfIndex(i)`, `indexOfYear(year)`, `shiftYear(year, count)` (the year `count` years later in time), `yearStep` (+1, or −1 when `years.direction` is "down"),
`formatDuration(seconds)`, `monthGrid(year, month)` → `{year, month, name, intercalary, leading, days: [{day, time, weekday, isRestDay, moons}], weekdays}`.
Every `year` in components, inputs, events and leap rules is the **displayed** year. Only `yearIndex` is guaranteed to grow with time: never use `year + 1` for "next year", use `shiftYear`.
Properties: `config` (normalized calendar), `secondsPerMinute/Hour/Day/Week/Round`, `hoursPerDay`, `daysPerWeek`, `errors`, `warnings`.

## Store (`api.store`)

Read: `clocks` (sorted array), `get(id)`, `has(id)`, `defaultId`, `defaultClock`, `linkedClock`, `engine(id)`, `getTime(id)`, `getComponents(id)`,
`snapshot(id, {convention})` → `{ id, name, color, icon, linked, hidden, isDefault, time, components, date, shortDate, clock, clockShort, period, isDaytime, darkness, season, moons, daylight, monthName, weekdayName, secondsPerRound }`,
`canAdvance(id, user)`.
Write (GM; players are routed to the GM for `advance`/`setTime`/`toTimeOfDay` if permitted):
`create(data, {preset, date})`, `update(id, changes)`, `setCalendar(id, calendar, {keepDate})`, `delete(id)`, `duplicate(id)`, `setDefault(id)`,
`reorder(ids)`, `setLinked(id, bool)`, `advance(id, secondsOr{units}, options)`, `setTime(id, secondsOr{components}, options)`, `toTimeOfDay(id, anchor, mode, options)`.
All writes return promises; the UI updates via hooks, never by optimistic local changes.
A GM who is not the active GM forwards writes to the active GM through the same query (verified GM sender, whitelisted actions), so all writes are serialized in one queue.
`api.setCalendar`, `api.deleteClock` and `api.setDefaultClock` re-base affected actors' effects *before* calling the store; `api.resetEffectsToWorldTime()` undoes clock stamping before uninstalling.

## Hooks (all clients)

- `pf2e-multiclock-and-calendar.timeChanged` `(clockId, newTime, delta, options)` — options `{reason?, userId?, combatId?}` only on the writing client; `{reason:"worldTime"}` when core time moved the linked clock. Always `source: "setting"|"worldTime"` (what moved it). `reason:"calendar"` means the calendar was redefined (date kept, no time passed): announcements and event reminders ignore it.
- `pf2e-multiclock-and-calendar.dayChanged` `(clockId, newComponents, oldComponents)`
- `pf2e-multiclock-and-calendar.clocksChanged` `(clocksById)` — any definition change (also fires on time changes of unlinked clocks)
- `pf2e-multiclock-and-calendar.assignmentChanged` `(document, newClockId, oldClockId)` — GM client
- `pf2e-multiclock-and-calendar.ready` `(api)`

GM-only side effects (darkness, chat, reminders, realtime ticks) must check `game.user.isActiveGM`.

## Resolver (`api.resolver`)

`forScene(scene)`, `explicitSceneClock(scene)`, `sceneEnforces(scene)`, `forActor(actor)`, `explicitActorClock(actor)`, `forToken(tokenDoc)`, `forItem`, `forActiveEffect`, `forCombat`, `forChatMessage`, `forDocument(any)`, `visibleClockIds(user)`, `primaryClockId(user)`.

## App registration contract

Every app module exports `registerX(api)` that fills `api.apps`:

| file | export | api.apps entries |
| --- | --- | --- |
| apps/clock-hud.mjs | `registerHud(api)`, `ClockHud` | `openHud()`, `toggleHud()`, `renderHud()` (+ scene control tool, auto-open) |
| apps/set-date.mjs | `registerSetDate(api)`, `SetDateDialog` | `openSetDate(clockId)` |
| apps/calendar-view.mjs | `registerCalendarView(api)`, `CalendarView` | `openCalendar(clockId)` |
| apps/clock-manager.mjs | `registerManager(api)`, `ClockManager` (no-arg constructor; used as settings menu) | `openManager()` |
| apps/calendar-editor.mjs | `registerEditor(api)`, `CalendarEditor` | `openEditor(clockId)` |
| apps/assign-dialog.mjs | `registerAssignDialog(api)`, `AssignClockDialog` | `openAssign(document)` |
| apps/assignments.mjs | `registerAssignments(api)`, `AssignmentsApp` | `openAssignments()` |

Integrations/features export `installX(api)` and are called during `init` (use `Hooks.once("ready")` inside when needed).

## Time-isolation design (why the parties don't affect each other)

- Every clock has its own time. Exactly one clock may be *linked* to core world time (`clockTime = worldTime + offset`); the first clock is seeded linked from the PF2e World Clock so existing effects and modules keep working.
- PF2e effect durations: getters `remainingDuration` / `remainingStageDuration` (and core AE duration methods) run with `game.time.worldTime` shadowed to the owning actor's clock time. New effects are stamped in clock time (`preCreateItem`/`preCreateActiveEffect`). Moving an actor between clocks re-bases effect start times (`rebaseActorEffects`) so remaining durations are preserved.
- Changing a clock re-prepares only the actors on it and runs PF2e's expiry (`refreshClockActors`).
- Combat round/turn changes zero the core `worldTime.delta` and advance the combat's clock instead (unless it is the linked clock).
- Darkness of each scene follows the scene's clock; the PF2e world clock's own darkness sync is suppressed when "take over" is on.
