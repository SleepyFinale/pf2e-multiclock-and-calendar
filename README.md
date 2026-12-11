# PF2e Multi-Clock & Calendars

A Foundry VTT module for running **several independent clocks and calendars at once**, for example two parties living in different eras of the same world.

- Each clock has its own calendar and its own current time.
- You assign character sheets, NPC sheets, tokens, scenes and combats to a clock.
- Advancing one clock never moves another. That includes PF2e effect durations: a 1-hour spell on Party A doesn't tick while you play Party B.

Built for **Foundry VTT V14** and **Pathfinder 2e (Remaster) 8.x**. Starfinder 2e should also work. There are no dependencies.

---

## Features

### Clocks and calendars

- **Any number of clocks**, one of which is the default.
- **Fully custom calendars:**
  - Hours per day, minutes per hour and seconds per minute.
  - Weekday names, plus rest days.
  - Months with their own lengths and leap-year lengths.
  - Intercalary days, i.e. festival days that sit outside the week.
  - Leap-year rules, up to the full Gregorian 4/100/400 rule.
  - Year numbering and era labels, such as "AR", or "BCE" for years before 1.
  - Years that count **up** or **down** as time passes. With "down", a party in 502 BC moves to 501 BC, then 500 BC. Set it on the Years tab of the editor, or tick "Years count down" when you create a clock. Past year 1, an optional second era label counts up again, for example "BC" then "AD". Switching an existing clock keeps its current date, and moves its events so they stay the same number of years in the past or future.
  - Seasons and moons with phases.
  - Date format patterns.
- **Quick builder.** Type in "N days per week × W weeks per month × M months per year" and the months and weekdays are generated for you.
- **Presets:**
  - Absalom Reckoning (Golarion).
  - Imperial Calendar.
  - After the Gap (Starfinder).
  - Gregorian.
  - "Thirteen Moons", an example calendar with an intercalary Year Day.
  - The Golarion presets match the PF2e system clock day for day, including weekdays and leap years.
- **Times of day are generated automatically** for every calendar:
  - Midnight, dawn, noon and dusk are worked out from the day length.
  - You can optionally make days longer in summer and shorter in winter.
  - Dawn and dusk can be overridden by hand.

### Controlling time

- **Clock window.** It shows one card per clock with:
  - The date, time, time-of-day icon, season and moon phase.
  - +/− buttons for 1 round, 1 minute, 10 minutes, 1 hour, 1 day and 1 week. Hold **Ctrl** or right-click to go backwards, as with the PF2e World Clock.
  - Buttons to jump to the next (or, with Ctrl, the previous) **dawn, noon, dusk or midnight**.
  - A custom amount in rounds, minutes, hours, days, weeks, months or years.
  - A **Set date** dialog.
- **Opening it.** Use the clock button in the Token controls or **Alt+K**. You can also have it open on load.
- **Calendar view.** It shows a month grid per clock with moon phases and rest days.
  - You can add **events and notes**: one-off, daily, weekly, monthly or yearly.
  - Each event is either GM-only or visible to players.
  - When a clock passes an event, a reminder is posted in chat.
- **Real-time mode** (optional, per clock). The clock runs at a chosen speed and pauses while the game is paused and, optionally, during combat.
- **Chat announcements** (optional, per clock). For example: "Party B: 8 hours pass — dawn breaks".

### Assigning things to clocks

- **Actors.** Assign a clock with the 🕑 **Clock** button in the sheet header, the right-click menu in the Actors sidebar, or the **Assignments** window, which can assign many actors at once.
  - If you assign a clock to a PF2e **Party** actor, you can assign all its members at the same time.
- **Scenes.** Pick a clock in Scene Configuration → Basics. There you also choose whether the scene **forces its tokens' actors onto its clock**, and whether it **syncs darkness** with that clock's time of day.
- **Tokens.** Placing a token on a scene that forces its clock moves the actor onto that clock automatically, and you're notified when this happens.
- **Combat** uses the clock of its scene. Each round advances that clock by its round length; Foundry's world time isn't touched.
- **What everything else uses** (anything without its own assignment):
  - Unassigned actors and scenes use the **default clock**.
  - Unlinked NPC tokens use their scene's clock.
- **Seeing who is on which clock.** GMs can use the **Clock** button in a sheet's header, or open the **Assignments** window for everyone at once. Scenes on a non-default clock show a small coloured dot in the Scenes sidebar.

