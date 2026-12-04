/**
 * Shape of a stored clock, defaults and sanitization. Pure (no Foundry access at import time,
 * only `foundry.utils.randomID` when available for id generation).
 *
 * ClockData:
 * {
 *   id: string,
 *   name: string,
 *   color: string,                 // CSS color used for badges/HUD accents
 *   icon: string,                  // Font Awesome class
 *   sort: number,
 *   calendar: CalendarDefinition,  // see calendar/engine.mjs normalizeCalendar
 *   time: number,                  // clock seconds (used when !linked)
 *   linked: boolean,               // mirrors core world time: clockTime = game.time.worldTime + offset
 *   offset: number,                // used when linked
 *   hidden: boolean,               // hidden from players
 *   playersCanAdvance: "default" | "enabled" | "disabled",
 *   announce: "none" | "gm" | "all",          // chat announcement when time changes
 *   announceThreshold: number,                // only announce changes of at least this many seconds
 *   darknessSync: boolean,                    // drive darkness of scenes on this clock (subject to per-scene flag)
 *   realtime: { enabled: boolean, rate: number, pauseInCombat: boolean },
 *   events: ClockEvent[],
 *   description: string,
 * }
 *
 * ClockEvent:
 * { id, title, description, year, month, day, hour, minute, repeat: "none"|"yearly"|"monthly"|"weekly"|"daily",
 *   visibility: "gm"|"players", announce: boolean, color }
 */
import { normalizeCalendar } from "../calendar/engine.mjs";

export const CLOCK_COLORS = ["#c0392b", "#2980b9", "#27ae60", "#8e44ad", "#d35400", "#16a085", "#7f8c8d", "#b7950b"];

export function randomId() {
  if (globalThis.foundry?.utils?.randomID) return foundry.utils.randomID(16);
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let s = "";
  for (let i = 0; i < 16; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

const REPEATS = ["none", "yearly", "monthly", "weekly", "daily"];

export function sanitizeEvent(ev = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v !== null) ? Math.trunc(Number(v)) : d;
  return {
    id: String(ev.id || randomId()),
    title: String(ev.title ?? "").trim() || "Event",
    description: String(ev.description ?? ""),
    year: num(ev.year, 0),
    month: Math.max(0, num(ev.month, 0)),
    day: Math.max(1, num(ev.day, 1)),
    hour: (ev.hour === null || ev.hour === undefined || ev.hour === "") ? null : Math.max(0, num(ev.hour, 0)),
    minute: Math.max(0, num(ev.minute, 0)),
    repeat: REPEATS.includes(ev.repeat) ? ev.repeat : "none",
    visibility: ev.visibility === "players" ? "players" : "gm",
    announce: ev.announce !== false,
    color: String(ev.color || ""),
  };
}

/**
 * Produce a complete, valid ClockData from partial input.
 * @param {Partial<ClockData>} data
 * @param {number} [index] used to pick a default color
 */
export function sanitizeClock(data = {}, index = 0) {
  const calendar = normalizeCalendar(data.calendar ?? {}).calendar;
  const rt = data.realtime ?? {};
  const toNum = (v, d) => Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : d;
  const tri = v => (["default", "enabled", "disabled"].includes(v) ? v : "default");
  return {
    id: String(data.id || randomId()),
    name: String(data.name ?? "").trim() || calendar.name || "Clock",
    color: String(data.color || CLOCK_COLORS[index % CLOCK_COLORS.length]),
    icon: String(data.icon || "fa-solid fa-clock"),
    sort: toNum(data.sort, index),
    calendar,
    time: Math.round(toNum(data.time, 0)),
    linked: !!data.linked,
    offset: Math.round(toNum(data.offset, 0)),
    hidden: !!data.hidden,
    playersCanAdvance: tri(data.playersCanAdvance),
    announce: ["none", "gm", "all"].includes(data.announce) ? data.announce : "none",
    announceThreshold: Math.max(0, Math.round(toNum(data.announceThreshold, 0))),
    darknessSync: data.darknessSync !== false,
    realtime: {
      enabled: !!rt.enabled,
      rate: Math.max(0, toNum(rt.rate, 1)),
      pauseInCombat: rt.pauseInCombat !== false,
    },
    events: (Array.isArray(data.events) ? data.events : Object.values(data.events ?? {})).map(sanitizeEvent),
    description: String(data.description ?? ""),
  };
}
