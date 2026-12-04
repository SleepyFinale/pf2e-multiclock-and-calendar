/**
 * Text enrichers for live in-world dates in journals, item descriptions and chat.
 *
 *   @MultiClock[Party B]                    → "Oathday, 12th of Gozran, 4725 AR"
 *   @MultiClock[scene]{time}                → "14:05"
 *   @MultiClock[default]{{weekday} the {dayOrdinal}}   custom pattern with engine tokens
 *   @MultiClockUntil[Party B|4725-5-1]      → "in 3 days, 4 hours" / "2 days ago"
 *   @MultiClockUntil[Party B|4725-5-1-18]{label}   optional hour (and :minute), optional label prefix
 *
 * The clock reference is a clock id, a clock name (case-insensitive), "default", or "scene" (the clock of the
 * scene currently shown on the canvas). Rendered spans keep updating while open.
 */
import { MODULE_ID, SETTINGS } from "../constants.mjs";

/** @type {object|null} */
let API = null;

const NAMED_FORMATS = ["date", "time", "datetime", "short", "season", "moon", "weekday", "period"];

/* -------------------------------------------- */
/*  Shared helpers (also used by other features) */
/* -------------------------------------------- */

/** Escape text for raw HTML */
export function escapeHtml(value) {
  const s = String(value ?? "");
  if (typeof foundry?.utils?.escapeHTML === "function") return foundry.utils.escapeHTML(s);
  return s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]));
}

/** Current user's preferred time convention (12 | 24) */
export function timeConvention() {
  try {
    return Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) === 12 ? 12 : 24;
  } catch {
    return 24;
  }
}

/**
 * Resolve a clock reference to a clock id.
 * @param {object} api
 * @param {string} ref  id, name (case-insensitive), "default" or "scene"; empty = default
 * @param {{allowPrefix?: boolean, ids?: string[]}} [options]  ids restricts the candidates (e.g. visible clocks)
 * @returns {string|null}
 */
export function resolveClockRef(api, ref, { allowPrefix = false, ids = null } = {}) {
  const store = api.store;
  const allowed = id => !!id && store.has(id) && (!ids || ids.includes(id));
  const text = String(ref ?? "").trim();
  const lower = text.toLowerCase();
  if (!text || lower === "default") return allowed(store.defaultId) ? store.defaultId : null;
  if (lower === "scene") {
    const id = canvas?.scene ? api.resolver.forScene(canvas.scene) : store.defaultId;
    return allowed(id) ? id : null;
  }
  if (allowed(text)) return text;
  const clocks = store.clocks.filter(c => allowed(c.id));
  const exact = clocks.find(c => c.name.toLowerCase() === lower);
  if (exact) return exact.id;
  if (allowPrefix) {
    const matches = clocks.filter(c => c.name.toLowerCase().startsWith(lower));
    if (matches.length === 1) return matches[0].id;
  }
  return null;
}

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

/** Can the current user see this clock's date in an enricher? Hidden clocks are GM-only. */
function canSee(clock) {
  return !!clock && (game.user.isGM || !clock.hidden);
}

/** Text for a clock at its current time in a given format */
function formatValue(clockId, format) {
  const engine = API.store.engine(clockId);
  const time = API.store.getTime(clockId);
  const convention = timeConvention();
  const comps = engine.timeToComponents(time);
  const f = String(format ?? "").trim();
  const key = f.toLowerCase();
  if (f.includes("{")) return engine.format(comps, f, { convention });
  switch (key) {
    case "time":
      return engine.formatTime(comps, { convention, seconds: false });
    case "datetime":
      return `${engine.formatDate(comps, { convention })}, ${engine.formatTime(comps, { convention, seconds: false })}`;
    case "short":
      return engine.formatShortDate(comps, { convention });
    case "season":
      return engine.season(comps)?.name ?? "";
    case "moon":
      return engine.moonPhases(time).map(m => `${m.name}: ${m.label}`).join("; ");
    case "weekday":
      return comps.weekday >= 0 ? (engine.config.weekdays[comps.weekday]?.name ?? "") : (engine.config.months[comps.month]?.name ?? "");
    case "period": {
      const period = engine.periodOfDay(time);
      return loc(`MULTICLOCK.Enricher.Period.${period}`);
    }
    case "date":
    default:
      return engine.formatDate(comps, { convention });
  }
}

/** Tooltip: full date + time + clock name */
function tooltipFor(clockId, time) {
  const clock = API.store.get(clockId);
  const engine = API.store.engine(clockId);
  const convention = timeConvention();
  return fmt("MULTICLOCK.Enricher.Tooltip", {
    clock: escapeHtml(clock?.name ?? ""),
    date: escapeHtml(engine.formatDate(time, { convention })),
    time: escapeHtml(engine.formatTime(time, { convention, seconds: false })),
  });
}

/**
 * Parse "year-month-day(-hour(:minute))" with a 1-based month.
 * @returns {{year:number, month:number, day:number, hour:number, minute:number}|null}
 */
export function parseDateSpec(spec) {
  const m = String(spec ?? "").trim().match(/^(-?\d+)-(\d{1,3})-(\d{1,3})(?:[-T\s](\d{1,3})(?::(\d{1,3}))?)?$/);
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]) - 1,
    day: Number(m[3]),
    hour: m[4] !== undefined ? Number(m[4]) : 0,
    minute: m[5] !== undefined ? Number(m[5]) : 0,
  };
}

