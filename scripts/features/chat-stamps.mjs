/**
 * Chat timestamps and chat commands.
 *
 * Stamps: with the "chat timestamps" setting on, every chat message created by this client is stamped with
 * the speaker's clock and that clock's time (flags[MODULE_ID].stamp = {clockId, time}). Rendered messages
 * show a small line under the header: clock color dot + short date + time (tooltip: full date + clock name).
 * Stamps are shown whenever the viewer can see the stamped clock (GM, or the clock is in visibleClockIds()),
 * also in single-clock worlds: the in-world date of each message is useful on its own.
 *
 * Commands:
 *   /clock, /time                       list visible clocks (whispered to yourself)
 *   /clock advance <n><unit> [clock]    e.g. "/clock advance 8h Party B", "/clock advance -10m"
 *   /clock dawn|noon|dusk|midnight [clock]
 *   /clock set <year>-<month>-<day> [hh:mm] [clock]   month is 1-based
 *   /clock help
 * [clock] is a clock name (case-insensitive, unique prefixes allowed), an id, "scene" or "default"; omitted =
 * the current scene's clock for GMs, the most relevant clock for players.
 */
import { MODULE_ID, SETTINGS, FLAGS, TIME_OF_DAY } from "../constants.mjs";
import { escapeHtml, timeConvention, resolveClockRef, parseDateSpec, validDate } from "./enrichers.mjs";
import { cssColor } from "./announcements.mjs";

/** @type {object|null} */
let API = null;

const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

function stampsEnabled() {
  try {
    return !!game.settings.get(MODULE_ID, SETTINGS.CHAT_TIMESTAMPS);
  } catch {
    return false;
  }
}

/** Messages this module posts itself (announcements, reminders, command output) are not stamped */
function isOwnMessage(flags) {
  const f = flags?.[MODULE_ID];
  return !!(f && (f.announcement || f.event || f.command));
}

/* -------------------------------------------- */
/*  Stamping                                    */
/* -------------------------------------------- */

function onPreCreate(message, data, _options, userId) {
  if (userId !== game.user.id || !stampsEnabled() || !API.store.ready || !API.store.size) return;
  if (isOwnMessage(message.flags) || isOwnMessage(data?.flags)) return;
  if (message.flags?.[MODULE_ID]?.[FLAGS.STAMP]) return;
  const clockId = API.resolver.forChatMessage(message);
  if (!clockId || !API.store.has(clockId)) return;
  const time = API.store.getTime(clockId);
  message.updateSource({ [`flags.${MODULE_ID}.${FLAGS.STAMP}`]: { clockId, time } });
}

/** Can the current user see stamps of this clock? */
let visibleCache = { at: 0, ids: [] };
function canSeeClock(clockId) {
  if (game.user.isGM) return API.store.has(clockId);
  // visibleClockIds walks all actors: cache it briefly, the chat log renders many messages at once
  const now = Date.now();
  if (now - visibleCache.at > 1000) visibleCache = { at: now, ids: API.visibleClockIds(game.user) };
  return visibleCache.ids.includes(clockId);
}

/** Add (or replace) the stamp line of a rendered message */
function decorate(message, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || !message) return;
  root.querySelectorAll(":scope .mc-chat-stamp").forEach(el => el.remove());
  if (!stampsEnabled() || !API.store.ready) return;
  const stamp = message.flags?.[MODULE_ID]?.[FLAGS.STAMP];
  if (!stamp || !Number.isFinite(Number(stamp.time))) return;
  const clock = API.store.get(stamp.clockId);
  const engine = API.store.engine(stamp.clockId);
  if (!clock || !engine || !canSeeClock(clock.id)) return;

  const time = Number(stamp.time);
  const convention = timeConvention();
  const short = engine.formatShortDate(time, { convention });
  const clockText = engine.formatTime(time, { convention, seconds: false });

  const line = document.createElement("div");
  line.className = "mc-chat-stamp";
  line.style.setProperty("--mc-color", cssColor(clock.color));
  line.dataset.tooltip = fmt("MULTICLOCK.Chat.StampTooltip", {
    clock: escapeHtml(clock.name),
    date: escapeHtml(engine.formatDate(time, { convention })),
    time: escapeHtml(clockText),
  });
  const dot = document.createElement("span");
  dot.className = "mc-dot";
  const text = document.createElement("span");
  text.className = "mc-chat-stamp-text";
  text.textContent = `${short} · ${clockText}`;
  line.append(dot, text);

  const header = root.querySelector(".message-header");
  if (header) header.after(line);
  else root.prepend(line);
}

/** Re-decorate every rendered message (chat log, pop-out, notifications) */
function redecorateAll() {
  for (const el of document.querySelectorAll(".chat-message[data-message-id]")) {
    const message = game.messages?.get(el.dataset.messageId);
    if (message) decorate(message, el);
  }
}

