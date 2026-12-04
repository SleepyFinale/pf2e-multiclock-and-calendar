/**
 * Calendar presets. Each preset is a full calendar definition accepted by CalendarEngine
 * plus a `defaultDate` used when a clock is created from it.
 *
 * The Golarion presets reproduce the PF2e system World Clock exactly: the system maps the
 * Gregorian calendar (via luxon) onto Golarion names, adding a year offset per date theme
 * (AR +2700, IC +5200, AG −1700 relative to the Gregorian year). Time 0 of every preset is
 * the first instant of `years.yearZero`, chosen so that it falls on Gregorian 1 January 2000
 * (a Saturday), which keeps weekdays aligned with the PF2e clock.
 */

const GOLARION_MONTHS = [
  ["Abadius", "Aba", 31], ["Calistril", "Cal", 28, 29], ["Pharast", "Pha", 31], ["Gozran", "Goz", 30],
  ["Desnus", "Des", 31], ["Sarenith", "Sar", 30], ["Erastus", "Era", 31], ["Arodus", "Aro", 31],
  ["Rova", "Rov", 30], ["Lamashan", "Lam", 31], ["Neth", "Net", 30], ["Kuthona", "Kut", 31],
].map(([name, abbreviation, days, leapDays = null]) => ({ name, abbreviation, days, leapDays, intercalary: false }));

const GOLARION_WEEKDAYS = [
  ["Moonday", "Moon"], ["Toilday", "Toil"], ["Wealday", "Weal"], ["Oathday", "Oath"],
  ["Fireday", "Fire"], ["Starday", "Star"], ["Sunday", "Sun", true],
].map(([name, abbreviation, isRestDay = false]) => ({ name, abbreviation, isRestDay }));

const GREGORIAN_MONTHS = [
  ["January", "Jan", 31], ["February", "Feb", 28, 29], ["March", "Mar", 31], ["April", "Apr", 30],
  ["May", "May", 31], ["June", "Jun", 30], ["July", "Jul", 31], ["August", "Aug", 31],
  ["September", "Sep", 30], ["October", "Oct", 31], ["November", "Nov", 30], ["December", "Dec", 31],
].map(([name, abbreviation, days, leapDays = null]) => ({ name, abbreviation, days, leapDays, intercalary: false }));

const GREGORIAN_WEEKDAYS = [
  ["Monday", "Mon"], ["Tuesday", "Tue"], ["Wednesday", "Wed"], ["Thursday", "Thu"],
  ["Friday", "Fri"], ["Saturday", "Sat", true], ["Sunday", "Sun", true],
].map(([name, abbreviation, isRestDay = false]) => ({ name, abbreviation, isRestDay }));

const NORTHERN_SEASONS = [
  { name: "Spring", month: 2, day: 20, icon: "fa-solid fa-seedling" },
  { name: "Summer", month: 5, day: 21, icon: "fa-solid fa-sun" },
  { name: "Autumn", month: 8, day: 22, icon: "fa-solid fa-leaf" },
  { name: "Winter", month: 11, day: 21, icon: "fa-solid fa-snowflake" },
];

const STANDARD_TIME = { hoursPerDay: 24, minutesPerHour: 60, secondsPerMinute: 60, secondsPerRound: 6 };

/** PF2e World Clock default dawn 04:58 and dusk 18:34 */
const PF2E_DAYLIGHT = { dawn: 4 + (58 / 60), dusk: 18 + (34 / 60), variation: 0, peakMonth: 5, peakDay: 21, twilight: 0.5 };

const GOLARION_FORMAT = {
  date: "{weekday}, {dayOrdinal} of {month}, {year} {era}",
  intercalaryDate: "{month} ({dayOrdinal} day), {year} {era}",
  short: "{dayPad} {monthShort} {year} {era}",
};

