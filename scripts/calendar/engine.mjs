/**
 * Pure, dependency-free calendar engine.
 *
 * One CalendarEngine instance wraps one calendar definition and converts between
 * "clock time" (integer seconds since the first instant of year `years.yearZero`)
 * and calendar components. It intentionally does NOT use Foundry's core CalendarData
 * (which is bound to a single global world clock and has had leap-year/format quirks
 * across versions), so it can be unit-tested outside Foundry and instantiated once per clock.
 *
 * Conventions:
 *  - `time` may be negative (before the epoch). All divisions are floored.
 *  - Month and weekday indices are 0-based. `day` (day of month) is 1-based; `dayOfMonth` is 0-based.
 *  - `year` is the displayed year: yearZero + yearIndex, or yearZero − yearIndex when the calendar's
 *    years count down (`years.direction: "down"`, like years BC). `yearIndex` always grows with time.
 */

/* -------------------------------------------- */
/*  Small math helpers                          */
/* -------------------------------------------- */

/** Floored modulo that is always non-negative for positive n */
export function mod(a, n) {
  return ((a % n) + n) % n;
}

function gcd(a, b) {
  a = Math.abs(a); b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

function lcm(a, b) {
  return Math.abs(a * b) / gcd(a, b);
}

/** Count integers x in [a, b) with (x - s) ≡ 0 (mod n). Requires a <= b. */
function countMultiples(n, s, a, b) {
  return Math.floor((b - 1 - s) / n) - Math.floor((a - 1 - s) / n);
}

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toNum(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value, fallback = "") {
  return (value === null || value === undefined) ? fallback : String(value);
}

/* -------------------------------------------- */
/*  Defaults                                    */
/* -------------------------------------------- */

export const MOON_PHASES = Object.freeze([
  { key: "new", icon: "🌑" },
  { key: "waxingCrescent", icon: "🌒" },
  { key: "firstQuarter", icon: "🌓" },
  { key: "waxingGibbous", icon: "🌔" },
  { key: "full", icon: "🌕" },
  { key: "waningGibbous", icon: "🌖" },
  { key: "lastQuarter", icon: "🌗" },
  { key: "waningCrescent", icon: "🌘" },
]);

export const DEFAULT_MOON_PHASE_NAMES = Object.freeze({
  new: "New Moon",
  waxingCrescent: "Waxing Crescent",
  firstQuarter: "First Quarter",
  waxingGibbous: "Waxing Gibbous",
  full: "Full Moon",
  waningGibbous: "Waning Gibbous",
  lastQuarter: "Last Quarter",
  waningCrescent: "Waning Crescent",
});

export const DEFAULT_DURATION_LABELS = Object.freeze({
  year: ["year", "years"],
  day: ["day", "days"],
  hour: ["hour", "hours"],
  minute: ["minute", "minutes"],
  second: ["second", "seconds"],
});

/** English ordinal suffix, used when no localized ordinal function is supplied */
export function englishOrdinal(n) {
  const abs = Math.abs(n);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

/**
 * A minimal but complete default calendar: a 24-hour Gregorian-like calendar.
 * Presets live in presets.mjs; this exists so normalizeCalendar always has something to fall back on.
 */
export const DEFAULT_CALENDAR = Object.freeze({
  name: "Calendar",
  time: { hoursPerDay: 24, minutesPerHour: 60, secondsPerMinute: 60, secondsPerRound: 6 },
  weekdays: [
    { name: "Monday", abbreviation: "Mon", isRestDay: false },
    { name: "Tuesday", abbreviation: "Tue", isRestDay: false },
    { name: "Wednesday", abbreviation: "Wed", isRestDay: false },
    { name: "Thursday", abbreviation: "Thu", isRestDay: false },
    { name: "Friday", abbreviation: "Fri", isRestDay: false },
    { name: "Saturday", abbreviation: "Sat", isRestDay: true },
    { name: "Sunday", abbreviation: "Sun", isRestDay: true },
  ],
  months: [
    { name: "January", abbreviation: "Jan", days: 31, leapDays: null, intercalary: false },
    { name: "February", abbreviation: "Feb", days: 28, leapDays: 29, intercalary: false },
    { name: "March", abbreviation: "Mar", days: 31, leapDays: null, intercalary: false },
    { name: "April", abbreviation: "Apr", days: 30, leapDays: null, intercalary: false },
    { name: "May", abbreviation: "May", days: 31, leapDays: null, intercalary: false },
    { name: "June", abbreviation: "Jun", days: 30, leapDays: null, intercalary: false },
    { name: "July", abbreviation: "Jul", days: 31, leapDays: null, intercalary: false },
    { name: "August", abbreviation: "Aug", days: 31, leapDays: null, intercalary: false },
    { name: "September", abbreviation: "Sep", days: 30, leapDays: null, intercalary: false },
    { name: "October", abbreviation: "Oct", days: 31, leapDays: null, intercalary: false },
    { name: "November", abbreviation: "Nov", days: 30, leapDays: null, intercalary: false },
    { name: "December", abbreviation: "Dec", days: 31, leapDays: null, intercalary: false },
  ],
  leapYear: { enabled: true, interval: 4, start: 0, skipInterval: 100, unskipInterval: 400 },
  years: { yearZero: 2000, era: "", eraBefore: "", direction: "up" },
  weeks: { firstWeekday: 5, mode: "continuous" },
  seasons: [
    { name: "Spring", month: 2, day: 20, icon: "fa-solid fa-seedling" },
    { name: "Summer", month: 5, day: 21, icon: "fa-solid fa-sun" },
    { name: "Autumn", month: 8, day: 22, icon: "fa-solid fa-leaf" },
    { name: "Winter", month: 11, day: 21, icon: "fa-solid fa-snowflake" },
  ],
  daylight: { dawn: null, dusk: null, variation: 0, peakMonth: 5, peakDay: 21, twilight: null },
  moons: [],
  format: {
    date: "{weekday}, {dayOrdinal} of {month}, {year} {era}",
    intercalaryDate: "{month} ({dayOrdinal} day), {year} {era}",
    short: "{year}-{monthPad}-{dayPad}",
  },
});

/* -------------------------------------------- */
/*  Normalization / validation                  */
/* -------------------------------------------- */

/**
 * Fill defaults, coerce types and validate a calendar definition.
 * Never throws: invalid input is repaired and reported in `errors`.
 * @param {object} input
 * @returns {{calendar: object, errors: string[], warnings: string[]}}
 */
export function normalizeCalendar(input = {}) {
  const src = (input && typeof input === "object") ? input : {};
  const D = DEFAULT_CALENDAR;
  const errors = [];
  const warnings = [];

  const t = src.time ?? {};
  const time = {
    hoursPerDay: Math.max(1, toInt(t.hoursPerDay, D.time.hoursPerDay)),
    minutesPerHour: Math.max(1, toInt(t.minutesPerHour, D.time.minutesPerHour)),
    secondsPerMinute: Math.max(1, toInt(t.secondsPerMinute, D.time.secondsPerMinute)),
    secondsPerRound: Math.max(0, toInt(t.secondsPerRound, D.time.secondsPerRound)),
  };
  if (toInt(t.hoursPerDay, 1) < 1) errors.push("hoursPerDay");
  if (toInt(t.minutesPerHour, 1) < 1) errors.push("minutesPerHour");
  if (toInt(t.secondsPerMinute, 1) < 1) errors.push("secondsPerMinute");

  let weekdays = Array.isArray(src.weekdays) ? src.weekdays : Object.values(src.weekdays ?? {});
  weekdays = weekdays
    .filter(w => w && typeof w === "object")
    .map((w, i) => ({
      name: str(w.name, `Day ${i + 1}`).trim() || `Day ${i + 1}`,
      abbreviation: str(w.abbreviation, "").trim(),
      isRestDay: !!w.isRestDay,
    }));
  if (!weekdays.length) {
    errors.push("weekdays");
    weekdays = D.weekdays.map(w => ({ ...w }));
  }

  let months = Array.isArray(src.months) ? src.months : Object.values(src.months ?? {});
  months = months
    .filter(m => m && typeof m === "object")
    .map((m, i) => {
      const days = Math.max(0, toInt(m.days, 30));
      const leapRaw = m.leapDays;
      const leapDays = (leapRaw === null || leapRaw === undefined || leapRaw === "") ? null : Math.max(0, toInt(leapRaw, days));
      return {
        name: str(m.name, `Month ${i + 1}`).trim() || `Month ${i + 1}`,
        abbreviation: str(m.abbreviation, "").trim(),
        days,
        leapDays: (leapDays === days) ? null : leapDays,
        intercalary: !!m.intercalary,
      };
    });
  if (!months.length) {
    errors.push("months");
    months = D.months.map(m => ({ ...m }));
  }
  const normalYearDays = months.reduce((s, m) => s + m.days, 0);
  if (normalYearDays < 1) {
    errors.push("yearLength");
    months[0].days = Math.max(1, months[0].days);
  }

  const ly = src.leapYear ?? {};
  const leapYear = {
    enabled: !!(ly.enabled ?? false),
    interval: Math.max(1, toInt(ly.interval, 4)),
    start: toInt(ly.start, 0),
    skipInterval: Math.max(0, toInt(ly.skipInterval, 0)),
    unskipInterval: Math.max(0, toInt(ly.unskipInterval, 0)),
  };
  const leapYearDays = months.reduce((s, m) => s + (m.leapDays ?? m.days), 0);
  if (leapYear.enabled && leapYearDays === normalYearDays) warnings.push("leapNoEffect");
  if (leapYear.enabled && leapYearDays < 1) {
    errors.push("leapYearLength");
    leapYear.enabled = false;
  }

  const y = src.years ?? {};
  const years = {
    yearZero: toInt(y.yearZero, 0),
    era: str(y.era, "").trim(),
    eraBefore: str(y.eraBefore, "").trim(),
    direction: (y.direction === "down") ? "down" : "up",
  };

  const w = src.weeks ?? {};
  const weeks = {
    firstWeekday: mod(toInt(w.firstWeekday, 0), weekdays.length),
    mode: ["continuous", "month", "year"].includes(w.mode) ? w.mode : "continuous",
  };

  let seasons = Array.isArray(src.seasons) ? src.seasons : Object.values(src.seasons ?? {});
  seasons = seasons
    .filter(s => s && typeof s === "object")
    .map((s, i) => ({
      name: str(s.name, `Season ${i + 1}`).trim() || `Season ${i + 1}`,
      month: Math.min(months.length - 1, Math.max(0, toInt(s.month, 0))),
      day: Math.max(1, toInt(s.day, 1)),
      icon: str(s.icon, "").trim(),
    }))
    .sort((a, b) => (a.month - b.month) || (a.day - b.day));

  const dl = src.daylight ?? {};
  const hpd = time.hoursPerDay;
  let dawn = toNum(dl.dawn, null);
  let dusk = toNum(dl.dusk, null);
  if (dawn !== null) dawn = Math.min(Math.max(dawn, 0), hpd);
  if (dusk !== null) dusk = Math.min(Math.max(dusk, 0), hpd);
  if (dawn !== null && dusk !== null && dawn >= dusk) {
    warnings.push("dawnAfterDusk");
    dawn = null; dusk = null;
  }
  const daylight = {
    dawn,
    dusk,
    variation: Math.min(0.9, Math.max(0, toNum(dl.variation, 0))),
    peakMonth: Math.min(months.length - 1, Math.max(0, toInt(dl.peakMonth, 0))),
    peakDay: Math.max(1, toInt(dl.peakDay, 1)),
    twilight: (toNum(dl.twilight, null) === null) ? null : Math.max(0, toNum(dl.twilight, 0)),
  };

  let moons = Array.isArray(src.moons) ? src.moons : Object.values(src.moons ?? {});
  moons = moons
    .filter(m => m && typeof m === "object")
    .map((m, i) => ({
      name: str(m.name, `Moon ${i + 1}`).trim() || `Moon ${i + 1}`,
      cycle: Math.max(0.01, toNum(m.cycle, 29.53)),
      offset: toNum(m.offset, 0),
      color: str(m.color, "#e0e0e0"),
    }));

  const f = src.format ?? {};
  const format = {
    date: str(f.date, D.format.date) || D.format.date,
    intercalaryDate: str(f.intercalaryDate, D.format.intercalaryDate) || D.format.intercalaryDate,
    short: str(f.short, D.format.short) || D.format.short,
  };

  const calendar = {
    name: str(src.name, D.name).trim() || D.name,
    time, weekdays, months, leapYear, years, weeks, seasons, daylight, moons, format,
  };
  return { calendar, errors, warnings };
}

/* -------------------------------------------- */
/*  Engine                                      */
/* -------------------------------------------- */

export class CalendarEngine {
  /**
   * @param {object} config  A calendar definition (normalized automatically)
   * @param {object} [options]
   * @param {(n:number)=>string} [options.ordinal]          Localized ordinal formatter
   * @param {Record<string,string>} [options.moonPhaseNames] Localized moon phase names by key
   * @param {Record<string,[string,string]>} [options.durationLabels] Localized duration unit labels
   * @param {{am:string, pm:string}} [options.meridiem]
   */
  constructor(config = {}, options = {}) {
    const { calendar, errors, warnings } = normalizeCalendar(config);
    this.config = calendar;
    this.errors = errors;
    this.warnings = warnings;
    this.ordinal = options.ordinal ?? englishOrdinal;
    this.moonPhaseNames = { ...DEFAULT_MOON_PHASE_NAMES, ...(options.moonPhaseNames ?? {}) };
    this.durationLabels = { ...DEFAULT_DURATION_LABELS, ...(options.durationLabels ?? {}) };
    this.meridiem = options.meridiem ?? { am: "AM", pm: "PM" };
    this.#precompute();
  }

  #precompute() {
    const c = this.config;
    this.secondsPerMinute = c.time.secondsPerMinute;
    this.secondsPerHour = c.time.minutesPerHour * c.time.secondsPerMinute;
    this.secondsPerDay = c.time.hoursPerDay * this.secondsPerHour;
    this.secondsPerRound = c.time.secondsPerRound;
    this.hoursPerDay = c.time.hoursPerDay;
    this.daysPerWeek = c.weekdays.length;
    /** +1 when displayed years grow as time passes, −1 when they count down */
    this.yearStep = (c.years.direction === "down") ? -1 : 1;
    this.secondsPerWeek = this.daysPerWeek * this.secondsPerDay;

    this.normalYearDays = c.months.reduce((s, m) => s + m.days, 0);
    this.leapYearDays = c.months.reduce((s, m) => s + (m.leapDays ?? m.days), 0);
    this.leapExtra = c.leapYear.enabled ? (this.leapYearDays - this.normalYearDays) : 0;

    // Intercalary days do not advance the weekday
    this.normalIntercalary = c.months.reduce((s, m) => s + (m.intercalary ? m.days : 0), 0);
    this.leapIntercalary = c.months.reduce((s, m) => s + (m.intercalary ? (m.leapDays ?? m.days) : 0), 0);
    this.intercalaryLeapExtra = c.leapYear.enabled ? (this.leapIntercalary - this.normalIntercalary) : 0;

    // Leap cycle helpers
    const { interval, skipInterval, unskipInterval } = c.leapYear;
    this._l1 = interval;
    this._l2 = skipInterval ? lcm(interval, skipInterval) : 0;
    this._l3 = (skipInterval && unskipInterval) ? lcm(this._l2, unskipInterval) : 0;
    const cycle = this._l3 || this._l2 || this._l1;
    const leapsPerCycle = c.leapYear.enabled ? this.countLeapYears(c.leapYear.start, c.leapYear.start + cycle) : 0;
    this.averageYearDays = this.normalYearDays + (this.leapExtra * leapsPerCycle / cycle);
    if (this.averageYearDays <= 0) this.averageYearDays = Math.max(1, this.normalYearDays);
  }

  /* -------------------------------------------- */
  /*  Leap years                                  */
  /* -------------------------------------------- */

  /** @param {number} year displayed year */
  isLeapYear(year) {
    const ly = this.config.leapYear;
    if (!ly.enabled) return false;
    const d = year - ly.start;
    if (mod(d, this._l1) !== 0) return false;
    if (this._l2 && mod(d, this._l2) === 0) {
      return !!(this._l3 && mod(d, this._l3) === 0);
    }
    return true;
  }

  /** Number of leap years among displayed years in [from, to). Negative if to < from. */
  countLeapYears(from, to) {
    const ly = this.config.leapYear;
    if (!ly.enabled || from === to) return 0;
    if (to < from) return -this.countLeapYears(to, from);
    const s = ly.start;
    let n = countMultiples(this._l1, s, from, to);
    if (this._l2) n -= countMultiples(this._l2, s, from, to);
    if (this._l3) n += countMultiples(this._l3, s, from, to);
    return n;
  }

  /* -------------------------------------------- */
  /*  Year / month lengths                        */
  /* -------------------------------------------- */

  daysInYear(year) {
    return this.isLeapYear(year) ? this.leapYearDays : this.normalYearDays;
  }

  daysInMonth(year, monthIndex) {
    const m = this.config.months[monthIndex];
    if (!m) return 0;
    return this.isLeapYear(year) ? (m.leapDays ?? m.days) : m.days;
  }

  /* -------------------------------------------- */
  /*  Year numbering                              */
  /* -------------------------------------------- */

  /** Displayed year of the year `yearIndex` years after the epoch year (negative = before) */
  yearOfIndex(yearIndex) {
    return this.config.years.yearZero + (this.yearStep * yearIndex);
  }

  /** Inverse of yearOfIndex: how many years after the epoch year a displayed year comes */
  indexOfYear(year) {
    return this.yearStep * (year - this.config.years.yearZero);
  }

  /**
   * The displayed year `count` years later in time (earlier when negative). In a calendar whose years
   * count down, the year after 500 is 499.
   */
  shiftYear(year, count = 1) {
    return year + (this.yearStep * count);
  }

  /** Leap years among the first `yearIndex` years from the epoch (negative for years before it) */
  #leapYearsBeforeIndex(yearIndex) {
    const y0 = this.config.years.yearZero;
    if (this.yearStep > 0) return this.countLeapYears(y0, y0 + yearIndex);
    // Counting down: indices [0, yearIndex) are displayed years (y0 − yearIndex, y0]
    return this.countLeapYears(y0 - yearIndex + 1, y0 + 1);
  }

  /** Days from the epoch (start of yearZero) to the first day of yearIndex. Negative for years before the epoch. */
  daysBeforeYearIndex(yearIndex) {
    return (yearIndex * this.normalYearDays) + (this.leapExtra * this.#leapYearsBeforeIndex(yearIndex));
  }

  /** Non-intercalary (weekday-advancing) days from the epoch to the first day of yearIndex. */
  #countedDaysBeforeYearIndex(yearIndex) {
    const leaps = this.#leapYearsBeforeIndex(yearIndex);
    const all = (yearIndex * this.normalYearDays) + (this.leapExtra * leaps);
    const inter = (yearIndex * this.normalIntercalary) + (this.intercalaryLeapExtra * leaps);
    return all - inter;
  }

  /** Locate the year containing absolute day number `days`. */
  #yearFromDays(days) {
    let y = Math.floor(days / this.averageYearDays);
    // Converge: at most a couple of iterations for sane calendars
    let guard = 0;
    while (this.daysBeforeYearIndex(y) > days && guard++ < 10000) y--;
    while (this.daysBeforeYearIndex(y + 1) <= days && guard++ < 10000) y++;
    return { yearIndex: y, dayOfYear: days - this.daysBeforeYearIndex(y) };
  }

  /* -------------------------------------------- */
  /*  Conversion                                  */
  /* -------------------------------------------- */

  /**
   * Convert clock time (seconds) to calendar components.
   * @param {number} time
   */
  timeToComponents(time = 0) {
    const c = this.config;
    time = Math.floor(Number(time) || 0);
    const totalDays = Math.floor(time / this.secondsPerDay);
    const secondsOfDay = time - (totalDays * this.secondsPerDay);
    const hour = Math.floor(secondsOfDay / this.secondsPerHour);
    const minute = Math.floor((secondsOfDay % this.secondsPerHour) / this.secondsPerMinute);
    const second = secondsOfDay % this.secondsPerMinute;

    const { yearIndex, dayOfYear } = this.#yearFromDays(totalDays);
    const year = this.yearOfIndex(yearIndex);
    const leap = this.isLeapYear(year);

    let month = 0;
    let remaining = dayOfYear;
    let countedBefore = 0; // non-intercalary days earlier in this year
    for (let i = 0; i < c.months.length; i++) {
      const len = leap ? (c.months[i].leapDays ?? c.months[i].days) : c.months[i].days;
      if (remaining < len) { month = i; break; }
      remaining -= len;
      if (!c.months[i].intercalary) countedBefore += len;
      month = i;
    }
    const dayOfMonth = remaining;
    const monthData = c.months[month];
    const intercalary = !!monthData.intercalary;

    let weekday = -1;
    if (!intercalary) {
      const W = this.daysPerWeek;
      switch (c.weeks.mode) {
        case "month": weekday = mod(dayOfMonth, W); break;
        case "year": weekday = mod(countedBefore + dayOfMonth, W); break;
        default: {
          const counted = this.#countedDaysBeforeYearIndex(yearIndex) + countedBefore + dayOfMonth;
          weekday = mod(counted + c.weeks.firstWeekday, W);
        }
      }
    }

    const comps = {
      time,
      year, yearIndex, leap,
      month, dayOfMonth, day: dayOfMonth + 1, dayOfYear,
      weekday, intercalary,
      hour, minute, second,
      secondsOfDay, totalDays,
      season: -1,
    };
    comps.season = this.seasonIndex(comps);
    return comps;
  }

  /**
   * Convert calendar components to clock time. Days/hours/etc. may overflow and are carried linearly.
   * @param {{year?:number, month?:number, day?:number, hour?:number, minute?:number, second?:number}} comps
   *   year is the displayed year, month is 0-based, day is 1-based
   */
  componentsToTime({ year, month = 0, day = 1, hour = 0, minute = 0, second = 0 } = {}) {
    const c = this.config;
    year = toInt(year, c.years.yearZero);
    month = Math.min(c.months.length - 1, Math.max(0, toInt(month, 0)));
    const yearIndex = this.indexOfYear(year);
    let days = this.daysBeforeYearIndex(yearIndex);
    const leap = this.isLeapYear(year);
    for (let i = 0; i < month; i++) days += leap ? (c.months[i].leapDays ?? c.months[i].days) : c.months[i].days;
    days += toInt(day, 1) - 1;
    return (days * this.secondsPerDay)
      + (toNum(hour, 0) * this.secondsPerHour)
      + (toNum(minute, 0) * this.secondsPerMinute)
      + toNum(second, 0);
  }

  /** Time at the start of the day containing `time` */
  startOfDay(time) {
    return Math.floor(time / this.secondsPerDay) * this.secondsPerDay;
  }

  /**
   * Add calendar units to a time. Years and months are calendar-aware (the day of month is clamped),
   * everything else is linear.
   */
  add(time, { years = 0, months = 0, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0, rounds = 0 } = {}) {
    let t = time;
    if (years || months) {
      const c = this.timeToComponents(t);
      const nMonths = this.config.months.length;
      let mIndex = c.month + toInt(months, 0);
      const y = this.yearOfIndex(c.yearIndex + toInt(years, 0) + Math.floor(mIndex / nMonths));
      mIndex = mod(mIndex, nMonths);
      const day = Math.min(c.day, Math.max(1, this.daysInMonth(y, mIndex)));
      t = this.componentsToTime({ year: y, month: mIndex, day }) + c.secondsOfDay;
    }
    t += weeks * this.secondsPerWeek;
    t += days * this.secondsPerDay;
    t += hours * this.secondsPerHour;
    t += minutes * this.secondsPerMinute;
    t += rounds * this.secondsPerRound;
    t += seconds;
    return Math.round(t);
  }

  /* -------------------------------------------- */
  /*  Seasons, daylight, moons                    */
  /* -------------------------------------------- */

  seasonIndex(comps) {
    const seasons = this.config.seasons;
    if (!seasons.length) return -1;
    let index = seasons.length - 1; // before the first season start → still in the last season of previous year
    for (let i = 0; i < seasons.length; i++) {
      const s = seasons[i];
      if ((comps.month > s.month) || (comps.month === s.month && comps.day >= s.day)) index = i;
    }
    return index;
  }

  season(comps) {
    const i = (typeof comps === "number") ? this.seasonIndex(this.timeToComponents(comps)) : this.seasonIndex(comps);
    return i >= 0 ? this.config.seasons[i] : null;
  }

  /**
   * Daylight anchors for the day of `comps`, in seconds since midnight.
   * Dawn/dusk default to 1/4 and 3/4 of the day; noon is half the day, midnight is 0.
   * With `variation` > 0, day length follows a sinusoid over the year peaking at peakMonth/peakDay.
   */
  daylight(comps) {
    if (typeof comps === "number") comps = this.timeToComponents(comps);
    const c = this.config;
    const hpd = c.time.hoursPerDay;
    const baseDawn = c.daylight.dawn ?? (hpd * 0.25);
    const baseDusk = c.daylight.dusk ?? (hpd * 0.75);
    let dawnH = baseDawn;
    let duskH = baseDusk;
    if (c.daylight.variation > 0) {
      const yearDays = this.daysInYear(comps.year);
      const peakTime = this.componentsToTime({ year: comps.year, month: c.daylight.peakMonth, day: c.daylight.peakDay });
      const yearStart = this.componentsToTime({ year: comps.year, month: 0, day: 1 });
      const peakDoy = Math.floor((peakTime - yearStart) / this.secondsPerDay);
      const angle = (2 * Math.PI * (comps.dayOfYear - peakDoy)) / Math.max(1, yearDays);
      const center = (baseDawn + baseDusk) / 2;
      let length = (baseDusk - baseDawn) * (1 + (c.daylight.variation * Math.cos(angle)));
      length = Math.min(hpd * 0.98, Math.max(hpd * 0.02, length));
      dawnH = Math.max(0, center - (length / 2));
      duskH = Math.min(hpd, center + (length / 2));
    }
    const sph = this.secondsPerHour;
    const twilightH = c.daylight.twilight ?? (hpd / 48);
    return {
      midnight: 0,
      dawn: Math.round(dawnH * sph),
      noon: Math.round((hpd / 2) * sph),
      dusk: Math.round(duskH * sph),
      twilight: Math.round(twilightH * sph),
    };
  }

  /** Is it daytime (between dawn and dusk) at `time`? */
  isDaytime(time) {
    const comps = this.timeToComponents(time);
    const d = this.daylight(comps);
    return comps.secondsOfDay >= d.dawn && comps.secondsOfDay < d.dusk;
  }

  /**
   * A short descriptor of the current period of the day, for icons.
   * @returns {"night"|"dawn"|"morning"|"noon"|"afternoon"|"dusk"}
   */
  periodOfDay(time) {
    const comps = this.timeToComponents(time);
    const d = this.daylight(comps);
    const s = comps.secondsOfDay;
    const tw = Math.max(d.twilight, 1);
    if (s >= d.dawn - tw && s < d.dawn + tw) return "dawn";
    if (s >= d.dusk - tw && s < d.dusk + tw) return "dusk";
    if (s < d.dawn || s >= d.dusk) return "night";
    if (Math.abs(s - d.noon) < tw) return "noon";
    return s < d.noon ? "morning" : "afternoon";
  }

  /**
   * Seconds to add to `time` to reach the next (advance) or previous (retract) occurrence of an anchor.
   * Mirrors the PF2e World Clock: if already exactly at the anchor, a whole day is skipped.
   * @param {number} time
   * @param {"dawn"|"noon"|"dusk"|"midnight"|number} anchor  Named anchor or seconds since midnight
   * @param {"advance"|"retract"} [mode]
   */
  diffToTimeOfDay(time, anchor, mode = "advance") {
    const spd = this.secondsPerDay;
    const comps = this.timeToComponents(time);
    const targetFor = (dayTime) => (typeof anchor === "number") ? mod(Math.round(anchor), spd) : this.daylight(dayTime)[anchor];
    const today = targetFor(comps);
    if (today === undefined) throw new Error(`Unknown time of day: ${anchor}`);
    const s = comps.secondsOfDay;
    if (mode === "retract") {
      if (s > today) return today - s;
      const yesterday = targetFor(this.timeToComponents(time - spd));
      return -(s + (spd - yesterday));
    }
    if (s < today) return today - s;
    const tomorrow = targetFor(this.timeToComponents(time + spd));
    return (spd - s) + tomorrow;
  }

  /**
   * Scene darkness level (0 = full daylight, 1 = darkest) at `time`.
   * Same curve as the PF2e world clock: sine between dawn−twilight and dusk+twilight.
   */
  darknessAt(time) {
    const comps = this.timeToComponents(time);
    const d = this.daylight(comps);
    const start = d.dawn - d.twilight;
    const end = d.dusk + d.twilight;
    if (end <= start) return 0;
    const ratio = Math.min(1, Math.max(0, (comps.secondsOfDay - start) / (end - start)));
    const darkness = 1 - Math.sqrt(Math.max(0, Math.sin(Math.PI * ratio)));
    return Math.round(darkness * 100) / 100;
  }

  /** Moon phases at `time` */
  moonPhases(time) {
    const days = time / this.secondsPerDay;
    return this.config.moons.map(moon => {
      const fraction = mod(days - moon.offset, moon.cycle) / moon.cycle;
      const index = mod(Math.round(fraction * 8), 8);
      const phase = MOON_PHASES[index];
      return {
        name: moon.name,
        color: moon.color,
        fraction,
        index,
        key: phase.key,
        icon: phase.icon,
        label: this.moonPhaseNames[phase.key] ?? phase.key,
      };
    });
  }

  /* -------------------------------------------- */
  /*  Formatting                                  */
  /* -------------------------------------------- */

  /** Displayed year string including era (handles a "before era" label for years <= 0 when set) */
  formatYear(year) {
    const y = this.config.years;
    if (y.eraBefore && year <= 0) return { year: String(1 - year), era: y.eraBefore };
    return { year: String(year), era: y.era };
  }

  /** Token values for a time, used by format() */
  tokens(time, { convention = 24 } = {}) {
    const comps = (typeof time === "number") ? this.timeToComponents(time) : time;
    const c = this.config;
    const month = c.months[comps.month];
    const wd = comps.weekday >= 0 ? c.weekdays[comps.weekday] : null;
    const season = comps.season >= 0 ? c.seasons[comps.season] : null;
    const { year, era } = this.formatYear(comps.year);
    const hourDigits = String(Math.max(1, c.time.hoursPerDay - 1)).length;
    const minuteDigits = String(Math.max(1, c.time.minutesPerHour - 1)).length;
    const secondDigits = String(Math.max(1, c.time.secondsPerMinute - 1)).length;
    const pad = (n, w) => String(n).padStart(Math.max(2, w), "0");
    const hpd = c.time.hoursPerDay;
    const twelve = (convention === 12) && (hpd % 2 === 0);
    const half = hpd / 2;
    const hour12 = twelve ? ((comps.hour % half) || half) : comps.hour;
    const ampm = twelve ? (comps.hour < half ? this.meridiem.am : this.meridiem.pm) : "";
    const monthDigits = String(c.months.length).length;
    const dayDigits = String(Math.max(...c.months.map(m => Math.max(m.days, m.leapDays ?? 0)), 1)).length;
    return {
      weekday: wd?.name ?? "",
      weekdayShort: wd ? (wd.abbreviation || wd.name.slice(0, 3)) : "",
      day: String(comps.day),
      dayPad: pad(comps.day, dayDigits),
      dayOrdinal: this.ordinal(comps.day),
      month: month?.name ?? "",
      monthShort: month ? (month.abbreviation || month.name.slice(0, 3)) : "",
      monthNumber: String(comps.month + 1),
      monthPad: pad(comps.month + 1, monthDigits),
      year,
      era,
      season: season?.name ?? "",
      hour: twelve ? String(hour12) : pad(comps.hour, hourDigits),
      hourPad: pad(twelve ? hour12 : comps.hour, hourDigits),
      minute: pad(comps.minute, minuteDigits),
      second: pad(comps.second, secondDigits),
      ampm,
    };
  }

  /** Replace {token} placeholders in a pattern */
  format(time, pattern, options = {}) {
    const tokens = this.tokens(time, options);
    return String(pattern)
      .replace(/\{(\w+)\}/g, (match, key) => (key in tokens ? tokens[key] : match))
      .replace(/\s+/g, " ")
      .replace(/\s+([,.;:)])/g, "$1")
      .replace(/,\s*$/, "")
      .trim();
  }

  formatDate(time, options = {}) {
    const comps = (typeof time === "number") ? this.timeToComponents(time) : time;
    const pattern = comps.intercalary ? this.config.format.intercalaryDate : this.config.format.date;
    return this.format(comps, pattern, options);
  }

  formatShortDate(time, options = {}) {
    return this.format(time, this.config.format.short, options);
  }

  formatTime(time, { convention = 24, seconds = true } = {}) {
    const t = this.tokens(time, { convention });
    let s = `${t.hour}:${t.minute}`;
    if (seconds) s += `:${t.second}`;
    if (t.ampm) s += ` ${t.ampm}`;
    return s;
  }

  /**
   * Human-readable duration in this calendar's units (days, hours, minutes, seconds).
   * @param {number} seconds
   * @param {{maxTerms?: number}} [options]
   */
  formatDuration(seconds, { maxTerms = 3 } = {}) {
    let s = Math.abs(Math.round(seconds));
    const units = [
      ["day", this.secondsPerDay],
      ["hour", this.secondsPerHour],
      ["minute", this.secondsPerMinute],
      ["second", 1],
    ];
    const parts = [];
    for (const [key, size] of units) {
      if (parts.length >= maxTerms) break;
      const n = Math.floor(s / size);
      if (n > 0) {
        const [one, many] = this.durationLabels[key];
        parts.push(`${n} ${n === 1 ? one : many}`);
        s -= n * size;
      }
    }
    if (!parts.length) {
      const [, many] = this.durationLabels.second;
      return `0 ${many}`;
    }
    return parts.join(", ");
  }

  /* -------------------------------------------- */
  /*  Calendar view helpers                       */
  /* -------------------------------------------- */

  /**
   * Data for a month grid.
   * @param {number} year displayed year
   * @param {number} month 0-based month index
   */
  monthGrid(year, month) {
    const c = this.config;
    const monthData = c.months[month];
    const length = this.daysInMonth(year, month);
    const start = this.componentsToTime({ year, month, day: 1 });
    const days = [];
    for (let d = 1; d <= length; d++) {
      const time = start + ((d - 1) * this.secondsPerDay);
      const comps = this.timeToComponents(time);
      days.push({
        day: d,
        time,
        weekday: comps.weekday,
        isRestDay: comps.weekday >= 0 ? !!c.weekdays[comps.weekday].isRestDay : false,
        moons: this.moonPhases(time + Math.floor(this.secondsPerDay / 2)),
      });
    }
    const leading = (!monthData.intercalary && days.length) ? days[0].weekday : 0;
    return {
      year,
      month,
      name: monthData.name,
      intercalary: monthData.intercalary,
      leading: Math.max(0, leading),
      days,
      weekdays: c.weekdays,
    };
  }
}