let clockSig = "";
let redecorateTimer = null;
function onClocksChanged() {
  // Only names, colors, visibility and calendars matter for stamps (not the time ticking)
  const sig = JSON.stringify(API.store.clocks.map(c => [c.id, c.name, c.color, c.hidden, c.calendar?.format]));
  if (sig === clockSig) return;
  clockSig = sig;
  visibleCache.at = 0;
  clearTimeout(redecorateTimer);
  redecorateTimer = setTimeout(redecorateAll, 250);
}

/* -------------------------------------------- */
/*  Commands                                    */
/* -------------------------------------------- */

const UNITS = {
  rounds: ["r", "rd", "rds", "rnd", "rnds", "round", "rounds"],
  seconds: ["s", "sec", "secs", "second", "seconds"],
  minutes: ["m", "min", "mins", "minute", "minutes"],
  hours: ["h", "hr", "hrs", "hour", "hours"],
  days: ["d", "day", "days"],
  weeks: ["w", "wk", "wks", "week", "weeks"],
  months: ["mo", "mon", "month", "months"],
  years: ["y", "yr", "yrs", "year", "years"],
};

function unitFor(text) {
  const t = String(text ?? "").toLowerCase();
  return Object.keys(UNITS).find(u => UNITS[u].includes(t)) ?? null;
}

/** Whisper an HTML card to the current user */
function reply(html, { color } = {}) {
  const style = color ? ` style="--mc-color: ${cssColor(color)}"` : "";
  return ChatMessage.implementation.create({
    content: `<div class="mc-chat-card mc-command-card"${style}>${html}</div>`,
    speaker: { alias: loc("MULTICLOCK.Chat.Speaker") },
    whisper: [game.user.id],
    flags: { [MODULE_ID]: { command: true } },
  });
}

function replyError(text) {
  return reply(`<p class="mc-card-error"><i class="fa-solid fa-circle-exclamation" inert></i> ${escapeHtml(text)}</p>`);
}

function helpHtml() {
  const rows = [
    ["/clock", loc("MULTICLOCK.Chat.Help.List")],
    ["/clock advance 8h [clock]", loc("MULTICLOCK.Chat.Help.Advance")],
    ["/clock dawn | noon | dusk | midnight [clock]", loc("MULTICLOCK.Chat.Help.TimeOfDay")],
    ["/clock set 4725-3-12 [09:30] [clock]", loc("MULTICLOCK.Chat.Help.Set")],
  ];
  return `
    <header class="mc-card-header"><i class="fa-solid fa-circle-question" inert></i><span class="mc-card-title">${escapeHtml(loc("MULTICLOCK.Chat.Help.Title"))}</span></header>
    <dl class="mc-card-help">${rows.map(([cmd, text]) => `<dt><code>${escapeHtml(cmd)}</code></dt><dd>${escapeHtml(text)}</dd>`).join("")}</dl>
    <p class="mc-card-hint">${escapeHtml(loc("MULTICLOCK.Chat.Help.Units"))}</p>
    <p class="mc-card-hint">${escapeHtml(loc("MULTICLOCK.Chat.Help.ClockRef"))}</p>`;
}

function listHtml() {
  const ids = API.visibleClockIds(game.user);
  if (!ids.length) return `<p>${escapeHtml(loc("MULTICLOCK.Chat.NoClocks"))}</p>`;
  const convention = timeConvention();
  const items = ids.map(id => {
    const snap = API.store.snapshot(id, { convention });
    if (!snap) return "";
    return `<li style="--mc-color: ${cssColor(snap.color)}">
        <span class="mc-dot"></span>
        <div class="mc-card-clock">
          <strong>${escapeHtml(snap.name)}</strong>${snap.hidden ? ` <i class="fa-solid fa-eye-slash" inert></i>` : ""}
          <span class="mc-card-date">${escapeHtml(snap.date)}</span>
          <span class="mc-card-time">${escapeHtml(snap.clockShort)}</span>
        </div>
      </li>`;
  }).join("");
  return `
    <header class="mc-card-header"><i class="fa-solid fa-clock" inert></i><span class="mc-card-title">${escapeHtml(loc("MULTICLOCK.Chat.ListTitle"))}</span></header>
    <ul class="mc-card-clocks">${items}</ul>`;
}

/** Resolve the optional [clock] argument for the current user */
function clockFromArg(arg) {
  const ids = API.visibleClockIds(game.user);
  const text = String(arg ?? "").trim();
  if (!text) {
    const id = game.user.isGM
      ? (canvas?.scene ? API.resolver.forScene(canvas.scene) : API.store.defaultId)
      : API.primaryClockId(game.user);
    return ids.includes(id) ? id : null;
  }
  return resolveClockRef(API, text, { allowPrefix: true, ids });
}

function notifyResult(clockId) {
  const snap = API.store.snapshot(clockId, { convention: timeConvention() });
  if (snap) ui.notifications.info(fmt("MULTICLOCK.Chat.Done", { clock: snap.name, date: snap.date, time: snap.clockShort }));
}