### PF2e integration

- **Effect durations tick on the actor's own clock.** This covers PF2e effects, conditions with durations and afflictions, and also core Active Effects. Moving an actor to another clock keeps the remaining durations, and expired effects are removed the way PF2e normally removes them.
- **The first clock is created from your PF2e World Clock.** It gets the same date and theme, and it is *linked* to Foundry's world time so existing effects and other modules keep working. After that, the module **replaces the PF2e World Clock** (you can turn this off): the system's clock button is hidden and its darkness sync is turned off.

### Extras

- **Chat timestamps.** Each chat message shows the in-world date and time of the speaker's clock.
- **Chat commands:**

  | Command | What it does |
  | --- | --- |
  | `/clock` or `/time` | Lists your clocks. |
  | `/clock advance 8h Party B` | Advances a clock. Units: `r m h d w mo y`; a negative amount rewinds. |
  | `/clock dawn` (also `noon`, `dusk`, `midnight`) | Jumps to that time of day. Add a clock name to target a clock; otherwise the scene's clock is used. |
  | `/clock set 4725-3-12 09:30 Party A` | Sets the date. The month is 1-based. |
  | `/clock help` | Shows help. |

- **Journal enrichers:**
  - `@MultiClock[Party B]{datetime}` shows a live date. Other formats: `date`, `time`, `short`, `season`, `moon`, `weekday`, `period`, or a custom pattern such as `{weekday}, {day} {month}`.
  - `@MultiClockUntil[Party A|4725-6-1]` shows a countdown, such as "in 12 days".
- **Players** see only the clocks of their own characters and of the scene they are viewing, unless you change this in the settings. Clocks can be hidden from players. You can let players advance time; their requests are carried out by the GM's client.
- **Import and export** individual clocks as JSON.
- **Macro API** (see below).

---

## Installation

In Foundry, go to **Add-on Modules → Install Module** and paste this manifest URL:

```text
https://github.com/SleepyFinale/pf2e-multiclock-and-calendar/releases/latest/download/module.json
```

To install by hand instead, copy this folder to `Data/modules/pf2e-multiclock-and-calendar`. Make sure `lang/en.json` exists; if it doesn't, run `python tools/merge-lang.py` to build it.

---

## Quick start: two parties in two eras

1. **Enable the module and reload as GM.** A clock named after your PF2e date theme (e.g. *Absalom Reckoning*) is created at the World Clock's current date. This is **Party A's clock**, and it is linked to world time.
2. **Create Party B's clock.** Open the clock window (Alt+K), click the gear (Clock Manager), then **New clock**.
   - Pick a preset, or use the quick builder for a different calendar system (say 20-hour days, 6-day weeks and 10 months).
   - Choose the starting date.
3. **Fine-tune the calendar.** Click **Edit** on the clock to name months and weekdays, set leap years, seasons, moons, the date format and daylight.
4. **Assign actors.** Open **Assignments** in the Clock Manager and assign Party B's characters (or their Party actor) to Party B's clock. Leave Party A on the default clock.
5. **Assign scenes.** Give each of Party B's scenes Party B's clock in Scene Configuration → Basics. Keep "Force clock on tokens" on, so any NPC or PC token placed there runs on Party B's time.
6. **Play.** Advance each clock from its own card. Effects, darkness, combat rounds, reminders and chat timestamps all follow the right clock.

> **Tip:** "Linked to world time" matters for other modules that only know about Foundry's single world time; give the link to the party you play most. You can move the link at any time in the Clock Manager without changing any clock's date.

---

## Settings

| Setting | Default | |
| --- | --- | --- |
| Clocks & Calendars | — | Opens the Clock Manager. |
| Players can view clocks | on | Players get the clock button and window. |
| Players see all clocks | off | Otherwise players see only the clocks of their characters and of the current scene. |
| Players can change time | off | The default for clocks set to "default"; each clock can override it. |
| Replace the PF2e World Clock | on | Hides the system clock button and stops its darkness sync. |
| Sync scene darkness by default | off | Applies to scenes whose darkness option is "Default", for clocks with darkness sync enabled. |
| Scenes force their clock on tokens by default | on | |
| Stamp chat messages with in-world dates | on | |
| Real-time tick (seconds) | 10 | How often clocks running in real time are saved. |
| Time format | 24-hour | Client setting. |
| Open clock HUD on load | on | Client setting. |
| Compact clock HUD | off | Client setting. |

