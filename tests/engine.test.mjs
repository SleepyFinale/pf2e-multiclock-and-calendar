/**
 * Calendar engine unit tests. Pure ES module: run tests/index.html in any browser
 * (served over http, e.g. `python -m http.server` from the repo root) or with Node/Deno.
 */
import { CalendarEngine, normalizeCalendar, mod } from "../scripts/calendar/engine.mjs";
import { PRESETS, getPreset, buildUniformCalendar } from "../scripts/calendar/presets.mjs";
import { eventOccursOn, occurrencesBetween, nextOccurrence, eventsOnDay } from "../scripts/calendar/events.mjs";

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (err) { results.push({ name, ok: false, error: err?.message ?? String(err) }); }
}
function eq(actual, expected, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e} got ${a}`);
}
function ok(cond, msg) { if (!cond) throw new Error(msg ?? "assertion failed"); }

/** Reference Gregorian weekday via JS Date (Monday = 0) */
function jsWeekday(y, m, d) {
  const dt = new Date(Date.UTC(2000, 0, 1));
  dt.setUTCFullYear(y, m, d);
  return mod(dt.getUTCDay() - 1, 7);
}
function jsIsLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }

const greg = new CalendarEngine(getPreset("gregorian").calendar);
const ar = new CalendarEngine(getPreset("golarion-ar").calendar);
const ic = new CalendarEngine(getPreset("golarion-ic").calendar);
const ag = new CalendarEngine(getPreset("starfinder-ag").calendar);
const tidy = new CalendarEngine(getPreset("thirteen-moons").calendar);

test("all presets normalize without errors", () => {
  for (const [id, p] of Object.entries(PRESETS)) {
    const { errors } = normalizeCalendar(p);
    eq(errors, [], id);
  }
});

test("gregorian epoch is Saturday 1 Jan 2000", () => {
  const c = greg.timeToComponents(0);
  eq([c.year, c.month, c.day, c.weekday, c.hour], [2000, 0, 1, 5, 0]);
});

test("gregorian leap years match JS", () => {
  for (let y = 1500; y <= 2500; y++) eq(greg.isLeapYear(y), jsIsLeap(y), `year ${y}`);
});

test("gregorian countLeapYears matches brute force", () => {
  for (const [a, b] of [[2000, 2001], [1900, 2100], [1601, 2401], [-400, 400], [2001, 2001], [2100, 1900]]) {
    let n = 0;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    for (let y = lo; y < hi; y++) if (jsIsLeap(y)) n++;
    eq(greg.countLeapYears(a, b), a <= b ? n : -n, `[${a},${b})`);
  }
});

test("gregorian weekdays & dates match JS Date for many days", () => {
  const spd = greg.secondsPerDay;
  for (let day = -200000; day <= 200000; day += 997) {
    const t = day * spd + 3723;
    const c = greg.timeToComponents(t);
    const js = new Date(Date.UTC(2000, 0, 1) + day * 86400000);
    eq([c.year, c.month, c.day], [js.getUTCFullYear(), js.getUTCMonth(), js.getUTCDate()], `day ${day}`);
    eq(c.weekday, mod(js.getUTCDay() - 1, 7), `weekday day ${day}`);
    eq([c.hour, c.minute, c.second], [1, 2, 3]);
  }
});

test("gregorian round trip components ↔ time", () => {
  for (const [y, m, d] of [[2024, 1, 29], [1900, 1, 28], [2000, 1, 29], [1999, 11, 31], [1, 0, 1], [-50, 5, 15], [9999, 11, 31]]) {
    const t = greg.componentsToTime({ year: y, month: m, day: d, hour: 13, minute: 14, second: 15 });
    const c = greg.timeToComponents(t);
    eq([c.year, c.month, c.day, c.hour, c.minute, c.second], [y, m, d, 13, 14, 15], `${y}-${m}-${d}`);
    if (y > 0) eq(c.weekday, jsWeekday(y, m, d), `weekday ${y}-${m}-${d}`);
  }
});

test("negative time is before the epoch", () => {
  const c = greg.timeToComponents(-1);
  eq([c.year, c.month, c.day, c.hour, c.minute, c.second, c.weekday], [1999, 11, 31, 23, 59, 59, 4]);
});

test("AR 4725 matches Gregorian 2025 (PF2e world clock parity)", () => {
  const t = ar.componentsToTime({ year: 4725, month: 0, day: 1 });
  const g = greg.componentsToTime({ year: 2025, month: 0, day: 1 });
  eq(t, g);
  const c = ar.timeToComponents(t);
  eq(ar.config.weekdays[c.weekday].name, "Wealday"); // 2025-01-01 was a Wednesday
  eq(ar.formatDate(t), "Wealday, 1st of Abadius, 4725 AR");
});

test("AR/IC/AG leap years follow PF2e's Gregorian mapping", () => {
  for (let g = 1600; g <= 2400; g++) {
    eq(ar.isLeapYear(g + 2700), jsIsLeap(g), `AR ${g + 2700}`);
    eq(ic.isLeapYear(g + 5200), jsIsLeap(g), `IC ${g + 5200}`);
    eq(ag.isLeapYear(g - 1700), jsIsLeap(g), `AG ${g - 1700}`);
  }
});

test("thirteen-moons: intercalary Year Day has no weekday and doesn't shift weeks", () => {
  const yd = tidy.componentsToTime({ year: 1, month: 13, day: 1 });
  const c = tidy.timeToComponents(yd);
  eq([c.month, c.intercalary, c.weekday], [13, true, -1]);
  const next = tidy.timeToComponents(yd + tidy.secondsPerDay);
  eq([next.year, next.month, next.day, next.weekday], [2, 0, 1, 0]);
  eq(tidy.daysInYear(1), 365);
  eq(tidy.daysInYear(4), 366);
  ok(tidy.formatDate(yd).startsWith("Year Day"), tidy.formatDate(yd));
});

test("leap year intercalary 2-day Year Day", () => {
  const t = tidy.componentsToTime({ year: 4, month: 13, day: 2 });
  const c = tidy.timeToComponents(t);
  eq([c.year, c.month, c.day], [4, 13, 2]);
  const n = tidy.timeToComponents(t + tidy.secondsPerDay);
  eq([n.year, n.month, n.day], [5, 0, 1]);
});

test("custom 20-hour, 100-minute, 50-second day", () => {
  const cal = buildUniformCalendar({ hoursPerDay: 20, minutesPerHour: 100, secondsPerMinute: 50, daysPerWeek: 5, weeksPerMonth: 6, monthsPerYear: 10 });
  const e = new CalendarEngine(cal);
  eq(e.secondsPerDay, 20 * 100 * 50);
  eq(e.normalYearDays, 300);
  const t = e.componentsToTime({ year: 3, month: 4, day: 17, hour: 19, minute: 99, second: 49 });
  const c = e.timeToComponents(t);
  eq([c.year, c.month, c.day, c.hour, c.minute, c.second], [3, 4, 17, 19, 99, 49]);
  eq(c.weekday, (17 - 1) % 5); // weeks reset each month
  const d = e.daylight(c);
  eq([d.dawn, d.noon, d.dusk], [5 * 5000, 10 * 5000, 15 * 5000]);
  eq(e.formatTime(t), "19:99:49");
});

test("diffToTimeOfDay mirrors PF2e semantics", () => {
  const e = greg;
  const base = e.componentsToTime({ year: 2025, month: 0, day: 1, hour: 10 });
  eq(e.diffToTimeOfDay(base, "noon"), 2 * 3600);
  eq(e.diffToTimeOfDay(base + 2 * 3600, "noon"), 24 * 3600, "at noon skips a day");
  eq(e.diffToTimeOfDay(base, "midnight"), 14 * 3600);
  eq(e.diffToTimeOfDay(base, "noon", "retract"), -(22 * 3600));
  eq(e.diffToTimeOfDay(base, "midnight", "retract"), -(10 * 3600));
  eq(e.diffToTimeOfDay(base - 10 * 3600, "midnight", "retract"), -(24 * 3600), "at midnight retract skips a day");
});

test("darkness curve: noon bright, midnight dark", () => {
  const noon = ar.componentsToTime({ year: 4725, month: 5, day: 1, hour: 12 });
  const midnight = ar.componentsToTime({ year: 4725, month: 5, day: 1, hour: 0 });
  eq(ar.darknessAt(noon) < 0.1, true, `noon ${ar.darknessAt(noon)}`);
  eq(ar.darknessAt(midnight), 1);
});

test("seasonal daylight variation: summer days longer than winter", () => {
  const summer = greg.daylight(greg.componentsToTime({ year: 2025, month: 5, day: 21 }));
  const winter = greg.daylight(greg.componentsToTime({ year: 2025, month: 11, day: 21 }));
  ok((summer.dusk - summer.dawn) > (winter.dusk - winter.dawn), JSON.stringify({ summer, winter }));
});

test("season lookup wraps to previous year's last season", () => {
  const c = greg.timeToComponents(greg.componentsToTime({ year: 2025, month: 0, day: 10 }));
  eq(greg.config.seasons[c.season].name, "Winter");
  const s = greg.timeToComponents(greg.componentsToTime({ year: 2025, month: 6, day: 1 }));
  eq(greg.config.seasons[s.season].name, "Summer");
});

test("add() months clamps day of month", () => {
  const t = greg.componentsToTime({ year: 2025, month: 0, day: 31, hour: 5 });
  const c = greg.timeToComponents(greg.add(t, { months: 1 }));
  eq([c.year, c.month, c.day, c.hour], [2025, 1, 28, 5]);
  const y = greg.timeToComponents(greg.add(t, { months: 12 }));
  eq([y.year, y.month, y.day], [2026, 0, 31]);
  const back = greg.timeToComponents(greg.add(t, { months: -1 }));
  eq([back.year, back.month, back.day], [2024, 11, 31]);
});

test("moon phase: full moon about half a cycle after new", () => {
  const newMoon = Math.round(5.75 * greg.secondsPerDay);
  eq(greg.moonPhases(newMoon)[0].key, "new");
  eq(greg.moonPhases(newMoon + Math.round(14.77 * greg.secondsPerDay))[0].key, "full");
});

test("normalizeCalendar repairs garbage input", () => {
  const { calendar, errors } = normalizeCalendar({ time: { hoursPerDay: 0 }, months: [], weekdays: "x" });
  ok(errors.includes("hoursPerDay") && errors.includes("months") && errors.includes("weekdays"), errors.join());
  ok(calendar.months.length > 0 && calendar.weekdays.length > 0 && calendar.time.hoursPerDay >= 1);
});

test("objects-as-arrays (form data) are accepted", () => {
  const { calendar, errors } = normalizeCalendar({ months: { 0: { name: "A", days: 10 }, 1: { name: "B", days: 20 } }, weekdays: { 0: { name: "X" } } });
  eq(errors, []);
  eq(calendar.months.map(m => m.name), ["A", "B"]);
});

test("formatYear eraBefore for non-positive years", () => {
  eq(greg.formatYear(0), { year: "1", era: "BCE" });
  eq(greg.formatYear(-43), { year: "44", era: "BCE" });
  eq(greg.formatYear(2025), { year: "2025", era: "CE" });
});

test("formatDuration uses calendar units", () => {
  eq(greg.formatDuration(90061), "1 day, 1 hour, 1 minute");
  eq(greg.formatDuration(0), "0 seconds");
});

test("monthGrid leading blanks equal first weekday", () => {
  const g = greg.monthGrid(2025, 0);
  eq(g.leading, 2); // 2025-01-01 Wednesday
  eq(g.days.length, 31);
});

test("12-hour convention", () => {
  const t = greg.componentsToTime({ year: 2025, month: 0, day: 1, hour: 0, minute: 5 });
  eq(greg.formatTime(t, { convention: 12, seconds: false }), "12:05 AM");
  eq(greg.formatTime(t + 13 * 3600, { convention: 12, seconds: false }), "1:05 PM");
});

test("events: yearly, monthly, weekly, none", () => {
  const e = greg;
  const ev = (o) => ({ id: "x", title: "t", year: 2025, month: 1, day: 29, hour: 10, minute: 30, repeat: "none", visibility: "gm", ...o });
  const day = (y, m, d) => e.timeToComponents(e.componentsToTime({ year: y, month: m, day: d }));
  // Feb 29 2025 doesn't exist: clamps to Feb 28
  eq(eventOccursOn(ev({}), e, day(2025, 1, 28)), true);
  eq(eventOccursOn(ev({ repeat: "yearly" }), e, day(2028, 1, 29)), true);
  eq(eventOccursOn(ev({ repeat: "yearly" }), e, day(2027, 1, 28)), true);
  eq(eventOccursOn(ev({ repeat: "yearly" }), e, day(2024, 1, 29)), false, "before origin");
  eq(eventOccursOn(ev({ repeat: "monthly", day: 31, month: 0 }), e, day(2025, 3, 30)), true, "monthly clamps");
  eq(eventOccursOn(ev({ repeat: "weekly", month: 0, day: 1 }), e, day(2025, 0, 8)), true);
  eq(eventOccursOn(ev({ repeat: "weekly", month: 0, day: 1 }), e, day(2025, 0, 9)), false);
  const from = e.componentsToTime({ year: 2025, month: 0, day: 1 });
  const r = occurrencesBetween([ev({ repeat: "weekly", month: 0, day: 1 })], e, from, from + 21 * 86400);
  eq(r.occurrences.length, 3);
  const n = nextOccurrence(ev({ repeat: "yearly", month: 5, day: 1, hour: null }), e, from);
  eq(e.timeToComponents(n).month, 5);
  eq(eventsOnDay([ev({ visibility: "gm" })], e, day(2025, 1, 28), { includeGM: false }).length, 0);
});

/* ---------- Years counting down (like BC) ---------- */

const bcCal = foundryLikeClone(getPreset("gregorian").calendar);
bcCal.years = { yearZero: 500, era: "BC", eraBefore: "AD", direction: "down" };
const bc = new CalendarEngine(bcCal);

function foundryLikeClone(o) { return JSON.parse(JSON.stringify(o)); }

test("count-down: normalize keeps direction, defaults to up", () => {
  eq(bc.config.years.direction, "down");
  eq(greg.config.years.direction, "up");
  eq(new CalendarEngine({ years: { direction: "sideways" } }).config.years.direction, "up");
  eq(bc.yearStep, -1);
  eq(greg.yearStep, 1);
});

test("count-down: epoch is the start of yearZero and years go down as time passes", () => {
  eq(bc.timeToComponents(0).year, 500);
  const next = bc.timeToComponents(bc.daysInYear(500) * 86400);
  eq([next.year, next.month, next.day], [499, 0, 1]);
  const prev = bc.timeToComponents(-1);
  eq([prev.year, prev.month, prev.day], [501, 11, 31]);
});

test("count-down: round trip components ↔ time across many years", () => {
  for (let d = -3000; d < 3000; d += 7) {
    const c = bc.timeToComponents(d * 86400 + 3600);
    const t = bc.componentsToTime({ year: c.year, month: c.month, day: c.day, hour: c.hour });
    eq(t, d * 86400 + 3600, `day ${d}`);
  }
});

test("count-down: time is continuous and weekdays keep cycling across year ends", () => {
  let prev = bc.timeToComponents(-5000 * 86400);
  for (let d = -4999; d < 5000; d++) {
    const c = bc.timeToComponents(d * 86400);
    eq(c.weekday, (prev.weekday + 1) % 7, `weekday at day ${d}`);
    if (c.year !== prev.year) {
      eq(c.year, prev.year - 1, "year goes down by one");
      eq([c.month, c.day, prev.month, prev.day], [0, 1, 11, 31]);
    } else {
      eq(c.dayOfYear, prev.dayOfYear + 1);
    }
    prev = c;
  }
});

test("count-down: leap years use the displayed year numbers", () => {
  eq(bc.isLeapYear(496), true);
  eq(bc.isLeapYear(500), false, "every 100 except every 400");
  eq(bc.isLeapYear(400), true);
  eq(bc.daysInYear(496), 366);
  const feb29 = bc.componentsToTime({ year: 496, month: 1, day: 29 });
  const c = bc.timeToComponents(feb29);
  eq([c.year, c.month, c.day, c.leap], [496, 1, 29, true]);
  // Year lengths are consistent with the time between year starts
  for (const y of [503, 500, 497, 496, 401, 400, 4, 1, 0, -3]) {
    const len = (bc.componentsToTime({ year: bc.shiftYear(y) }) - bc.componentsToTime({ year: y })) / 86400;
    eq(len, bc.daysInYear(y), `length of ${y}`);
  }
});

test("count-down: add() years and months move forward in time", () => {
  const t = bc.componentsToTime({ year: 500, month: 10, day: 15, hour: 6 });
  const a = bc.timeToComponents(bc.add(t, { years: 1 }));
  eq([a.year, a.month, a.day, a.hour], [499, 10, 15, 6]);
  const b = bc.timeToComponents(bc.add(t, { months: 3 }));
  eq([b.year, b.month, b.day], [499, 1, 15]);
  const r = bc.timeToComponents(bc.add(t, { months: -11 }));
  eq([r.year, r.month], [501, 11]);
  eq(bc.shiftYear(500, 2), 498);
  eq(bc.shiftYear(500, -2), 502);
  eq(bc.indexOfYear(bc.yearOfIndex(37)), 37);
});

test("count-down: past year 1 the other era counts up", () => {
  eq(bc.formatYear(1), { year: "1", era: "BC" });
  eq(bc.formatYear(0), { year: "1", era: "AD" });
  eq(bc.formatYear(-24), { year: "25", era: "AD" });
  const t = bc.componentsToTime({ year: 1, month: 11, day: 31, hour: 23 });
  eq(bc.timeToComponents(t + 3600).year, 0);
  eq(bc.formatDate(t + 3600).endsWith("1 AD"), true, bc.formatDate(t + 3600));
});

test("count-down: monthGrid and events work", () => {
  const g = bc.monthGrid(496, 1);
  eq(g.days.length, 29);
  const ev = { id: "x", title: "t", year: 500, month: 2, day: 1, hour: null, minute: 0, repeat: "yearly", visibility: "gm" };
  const day = (y, m, d) => bc.timeToComponents(bc.componentsToTime({ year: y, month: m, day: d }));
  eq(eventOccursOn(ev, bc, day(499, 2, 1)), true, "a later year (smaller number)");
  eq(eventOccursOn(ev, bc, day(501, 2, 1)), false, "before the event's first year");
  const n = nextOccurrence(ev, bc, bc.componentsToTime({ year: 500, month: 5, day: 1 }));
  eq(bc.timeToComponents(n).year, 499);
});

export default results;