function golarion({ name, era, yearZero, leapStart, defaultYear }) {
  return {
    name,
    time: { ...STANDARD_TIME },
    weekdays: GOLARION_WEEKDAYS.map(d => ({ ...d })),
    months: GOLARION_MONTHS.map(m => ({ ...m })),
    leapYear: { enabled: true, interval: 4, start: leapStart, skipInterval: 100, unskipInterval: 400 },
    years: { yearZero, era, eraBefore: "" },
    weeks: { firstWeekday: 5, mode: "continuous" },
    seasons: NORTHERN_SEASONS.map(s => ({ ...s })),
    daylight: { ...PF2E_DAYLIGHT },
    // Somal, Golarion's moon; a new moon fell on 6 January 2000 (day index 5)
    moons: [{ name: "Somal", cycle: 29.530588, offset: 5.75, color: "#d8d8e8" }],
    format: { ...GOLARION_FORMAT },
    defaultDate: { year: defaultYear, month: 0, day: 1, hour: 8 },
  };
}

export const PRESETS = {
  "golarion-ar": golarion({ name: "Absalom Reckoning (Golarion)", era: "AR", yearZero: 4700, leapStart: 2700, defaultYear: 4725 }),
  "golarion-ic": golarion({ name: "Imperial Calendar (Golarion)", era: "IC", yearZero: 7200, leapStart: 5200, defaultYear: 7225 }),
  "starfinder-ag": golarion({ name: "After the Gap (Starfinder)", era: "AG", yearZero: 300, leapStart: -1700, defaultYear: 325 }),
  gregorian: {
    name: "Gregorian",
    time: { ...STANDARD_TIME },
    weekdays: GREGORIAN_WEEKDAYS.map(d => ({ ...d })),
    months: GREGORIAN_MONTHS.map(m => ({ ...m })),
    leapYear: { enabled: true, interval: 4, start: 0, skipInterval: 100, unskipInterval: 400 },
    years: { yearZero: 2000, era: "CE", eraBefore: "BCE" },
    weeks: { firstWeekday: 5, mode: "continuous" },
    seasons: NORTHERN_SEASONS.map(s => ({ ...s })),
    daylight: { dawn: 6, dusk: 18, variation: 0.25, peakMonth: 5, peakDay: 21, twilight: 0.5 },
    moons: [{ name: "Moon", cycle: 29.530588, offset: 5.75, color: "#d8d8e8" }],
    format: {
      date: "{weekday}, {month} {day}, {year} {era}",
      intercalaryDate: "{month} {day}, {year} {era}",
      short: "{year}-{monthPad}-{dayPad}",
    },
    defaultDate: { year: 2025, month: 0, day: 1, hour: 8 },
  },
  "thirteen-moons": {
    name: "Thirteen Moons (example)",
    time: { ...STANDARD_TIME },
    weekdays: GREGORIAN_WEEKDAYS.map(d => ({ ...d })),
    months: [
      ...["Firstmoon", "Snowmoon", "Thawmoon", "Seedmoon", "Bloommoon", "Highmoon", "Sunmoon",
        "Grainmoon", "Harvestmoon", "Leafmoon", "Mistmoon", "Frostmoon", "Darkmoon"]
        .map(name => ({ name, abbreviation: name.slice(0, 3), days: 28, leapDays: null, intercalary: false })),
      { name: "Year Day", abbreviation: "YD", days: 1, leapDays: 2, intercalary: true },
    ],
    leapYear: { enabled: true, interval: 4, start: 0, skipInterval: 0, unskipInterval: 0 },
    years: { yearZero: 1, era: "", eraBefore: "" },
    weeks: { firstWeekday: 0, mode: "year" },
    seasons: [
      { name: "Spring", month: 3, day: 1, icon: "fa-solid fa-seedling" },
      { name: "Summer", month: 6, day: 1, icon: "fa-solid fa-sun" },
      { name: "Autumn", month: 9, day: 1, icon: "fa-solid fa-leaf" },
      { name: "Winter", month: 12, day: 1, icon: "fa-solid fa-snowflake" },
    ],
    daylight: { dawn: null, dusk: null, variation: 0.2, peakMonth: 6, peakDay: 14, twilight: null },
    moons: [{ name: "Moon", cycle: 28, offset: 0, color: "#d8d8e8" }],
    format: {
      date: "{weekday}, {dayOrdinal} of {month}, Year {year}",
      intercalaryDate: "{month}, Year {year}",
      short: "{year}/{monthPad}/{dayPad}",
    },
    defaultDate: { year: 1, month: 0, day: 1, hour: 8 },
  },
};