/** Is a parsed date valid for the engine's calendar? */
export function validDate(engine, d) {
  if (!d) return false;
  if (d.month < 0 || d.month >= engine.config.months.length) return false;
  if (d.day < 1 || d.day > engine.daysInMonth(d.year, d.month)) return false;
  if (d.hour < 0 || d.hour >= engine.hoursPerDay) return false;
  if (d.minute < 0 || d.minute >= engine.config.time.minutesPerHour) return false;
  return true;
}

/** "in 3 days, 4 hours" / "2 days ago" / "now" */
export function relativeText(engine, diff) {
  const round = engine.secondsPerMinute;
  if (Math.abs(diff) < round) return loc("MULTICLOCK.Enricher.Now");
  // Drop seconds from long spans so the text doesn't flicker on every tick
  const rounded = Math.abs(diff) >= engine.secondsPerHour ? Math.round(diff / round) * round : diff;
  const duration = engine.formatDuration(rounded, { maxTerms: 2 });
  return diff > 0 ? fmt("MULTICLOCK.Enricher.In", { duration }) : fmt("MULTICLOCK.Enricher.Ago", { duration });
}

/** Update one enricher span from its data attributes */
function refreshElement(el) {
  if (!API) return;
  const kind = el.dataset.mcKind;
  const ref = el.dataset.clockRef ?? "";
  const clockId = API.store.ready ? resolveClockRef(API, ref) : null;
  const clock = clockId ? API.store.get(clockId) : null;
  el.classList.remove("mc-enricher-broken", "mc-enricher-hidden");

  if (!clock || !API.store.engine(clockId)) {
    if (API.store.ready) {
      el.classList.add("mc-enricher-broken");
      el.textContent = fmt("MULTICLOCK.Enricher.Unknown", { ref });
    } else {
      el.textContent = "…";
    }
    el.removeAttribute("data-tooltip");
    el.style.removeProperty("--mc-color");
    return;
  }
  el.style.setProperty("--mc-color", clock.color);
  if (!canSee(clock)) {
    el.classList.add("mc-enricher-hidden");
    el.textContent = loc("MULTICLOCK.Enricher.Hidden");
    el.removeAttribute("data-tooltip");
    return;
  }

  const engine = API.store.engine(clockId);
  const now = API.store.getTime(clockId);
  if (kind === "until") {
    const date = parseDateSpec(el.dataset.target);
    if (!validDate(engine, date)) {
      el.classList.add("mc-enricher-broken");
      el.textContent = fmt("MULTICLOCK.Enricher.BadDate", { date: el.dataset.target ?? "" });
      el.removeAttribute("data-tooltip");
      return;
    }
    const target = engine.componentsToTime(date);
    const text = relativeText(engine, target - now);
    const label = el.dataset.label;
    el.textContent = label ? `${label} ${text}` : text;
    el.dataset.tooltip = tooltipFor(clockId, target);
    return;
  }
  el.textContent = formatValue(clockId, el.dataset.format) || "—";
  el.dataset.tooltip = tooltipFor(clockId, now);
}

/** Refresh all enricher spans in a root (default: the main document and open pop-outs) */
export function refreshEnrichers(root = null) {
  if (!API) return;
  const roots = root ? [root] : documentsToScan();
  for (const r of roots) {
    const els = [...(r.querySelectorAll?.(".mc-enricher") ?? [])];
    if (r.matches?.(".mc-enricher")) els.push(r);
    for (const el of els) {
      try {
        refreshElement(el);
      } catch (err) {
        console.error(`${MODULE_ID} | enricher refresh failed`, err);
      }
    }
  }
}

/** The main document plus documents of popped-out application windows */
function documentsToScan() {
  const docs = new Set([document]);
  try {
    for (const app of foundry.applications.instances?.values?.() ?? []) {
      const doc = app.element?.ownerDocument;
      if (doc) docs.add(doc);
    }
  } catch { /* ignore */ }
  return [...docs];
}

let refreshQueued = false;
function queueRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  requestAnimationFrame(() => {
    refreshQueued = false;
    refreshEnrichers();
  });
}

function makeSpan(kind, ref) {
  const span = document.createElement("span");
  span.classList.add("mc-enricher");
  span.dataset.mcKind = kind;
  span.dataset.clockRef = ref;
  return span;
}

/** @param {object} api */
export function installEnrichers(api) {
  API = api;
  CONFIG.TextEditor ??= {};
  CONFIG.TextEditor.enrichers ??= [];

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE_ID}-date`,
    // {format} may contain {tokens}: one level of nested braces is allowed
    pattern: /@MultiClock\[([^\]|]+)\](?:\{((?:[^{}]|\{\w+\})*)\})?/gi,
    enricher: async (match) => {
      const ref = match[1].trim();
      const format = (match[2] ?? "").trim();
      const span = makeSpan("date", ref);
      if (format) {
        const lower = format.toLowerCase();
        span.dataset.format = NAMED_FORMATS.includes(lower) ? lower : format;
      }
      refreshElement(span);
      return span;
    },
    onRender: element => refreshEnrichers(element),
  });

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE_ID}-until`,
    pattern: /@MultiClockUntil\[([^\]|]+)\|([^\]]+)\](?:\{([^}]*)\})?/gi,
    enricher: async (match) => {
      const span = makeSpan("until", match[1].trim());
      span.dataset.target = match[2].trim();
      const label = (match[3] ?? "").trim();
      if (label) span.dataset.label = label;
      refreshElement(span);
      return span;
    },
    onRender: element => refreshEnrichers(element),
  });

  Hooks.on(api.HOOKS.TIME_CHANGED, queueRefresh);
  Hooks.on(api.HOOKS.CLOCKS_CHANGED, queueRefresh);
  Hooks.on(api.HOOKS.READY, queueRefresh);
  Hooks.on("canvasReady", queueRefresh);
}
