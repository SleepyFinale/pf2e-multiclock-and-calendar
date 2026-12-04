/**
 * Chat announcements when a clock's time changes ("Party B — 8 hours pass").
 *
 * Per clock: `announce` ("none" | "gm" | "all") and `announceThreshold` (seconds). Changes caused by combat
 * rounds or real-time ticks are never announced. Bursts of changes (button mashing) within ~1.5 s are
 * coalesced into a single card. Only the active GM posts.
 */
import { MODULE_ID } from "../constants.mjs";
import { escapeHtml, timeConvention } from "./enrichers.mjs";

/** @type {object|null} */
let API = null;

const COALESCE_MS = 1500;
const IGNORED_REASONS = ["combat", "realtime", "calendar"];

/** clockId → {from, delta, to, timer} */
const bursts = new Map();

/** Ids of all GM users (whisper recipients) */
export function gmUserIds() {
  return game.users.filter(u => u.isGM).map(u => u.id);
}

function onTimeChanged(clockId, time, delta, options = {}) {
  if (!game.user.isActiveGM) return;
  if (IGNORED_REASONS.includes(options?.reason)) return;
  const clock = API.store.get(clockId);
  if (!clock || clock.announce === "none") return;
  delta = Number(delta) || 0;
  if (!delta) return;
  // Core world time moved by a combat round on the linked clock (the server doesn't tell us why)
  if ((options?.reason === "worldTime" || options?.source === "worldTime") && clock.linked && Math.abs(delta) <= 60
    && game.combats?.some(c => c.started && API.resolver.forCombat(c) === clockId)) return;
  const entry = bursts.get(clockId) ?? { from: time - delta, delta: 0, to: time, timer: null };
  entry.delta += delta;
  entry.to = time;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    bursts.delete(clockId);
    flush(clockId, entry).catch(err => console.error(`${MODULE_ID} | announcement failed`, err));
  }, COALESCE_MS);
  bursts.set(clockId, entry);
}

/** Build the extra lines (dawn/dusk, new day, season, year) for a change from → to */
function transitionLines(engine, from, to, delta) {
  const lines = [];
  const a = engine.timeToComponents(from);
  const b = engine.timeToComponents(to);
  const wasDay = engine.isDaytime(from);
  const isDay = engine.isDaytime(to);
  if (!wasDay && isDay) lines.push({ icon: "fa-solid fa-sun", text: game.i18n.localize("MULTICLOCK.Announce.Dawn") });
  else if (wasDay && !isDay) lines.push({ icon: "fa-solid fa-moon", text: game.i18n.localize("MULTICLOCK.Announce.Dusk") });
  if (delta > 0) {
    if (b.year !== a.year) {
      const { year, era } = engine.formatYear(b.year);
      lines.push({ icon: "fa-solid fa-star", text: game.i18n.format("MULTICLOCK.Announce.NewYear", { year: `${year} ${era}`.trim() }) });
    } else if (b.totalDays !== a.totalDays) {
      lines.push({ icon: "fa-solid fa-calendar-day", text: game.i18n.localize("MULTICLOCK.Announce.NewDay") });
    }
  }
  if (b.season >= 0 && b.season !== a.season) {
    const season = engine.config.seasons[b.season];
    if (season?.name) {
      lines.push({ icon: season.icon || "fa-solid fa-leaf", text: game.i18n.format("MULTICLOCK.Announce.Season", { season: season.name }) });
    }
  }
  return lines;
}

/** Sanitize a Font Awesome class string */
function iconClass(icon) {
  return String(icon ?? "").replace(/[^a-z0-9\s-]/gi, "").trim() || "fa-solid fa-clock";
}

/** CSS-safe color for the inline --mc-color property */
export function cssColor(color) {
  return String(color ?? "").replace(/[^#a-zA-Z0-9(),.%\s-]/g, "");
}

async function flush(clockId, { from, delta, to }) {
  const clock = API.store.get(clockId);
  const engine = API.store.engine(clockId);
  if (!clock || !engine || clock.announce === "none") return;
  if (!delta || Math.abs(delta) < Math.max(1, clock.announceThreshold)) return;

  const convention = timeConvention();
  const duration = engine.formatDuration(Math.abs(delta));
  const headline = delta > 0
    ? game.i18n.format("MULTICLOCK.Announce.Passes", { duration })
    : game.i18n.format("MULTICLOCK.Announce.Rewinds", { duration });
  const date = engine.formatDate(to, { convention });
  const time = engine.formatTime(to, { convention, seconds: false });
  const lines = transitionLines(engine, from, to, delta);
  const gmOnly = clock.announce === "gm" || clock.hidden;

  const content = `
    <div class="mc-chat-card mc-announcement" style="--mc-color: ${cssColor(clock.color)}">
      <header class="mc-card-header">
        <i class="${iconClass(clock.icon)}" inert></i>
        <span class="mc-card-title">${escapeHtml(clock.name)}</span>
        ${gmOnly ? `<i class="fa-solid fa-eye-slash mc-card-gm" data-tooltip="${escapeHtml(game.i18n.localize("MULTICLOCK.Announce.GMOnly"))}"></i>` : ""}
      </header>
      <p class="mc-card-headline"><i class="fa-solid ${delta > 0 ? "fa-forward" : "fa-backward"}" inert></i> ${escapeHtml(headline)}</p>
      <p class="mc-card-when">
        <span class="mc-card-date">${escapeHtml(date)}</span>
        <span class="mc-card-time">${escapeHtml(time)}</span>
      </p>
      ${lines.length ? `<ul class="mc-card-lines">${lines.map(l => `<li><i class="${iconClass(l.icon)}" inert></i> ${escapeHtml(l.text)}</li>`).join("")}</ul>` : ""}
    </div>`;

  const data = {
    content,
    speaker: { alias: clock.name },
    flags: { [MODULE_ID]: { announcement: true, clockId } },
  };
  if (gmOnly) data.whisper = gmUserIds();
  await ChatMessage.implementation.create(data);
}

/** @param {object} api */
export function installAnnouncements(api) {
  API = api;
  Hooks.on(api.HOOKS.TIME_CHANGED, onTimeChanged);
}
