/**
 * PF2e system integration:
 *  - Optionally take over from the PF2e World Clock (hide its scene-control button, stop its darkness sync)
 *  - Seed the first clock from the PF2e World Clock's current date and theme so nothing visibly jumps
 *  - Refresh PF2e effect expiry when a non-linked clock changes
 */
import { MODULE_ID, SETTINGS, HOOKS } from "../constants.mjs";
import { PF2E_THEME_PRESETS, getPreset } from "../calendar/presets.mjs";
import { CalendarEngine } from "../calendar/engine.mjs";
import { refreshClockActors } from "./effects.mjs";
import { syncEnabled } from "../features/darkness.mjs";

/** The PF2e/SF2e system world clock app, if any */
export function systemWorldClock() {
  return game.pf2e?.worldClock ?? game.sf2e?.worldClock ?? null;
}

/** Id of the PF2e-family system ("pf2e" or "sf2e") or null */
export function systemId() {
  return ["pf2e", "sf2e"].includes(game.system?.id) ? game.system.id : null;
}

export function takeOverEnabled() {
  return !!systemId() && !!game.settings.get(MODULE_ID, SETTINGS.TAKE_OVER_PF2E);
}

export function installPf2eIntegration(api) {
  // Hide the system clock button when taking over
  Hooks.on("getSceneControlButtons", controls => {
    if (!takeOverEnabled()) return;
    const tool = controls?.tokens?.tools?.worldClock;
    if (tool) tool.visible = false;
  });

  Hooks.once("ready", () => {
    // PF2e hides/locks its manual darkness controls on scenes it believes are synced to its clock.
    // When taking over, answer with this module's per-scene sync decision instead.
    const sceneProto = CONFIG.Scene?.documentClass?.prototype;
    let owner = sceneProto;
    while (owner && !Object.hasOwn(owner, "darknessSyncedToTime")) owner = Object.getPrototypeOf(owner);
    const desc = owner ? Object.getOwnPropertyDescriptor(owner, "darknessSyncedToTime") : null;
    if (desc?.get && !desc.get.__multiclock) {
      const original = desc.get;
      const get = function () { return takeOverEnabled() ? syncEnabled(this) : original.call(this); };
      get.__multiclock = true;
      Object.defineProperty(owner, "darknessSyncedToTime", { ...desc, get });
    }

    const clock = systemWorldClock();
    if (clock && typeof clock.syncDarkness === "function" && !clock.syncDarkness.__multiclock) {
      const original = clock.syncDarkness.bind(clock);
      const wrapped = async (...args) => {
        if (takeOverEnabled()) return; // our darkness sync drives scenes now
        return original(...args);
      };
      wrapped.__multiclock = true;
      clock.syncDarkness = wrapped;
    }
  });

  // Non-linked clocks don't touch core world time, so PF2e never hears about them: refresh ourselves.
  Hooks.on(HOOKS.TIME_CHANGED, (clockId, _time, _delta, options = {}) => {
    const clock = api.store.get(clockId);
    if (!clock) return;
    // When core world time moved, PF2e's own updateWorldTime hook already refreshes effects.
    if (options.source === "worldTime") return;
    refreshClockActors(clockId, api);
  });
}

/**
 * Seed data for the first clock, mirroring the PF2e World Clock's theme and current date.
 * @returns {{name: string, calendar: object, time: number, linked: boolean} | null}
 */
export function seedFromSystemClock() {
  const sys = systemId();
  let theme = "AR";
  let isoCreated = null;
  if (sys) {
    try {
      const s = game.settings.get(sys, "worldClock");
      theme = s?.dateTheme ?? theme;
      isoCreated = s?.worldCreatedOn ?? null;
    } catch { /* older/newer setting layout */ }
    if (sys === "sf2e" && !PF2E_THEME_PRESETS[theme]) theme = "AG";
  }
  const presetId = PF2E_THEME_PRESETS[theme] ?? "golarion-ar";
  const { calendar, defaultDate } = getPreset(presetId);
  const engine = new CalendarEngine(calendar);

  // Reproduce the system clock: worldCreatedOn (UTC) + world time, Gregorian, shifted by the theme's year offset
  let time = engine.componentsToTime(defaultDate);
  const created = isoCreated ? Date.parse(isoCreated) : NaN;
  if (Number.isFinite(created)) {
    const now = new Date(created + (game.time.worldTime * 1000));
    const sysConfig = (sys === "sf2e" ? globalThis.CONFIG?.SF2E : globalThis.CONFIG?.PF2E)?.worldClock?.[theme];
    const yearOffset = Number.isFinite(sysConfig?.yearOffset)
      ? sysConfig.yearOffset
      : ({ AR: 2700, IC: 5200, AG: -1700, AD: -95, CE: 0 }[theme] ?? 0);
    time = engine.componentsToTime({
      year: now.getUTCFullYear() + yearOffset,
      month: now.getUTCMonth(),
      day: now.getUTCDate(),
      hour: now.getUTCHours(),
      minute: now.getUTCMinutes(),
      second: now.getUTCSeconds(),
    });
  }
  return { name: calendar.name, calendar, time, linked: true };
}
