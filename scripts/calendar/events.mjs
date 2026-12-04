/**
 * Pure helpers for calendar events (notes/reminders) stored on clocks.
 * ClockEvent: { id, title, description, year, month (0-based), day (1-based), hour|null, minute,
 *               repeat: "none"|"yearly"|"monthly"|"weekly"|"daily", visibility: "gm"|"players", announce, color }
 */

/** Start-of-day time of the event's original date */
export function eventOriginDay(event, engine) {
  const month = Math.min(event.month, engine.config.months.length - 1);
  const day = Math.min(event.day, Math.max(1, engine.daysInMonth(event.year, month)));
  return engine.componentsToTime({ year: event.year, month, day });
}

/** Time of the event on a given day (comps from engine.timeToComponents of any time in that day) */
export function eventTimeOnDay(event, engine, comps) {
  const dayStart = comps.totalDays * engine.secondsPerDay;
  if (event.hour === null || event.hour === undefined) return dayStart;
  const hour = Math.min(event.hour, engine.hoursPerDay - 1);
  const minute = Math.min(event.minute ?? 0, engine.config.time.minutesPerHour - 1);
  return dayStart + (hour * engine.secondsPerHour) + (minute * engine.secondsPerMinute);
}

/** Does `event` occur on the day described by `comps`? */
export function eventOccursOn(event, engine, comps) {
  const origin = eventOriginDay(event, engine);
  const originDays = Math.floor(origin / engine.secondsPerDay);
  if (comps.totalDays < originDays) return false;
  if (comps.totalDays === originDays) return true;
  const originComps = engine.timeToComponents(origin);
  switch (event.repeat) {
    case "daily":
      return true;
    case "weekly":
      return comps.weekday >= 0 && comps.weekday === originComps.weekday;
    case "monthly": {
      const len = engine.daysInMonth(comps.year, comps.month);
      const target = Math.min(event.day, len);
      return comps.day === target;
    }
    case "yearly": {
      if (comps.month !== Math.min(event.month, engine.config.months.length - 1)) return false;
      const len = engine.daysInMonth(comps.year, comps.month);
      return comps.day === Math.min(event.day, len);
    }
    default:
      return false;
  }
}

/**
 * Events on a single day, sorted by time.
 * @param {object[]} events
 * @param {import("./engine.mjs").CalendarEngine} engine
 * @param {object|number} day  components or any time within the day
 * @param {{includeGM?: boolean}} [options]
 */
export function eventsOnDay(events, engine, day, { includeGM = true } = {}) {
  const comps = (typeof day === "number") ? engine.timeToComponents(day) : day;
  return (events ?? [])
    .filter(e => includeGM || e.visibility === "players")
    .filter(e => eventOccursOn(e, engine, comps))
    .map(e => ({ event: e, time: eventTimeOnDay(e, engine, comps), allDay: e.hour === null || e.hour === undefined }))
    .sort((a, b) => a.time - b.time);
}

/**
 * Occurrences of events with time in (from, to]. Scans at most `maxDays` days (the most recent ones);
 * `truncated` reports whether older days were skipped.
 * @returns {{occurrences: {event: object, time: number}[], truncated: boolean}}
 */
export function occurrencesBetween(events, engine, from, to, { maxDays = 400, includeGM = true, limit = 50 } = {}) {
  if (!(to > from) || !events?.length) return { occurrences: [], truncated: false };
  const spd = engine.secondsPerDay;
  const firstDay = Math.floor(from / spd);
  const lastDay = Math.floor(to / spd);
  let startDay = firstDay;
  let truncated = false;
  if (lastDay - firstDay + 1 > maxDays) {
    startDay = lastDay - maxDays + 1;
    truncated = true;
  }
  const occurrences = [];
  for (let d = startDay; d <= lastDay; d++) {
    const comps = engine.timeToComponents(d * spd);
    for (const { event, time } of eventsOnDay(events, engine, comps, { includeGM })) {
      if (time > from && time <= to) occurrences.push({ event, time });
    }
  }
  if (occurrences.length > limit) {
    truncated = true;
    occurrences.splice(0, occurrences.length - limit);
  }
  return { occurrences, truncated };
}

/** Next occurrence of an event at or after `from` (scans up to `maxDays`), or null */
export function nextOccurrence(event, engine, from, { maxDays = 3000 } = {}) {
  const spd = engine.secondsPerDay;
  const start = Math.floor(from / spd);
  for (let d = start; d < start + maxDays; d++) {
    const comps = engine.timeToComponents(d * spd);
    if (eventOccursOn(event, engine, comps)) {
      const t = eventTimeOnDay(event, engine, comps);
      if (t >= from) return t;
    }
  }
  return null;
}
