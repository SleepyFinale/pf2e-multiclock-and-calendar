# Changelog

## 1.0.1

- Removed the clock chip from actor sheet headers. It took up a lot of space and hid the sheet's name on narrow sheets.
- Removed the coloured clock dots from the Actors sidebar. Scenes still show them.

## 1.0.0

First release:

- Multiple independent clocks, each with its own custom calendar. Presets: Golarion AR/IC, Starfinder AG, Gregorian and Thirteen Moons. A quick builder generates simple calendars.
- Clocks can be assigned to actors, party members, scenes, tokens and combats. A scene can force its clock onto the tokens placed on it.
- PF2e effect durations tick on their actor's own clock. Moving an actor to another clock keeps the remaining durations.
- Clock window: per-clock controls, jumps to dawn/noon/dusk/midnight, a Set Date dialog and a compact mode.
- Years can count up or down as time passes (for example 502 BC → 501 BC), with an optional second era label after year 1.
- Calendar view with events and chat reminders.
- Clock Manager, calendar editor and Assignments window.
- Optional per-clock features: scene darkness sync, chat announcements and real-time mode.
- Chat timestamps, `/clock` commands, the `@MultiClock` and `@MultiClockUntil` enrichers, and a macro API with hooks.