---

## Macro API

```js
const mc = game.modules.get("pf2e-multiclock-and-calendar").api;   // also globalThis.MultiClock

const id = mc.clockIdFor(canvas.scene);          // works with Scene, Actor, Token, Item, Combat, ChatMessage
mc.snapshot(id).date;                            // "Oathday, 12th of Gozran, 4725 AR"
await mc.advance(id, { hours: 8 });              // units: years, months, weeks, days, hours, minutes, seconds, rounds
await mc.advance(id, -600);                      // or plain seconds; negative rewinds
await mc.toTimeOfDay(id, "dawn");                // "dawn" | "noon" | "dusk" | "midnight", optional "retract"
await mc.setTime(id, { year: 4725, month: 3, day: 12, hour: 9 });  // month is 0-based here
await mc.assign(game.actors.getName("Valeros"), id);               // null = default clock
await mc.assign(canvas.scene, id, { enforce: "enabled", darknessSync: "enabled" });

mc.clocks;                                        // all clock definitions
await mc.createClock({ name: "Party B" }, { preset: "gregorian", date: { year: 1492, month: 5, day: 1 } });
await mc.addEvent(id, { title: "Festival", year: 4725, month: 5, day: 1, repeat: "yearly", visibility: "players" });

mc.apps.openHud(); mc.apps.openManager(); mc.apps.openCalendar(id); mc.apps.openEditor(id);

await mc.resetEffectsToWorldTime();              // GM: run before disabling the module (see Limitations)
```

**Hooks** (they fire on every client):

| Hook | Arguments |
| --- | --- |
| `pf2e-multiclock-and-calendar.timeChanged` | `(clockId, time, delta, options)` |
| `pf2e-multiclock-and-calendar.dayChanged` | `(clockId, newComponents, oldComponents)` |
| `pf2e-multiclock-and-calendar.clocksChanged` | `(clocksById)` |
| `pf2e-multiclock-and-calendar.assignmentChanged` | `(document, newClockId, oldClockId)` |
| `pf2e-multiclock-and-calendar.ready` | `(api)` |

---

## How time isolation works

Foundry and PF2e have a single global world time. This module works around that as follows:

- **Clock time.** Each clock keeps its own time. At most one clock is *linked* to Foundry's world time (its time = world time + an offset), so modules that only read world time stay correct for that clock.
- **Effect durations.** PF2e computes remaining duration as `start + duration − world time`. While an effect's duration is being calculated, the module makes world time read as **the owning actor's clock time**. New effects are stamped in clock time.
- **Changing an actor's clock.** The module shifts the start times of that actor's effects, so their remaining durations stay the same.
- **Advancing a clock.** Only the actors on that clock are re-prepared, and PF2e's normal expiry and removal of effects runs for them.
- **Combat.** Round changes on a non-linked clock's scene set Foundry's world-time advance to zero and advance that clock instead.

Architecture details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Limitations

- **A GM must be connected for time to change.** Clock data is stored in world settings, which only GMs can write. Player requests (when allowed) and changes made by assistant GMs are sent to the active GM, so several GMs never overwrite each other.
- **Disabling the module.** Effect start times are stored in each actor's clock time. Before you disable or uninstall the module, run `await MultiClock.resetEffectsToWorldTime()` as GM in a macro or the console. It moves every effect back into Foundry world time, so PF2e shows the same remaining durations without the module.
- **Redefining a calendar.** Changing a clock's calendar keeps its date and shifts the effects on its actors. It does not count as time passing, so no announcements or event reminders fire.
- **Other modules see only the linked clock.** Modules that read `game.time.worldTime` directly (weather, lighting and similar) only know about the linked clock.
- **Linked actors on several forcing scenes.** If one linked actor has tokens on two forcing scenes with different clocks, the actor follows whichever token was placed last; you get a warning when this happens.

## Development

- **Tests.** Serve the repository root with `python tools/serve.py 8765` and open `/tests/index.html` (calendar engine unit tests) and `/tests/smoke/index.html` (the whole module running against a small Foundry stub).
- **Translations.** Strings live in `lang/parts/*.json`; `python tools/merge-lang.py` builds `lang/en.json`.
- **Releases.** Bump the version in `module.json`, push, and publish a GitHub release tagged `v<version>`. The workflow builds `module.zip` and attaches it to the release along with `module.json`.

## License

MIT
