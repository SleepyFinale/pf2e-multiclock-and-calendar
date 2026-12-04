/**
 * Calendar event reminders and the event API.
 *
 * When a clock moves forward, every event flagged `announce` whose occurrence falls in the elapsed span posts
 * a chat card (whispered to GMs for GM-only events or hidden clocks). Only the active GM posts.
 *
 * API (added to the module api):
 *   api.addEvent(clockId, data)                     → Promise<ClockEvent>
 *   api.updateEvent(clockId, eventId, changes)      → Promise<ClockEvent>
 *   api.removeEvent(clockId, eventId)               → Promise<boolean>
 *   api.eventsOnDay(clockId, timeOrComps, {includeGM}) → [{event, time, allDay}]
 *   api.upcomingEvents(clockId, count = 5, {includeGM, from, maxDays}) → [{event, time, allDay}]
 */
import { MODULE_ID } from "../constants.mjs";
import { sanitizeEvent, randomId } from "../data/clock-data.mjs";
import { occurrencesBetween, eventsOnDay, nextOccurrence } from "../calendar/events.mjs";
import { escapeHtml, timeConvention } from "./enrichers.mjs";
import { gmUserIds, cssColor } from "./announcements.mjs";

/** @type {object|null} */
let API = null;

/* -------------------------------------------- */
/*  Reminders                                   */
/* -------------------------------------------- */

async function enrich(text, { secrets = false } = {}) {
  const raw = String(text ?? "").trim();
  if (!raw) return "";
  const TE = foundry.applications?.ux?.TextEditor?.implementation;
  if (TE?.enrichHTML) {
    try {
      return await TE.enrichHTML(raw, { secrets });
    } catch (err) {
      console.warn(`${MODULE_ID} | could not enrich event description`, err);
    }
  }
  return `<p>${escapeHtml(raw)}</p>`;
}

async function eventCard(clock, engine, { event, time }) {
  const convention = timeConvention();
  const allDay = event.hour === null || event.hour === undefined;
  const date = engine.formatDate(time, { convention });
  const when = allDay ? game.i18n.localize("MULTICLOCK.Events.AllDay") : engine.formatTime(time, { convention, seconds: false });
  const gmOnly = event.visibility !== "players" || clock.hidden;
  const description = await enrich(event.description, { secrets: gmOnly });
  const content = `
    <div class="mc-chat-card mc-event-card" style="--mc-color: ${cssColor(event.color || clock.color)}">
      <header class="mc-card-header">
        <i class="fa-solid fa-bell" inert></i>
        <span class="mc-card-title">${escapeHtml(event.title)}</span>
        ${gmOnly ? `<i class="fa-solid fa-eye-slash mc-card-gm" data-tooltip="${escapeHtml(game.i18n.localize("MULTICLOCK.Events.GMOnly"))}"></i>` : ""}
      </header>
      <p class="mc-card-when">
        <span class="mc-card-date">${escapeHtml(date)}</span>
        <span class="mc-card-time">${escapeHtml(when)}</span>
      </p>
      ${description ? `<div class="mc-card-description">${description}</div>` : ""}
      <footer class="mc-card-footer"><span class="mc-dot"></span> ${escapeHtml(clock.name)}</footer>
    </div>`;
  const data = {
    content,
    speaker: { alias: clock.name },
    flags: { [MODULE_ID]: { event: true, clockId: clock.id, eventId: event.id } },
  };
  if (gmOnly) data.whisper = gmUserIds();
  return data;
}

async function onTimeChanged(clockId, time, delta, options = {}) {
  if (!game.user.isActiveGM) return;
  // A calendar redefinition re-maps the same date to new seconds: no time actually passed
  if (options?.reason === "calendar") return;
  delta = Number(delta) || 0;
  if (delta <= 0) return;
  const clock = API.store.get(clockId);
  const engine = API.store.engine(clockId);
  if (!clock || !engine) return;
  const events = (clock.events ?? []).filter(e => e.announce);
  if (!events.length) return;
  try {
    const { occurrences, truncated } = occurrencesBetween(events, engine, time - delta, time, { maxDays: 400 });
    const messages = [];
    for (const occ of occurrences) messages.push(await eventCard(clock, engine, occ));
    if (truncated) {
      messages.push({
        content: `<div class="mc-chat-card mc-event-card mc-event-skipped" style="--mc-color: ${cssColor(clock.color)}">
          <p><i class="fa-solid fa-triangle-exclamation" inert></i> ${escapeHtml(game.i18n.format("MULTICLOCK.Events.Truncated", { clock: clock.name }))}</p>
        </div>`,
        speaker: { alias: clock.name },
        whisper: gmUserIds(),
        flags: { [MODULE_ID]: { event: true, clockId } },
      });
    }
    if (messages.length) await ChatMessage.implementation.createDocuments(messages);
  } catch (err) {
    console.error(`${MODULE_ID} | event reminders failed`, err);
  }
}