/** Run a time change after permission checks */
async function runChange(clockArg, fn) {
  const clockId = clockFromArg(clockArg);
  if (!clockId) {
    const name = String(clockArg ?? "").trim();
    return replyError(name ? fmt("MULTICLOCK.Chat.UnknownClock", { name }) : loc("MULTICLOCK.Chat.NoClocks"));
  }
  if (!API.canAdvance(clockId, game.user)) return replyError(loc("MULTICLOCK.Error.NoPermission"));
  const result = await fn(clockId, API.store.engine(clockId));
  // Players' requests are routed to the GM; a null result means the request was refused or failed
  if (result === null || result === undefined) return null;
  notifyResult(clockId);
  return result;
}

function cmdAdvance(args) {
  const m = args.match(/^([+-]?\d+(?:\.\d+)?)\s*([a-z]+)\b\s*(.*)$/i);
  if (!m) return replyError(fmt("MULTICLOCK.Chat.BadAmount", { text: args }));
  const amount = Number(m[1]);
  const unit = unitFor(m[2]);
  if (!unit || !Number.isFinite(amount) || amount === 0) return replyError(fmt("MULTICLOCK.Chat.BadAmount", { text: args }));
  const value = ["months", "years"].includes(unit) ? Math.trunc(amount) : amount;
  if (!value) return replyError(fmt("MULTICLOCK.Chat.BadAmount", { text: args }));
  return runChange(m[3], id => API.advance(id, { [unit]: value }, { reason: "command" }));
}

function cmdTimeOfDay(anchor, args) {
  return runChange(args, id => API.toTimeOfDay(id, anchor, "advance", { reason: "command" }));
}

function cmdSet(args) {
  const m = args.match(/^(-?\d+-\d{1,3}-\d{1,3})(?:\s+(\d{1,3}):(\d{1,3})(?::(\d{1,3}))?)?\s*(.*)$/);
  if (!m) return replyError(fmt("MULTICLOCK.Chat.BadDate", { text: args }));
  return runChange(m[5], (id, engine) => {
    const date = parseDateSpec(m[1]);
    const current = engine.timeToComponents(API.store.getTime(id));
    // Without an explicit time, keep the current time of day
    if (m[2] !== undefined) {
      date.hour = Number(m[2]);
      date.minute = Number(m[3]);
      date.second = m[4] !== undefined ? Number(m[4]) : 0;
    } else {
      date.hour = current.hour;
      date.minute = current.minute;
      date.second = current.second;
    }
    if (!validDate(engine, date) || date.second < 0 || date.second >= engine.secondsPerMinute) {
      replyError(fmt("MULTICLOCK.Chat.BadDate", { text: args }));
      return null;
    }
    return API.setTime(id, date, { reason: "command" });
  });
}

function handleCommand(rest) {
  const [sub = "", ...more] = rest.trim().split(/\s+/);
  const args = more.join(" ");
  const key = sub.toLowerCase();
  if (!key || key === "list") return reply(listHtml());
  if (key === "help" || key === "?") return reply(helpHtml());
  if (!API.store.size) return replyError(loc("MULTICLOCK.Chat.NoClocks"));
  if (key === "advance" || key === "adv" || key === "+") return cmdAdvance(args);
  if (TIME_OF_DAY.includes(key)) return cmdTimeOfDay(key, args);
  if (key === "set") return cmdSet(args);
  return reply(`<p class="mc-card-error">${escapeHtml(fmt("MULTICLOCK.Chat.UnknownCommand", { command: sub }))}</p>${helpHtml()}`);
}

function onChatMessage(_chatLog, message) {
  const m = String(message ?? "").match(/^\/(clock|time)(?:\s+(.*))?$/is);
  if (!m) return;
  if (!API.store.ready) return false;
  Promise.resolve()
    .then(() => handleCommand(m[2] ?? ""))
    .catch(err => {
      console.error(`${MODULE_ID} | chat command failed`, err);
      ui.notifications.error(err?.message ?? String(err));
    });
  return false;
}

/* -------------------------------------------- */
/*  Install                                     */
/* -------------------------------------------- */

/** @param {object} api */
export function installChatStamps(api) {
  API = api;
  Hooks.on("preCreateChatMessage", onPreCreate);
  Hooks.on("renderChatMessageHTML", (message, html) => {
    try {
      decorate(message, html);
    } catch (err) {
      console.error(`${MODULE_ID} | chat stamp failed`, err);
    }
  });
  Hooks.on("chatMessage", onChatMessage);
  Hooks.on(api.HOOKS.READY, () => {
    clockSig = JSON.stringify(api.store.clocks.map(c => [c.id, c.name, c.color, c.hidden, c.calendar?.format]));
    redecorateAll();
  });
  Hooks.on(api.HOOKS.CLOCKS_CHANGED, onClocksChanged);
}
