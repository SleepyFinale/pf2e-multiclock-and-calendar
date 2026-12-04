/**
 * PF2e Multi-Clock & Calendar — entry point.
 */
import { MODULE_ID, HOOKS, SETTINGS, DATA_VERSION } from "./constants.mjs";
import { createApi } from "./api.mjs";
import { registerSettings } from "./settings.mjs";
import { registerHelpers } from "./helpers/handlebars.mjs";

import { installEffectTime, collectTimedActors, shiftActorEffects } from "./integrations/effects.mjs";
import { installCombatTime, registerCombatQuery } from "./integrations/combat.mjs";
import { installPf2eIntegration, seedFromSystemClock, systemId } from "./integrations/pf2e.mjs";
import { installAssignment } from "./integrations/assignment.mjs";

import { registerHud } from "./apps/clock-hud.mjs";
import { registerSetDate } from "./apps/set-date.mjs";
import { registerCalendarView } from "./apps/calendar-view.mjs";
import { ClockManager, registerManager } from "./apps/clock-manager.mjs";
import { registerEditor } from "./apps/calendar-editor.mjs";
import { registerAssignDialog } from "./apps/assign-dialog.mjs";
import { registerAssignments } from "./apps/assignments.mjs";

import { installDarkness } from "./features/darkness.mjs";
import { installAnnouncements } from "./features/announcements.mjs";
import { installEvents } from "./features/events.mjs";
import { installEnrichers } from "./features/enrichers.mjs";
import { installChatStamps } from "./features/chat-stamps.mjs";
import { installRealtime } from "./features/realtime.mjs";

let api;

Hooks.once("init", () => {
  api = createApi();
  game.modules.get(MODULE_ID).api = api;
  globalThis.MultiClock = api;

  api.store.registerSettings();
  registerSettings({ ManagerApp: ClockManager });
  api.store.registerQueries();
  registerCombatQuery(api);
  registerHelpers();

  // Apps (each fills api.apps.*)
  registerHud(api);
  registerSetDate(api);
  registerCalendarView(api);
  registerManager(api);
  registerEditor(api);
  registerAssignDialog(api);
  registerAssignments(api);

  // Integrations & features (register their hooks)
  installPf2eIntegration(api);
  installCombatTime(api);
  installAssignment(api);
  installDarkness(api);
  installAnnouncements(api);
  installEvents(api);
  installEnrichers(api);
  installChatStamps(api);
  installRealtime(api);
});

Hooks.once("ready", async () => {
  api.store.initialize();
  installEffectTime(api);

  if (game.user.isActiveGM) {
    try {
      await firstRunSetup();
    } catch (err) {
      console.error(`${MODULE_ID} | first-run setup failed`, err);
    }
  }

  Hooks.callAll(HOOKS.READY, api);
  console.log(`${MODULE_ID} | ready with ${api.store.size} clock(s)`);
});

/** Create the first clock from the PF2e World Clock so existing worlds don't jump in time. */
async function firstRunSetup() {
  const version = game.settings.get(MODULE_ID, SETTINGS.DATA_VERSION);
  if (api.store.size === 0) {
    const seed = seedFromSystemClock();
    // Existing effects were stamped in core world time; the seeded clock counts seconds from its own
    // calendar epoch. Shift them into clock time *before* the clock exists so none appear expired.
    const shift = seed.time - game.time.worldTime;
    if (shift) {
      for (const actor of collectTimedActors()) await shiftActorEffects(actor, shift);
    }
    // Keep PF2e's darkness-sync choice now that this module takes over darkness
    const sys = systemId();
    if (sys) {
      try {
        if (game.settings.get(sys, "worldClock")?.syncDarkness) await game.settings.set(MODULE_ID, SETTINGS.DARKNESS_SYNC_DEFAULT, true);
      } catch { /* setting layout differs */ }
    }
    const clock = await api.store.create(seed);
    await api.store.setDefault(clock.id);
    ui.notifications.info(game.i18n.format("MULTICLOCK.Notify.FirstClock", { name: clock.name }));
  }
  if (version < DATA_VERSION) {
    await game.settings.set(MODULE_ID, SETTINGS.DATA_VERSION, DATA_VERSION);
  }
}