/* -------------------------------------------- */
/*  API                                         */
/* -------------------------------------------- */

function requireClock(clockId) {
  const clock = API.store.get(clockId);
  if (!clock) throw new Error(game.i18n.format("MULTICLOCK.Events.UnknownClock", { id: String(clockId) }));
  return clock;
}

/** Accept a time, engine components (with totalDays) or {year, month (0-based), day} */
function toDayTime(engine, timeOrComps) {
  if (typeof timeOrComps === "number") return timeOrComps;
  if (timeOrComps && Number.isFinite(timeOrComps.totalDays)) return timeOrComps.totalDays * engine.secondsPerDay;
  if (timeOrComps && typeof timeOrComps === "object") return engine.componentsToTime(timeOrComps);
  return null;
}

async function addEvent(clockId, eventData = {}) {
  const clock = requireClock(clockId);
  const events = clock.events ?? [];
  const id = (eventData.id && !events.some(e => e.id === eventData.id)) ? eventData.id : randomId();
  const event = sanitizeEvent({ ...eventData, id });
  await API.updateClock(clockId, { events: [...events, event] });
  return event;
}

async function updateEvent(clockId, eventId, changes = {}) {
  const clock = requireClock(clockId);
  const events = clock.events ?? [];
  const index = events.findIndex(e => e.id === eventId);
  if (index < 0) throw new Error(game.i18n.format("MULTICLOCK.Events.UnknownEvent", { id: String(eventId) }));
  const event = sanitizeEvent({ ...events[index], ...changes, id: eventId });
  const next = events.slice();
  next[index] = event;
  await API.updateClock(clockId, { events: next });
  return event;
}

async function removeEvent(clockId, eventId) {
  const clock = requireClock(clockId);
  const events = clock.events ?? [];
  if (!events.some(e => e.id === eventId)) return false;
  await API.updateClock(clockId, { events: events.filter(e => e.id !== eventId) });
  return true;
}

function visibleTo(clock, includeGM) {
  return includeGM || !clock.hidden;
}

function apiEventsOnDay(clockId, timeOrComps, { includeGM = game.user.isGM } = {}) {
  const clock = API.store.get(clockId);
  const engine = API.store.engine(clockId);
  if (!clock || !engine || !visibleTo(clock, includeGM)) return [];
  const time = toDayTime(engine, timeOrComps ?? API.store.getTime(clockId));
  if (!Number.isFinite(time)) return [];
  return eventsOnDay(clock.events, engine, time, { includeGM });
}

function upcomingEvents(clockId, count = 5, { includeGM = game.user.isGM, from, maxDays = 3000 } = {}) {
  const clock = API.store.get(clockId);
  const engine = API.store.engine(clockId);
  if (!clock || !engine || !visibleTo(clock, includeGM)) return [];
  const start = Number.isFinite(from) ? from : API.store.getTime(clockId);
  const result = [];
  for (const event of clock.events ?? []) {
    if (!includeGM && event.visibility !== "players") continue;
    const allDay = event.hour === null || event.hour === undefined;
    // All-day events of the current day still count as upcoming
    const time = nextOccurrence(event, engine, allDay ? engine.startOfDay(start) : start, { maxDays });
    if (time !== null) result.push({ event, time, allDay });
  }
  return result
    .sort((a, b) => (a.time - b.time) || a.event.title.localeCompare(b.event.title))
    .slice(0, Math.max(0, Number(count) || 0));
}

/** @param {object} api */
export function installEvents(api) {
  API = api;
  api.addEvent = addEvent;
  api.updateEvent = updateEvent;
  api.removeEvent = removeEvent;
  api.eventsOnDay = apiEventsOnDay;
  api.upcomingEvents = upcomingEvents;
  Hooks.on(api.HOOKS.TIME_CHANGED, onTimeChanged);
}