/** PF2e world clock date theme → preset id */
export const PF2E_THEME_PRESETS = {
  AR: "golarion-ar",
  IC: "golarion-ic",
  AG: "starfinder-ag",
  AD: "gregorian",
  CE: "gregorian",
};

/** Deep-cloned preset calendar (without defaultDate) and its defaultDate */
export function getPreset(id) {
  const preset = PRESETS[id] ?? PRESETS["golarion-ar"];
  const { defaultDate, ...calendar } = structuredClone(preset);
  return { calendar, defaultDate };
}

/**
 * Generate a simple uniform calendar from counts, for the "quick builder".
 * @param {object} p
 * @param {number} p.hoursPerDay
 * @param {number} p.minutesPerHour
 * @param {number} p.secondsPerMinute
 * @param {number} p.daysPerWeek
 * @param {number} p.weeksPerMonth
 * @param {number} p.monthsPerYear
 * @param {string[]} [p.weekdayNames]
 * @param {string[]} [p.monthNames]
 */
export function buildUniformCalendar({
  name = "Custom Calendar",
  hoursPerDay = 24, minutesPerHour = 60, secondsPerMinute = 60, secondsPerRound = 6,
  daysPerWeek = 7, weeksPerMonth = 4, monthsPerYear = 12,
  weekdayNames = [], monthNames = [],
} = {}) {
  daysPerWeek = Math.max(1, Math.trunc(daysPerWeek));
  weeksPerMonth = Math.max(1, Math.trunc(weeksPerMonth));
  monthsPerYear = Math.max(1, Math.trunc(monthsPerYear));
  const weekdays = Array.from({ length: daysPerWeek }, (_, i) => {
    const n = (weekdayNames[i] ?? "").trim() || `Day ${i + 1}`;
    return { name: n, abbreviation: n.slice(0, 3), isRestDay: i === daysPerWeek - 1 };
  });
  const months = Array.from({ length: monthsPerYear }, (_, i) => {
    const n = (monthNames[i] ?? "").trim() || `Month ${i + 1}`;
    return { name: n, abbreviation: n.slice(0, 3), days: daysPerWeek * weeksPerMonth, leapDays: null, intercalary: false };
  });
  const quarter = Math.max(1, Math.floor(monthsPerYear / 4));
  const seasons = monthsPerYear >= 4
    ? [["Spring", "fa-solid fa-seedling"], ["Summer", "fa-solid fa-sun"], ["Autumn", "fa-solid fa-leaf"], ["Winter", "fa-solid fa-snowflake"]]
      .map(([n, icon], i) => ({ name: n, month: i * quarter, day: 1, icon }))
    : [];
  return {
    name,
    time: { hoursPerDay, minutesPerHour, secondsPerMinute, secondsPerRound },
    weekdays,
    months,
    leapYear: { enabled: false, interval: 4, start: 0, skipInterval: 0, unskipInterval: 0 },
    years: { yearZero: 1, era: "", eraBefore: "" },
    weeks: { firstWeekday: 0, mode: "month" },
    seasons,
    daylight: { dawn: null, dusk: null, variation: 0, peakMonth: Math.min(monthsPerYear - 1, quarter + Math.floor(quarter / 2)), peakDay: 1, twilight: null },
    moons: [],
    format: {
      date: "{weekday}, {dayOrdinal} of {month}, Year {year}",
      intercalaryDate: "{month} ({dayOrdinal} day), Year {year}",
      short: "{year}/{monthPad}/{dayPad}",
    },
  };
}
