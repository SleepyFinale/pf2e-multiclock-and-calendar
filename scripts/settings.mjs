/**
 * User-facing module settings (the hidden clock storage lives in data/store.mjs).
 */
import { MODULE_ID, SETTINGS } from "./constants.mjs";

const rerenderControls = () => ui.controls?.render?.({ reset: true });
const rerenderHud = () => game.modules.get(MODULE_ID)?.api?.apps?.renderHud?.();

export function registerSettings({ ManagerApp } = {}) {
  const reg = (key, data) => game.settings.register(MODULE_ID, key, data);

  if (ManagerApp) {
    game.settings.registerMenu(MODULE_ID, "manager", {
      name: "MULTICLOCK.Settings.Manager.Name",
      label: "MULTICLOCK.Settings.Manager.Label",
      hint: "MULTICLOCK.Settings.Manager.Hint",
      icon: "fa-solid fa-calendar-days",
      type: ManagerApp,
      restricted: true,
    });
  }

  reg(SETTINGS.PLAYERS_CAN_VIEW, {
    name: "MULTICLOCK.Settings.PlayersCanView.Name",
    hint: "MULTICLOCK.Settings.PlayersCanView.Hint",
    scope: "world", config: true, type: Boolean, default: true,
    onChange: () => { rerenderControls(); rerenderHud(); },
  });
  reg(SETTINGS.PLAYERS_SEE_ALL, {
    name: "MULTICLOCK.Settings.PlayersSeeAll.Name",
    hint: "MULTICLOCK.Settings.PlayersSeeAll.Hint",
    scope: "world", config: true, type: Boolean, default: false,
    onChange: rerenderHud,
  });
  reg(SETTINGS.PLAYERS_CAN_ADVANCE, {
    name: "MULTICLOCK.Settings.PlayersCanAdvance.Name",
    hint: "MULTICLOCK.Settings.PlayersCanAdvance.Hint",
    scope: "world", config: true, type: Boolean, default: false,
    onChange: rerenderHud,
  });
  reg(SETTINGS.TAKE_OVER_PF2E, {
    name: "MULTICLOCK.Settings.TakeOver.Name",
    hint: "MULTICLOCK.Settings.TakeOver.Hint",
    scope: "world", config: ["pf2e", "sf2e"].includes(game.system?.id), type: Boolean, default: true,
    onChange: rerenderControls,
  });
  reg(SETTINGS.DARKNESS_SYNC_DEFAULT, {
    name: "MULTICLOCK.Settings.DarknessDefault.Name",
    hint: "MULTICLOCK.Settings.DarknessDefault.Hint",
    scope: "world", config: true, type: Boolean, default: false,
  });
  reg(SETTINGS.SCENE_ENFORCE_DEFAULT, {
    name: "MULTICLOCK.Settings.EnforceDefault.Name",
    hint: "MULTICLOCK.Settings.EnforceDefault.Hint",
    scope: "world", config: true, type: Boolean, default: true,
  });
  reg(SETTINGS.CHAT_TIMESTAMPS, {
    name: "MULTICLOCK.Settings.ChatTimestamps.Name",
    hint: "MULTICLOCK.Settings.ChatTimestamps.Hint",
    scope: "world", config: true, type: Boolean, default: true,
  });
  reg(SETTINGS.REALTIME_INTERVAL, {
    name: "MULTICLOCK.Settings.RealtimeInterval.Name",
    hint: "MULTICLOCK.Settings.RealtimeInterval.Hint",
    scope: "world", config: true, type: Number, default: 10,
    range: { min: 1, max: 60, step: 1 },
  });
  reg(SETTINGS.TIME_CONVENTION, {
    name: "MULTICLOCK.Settings.TimeConvention.Name",
    hint: "MULTICLOCK.Settings.TimeConvention.Hint",
    scope: "client", config: true, type: Number, default: 24,
    choices: { 24: "MULTICLOCK.Settings.TimeConvention.24", 12: "MULTICLOCK.Settings.TimeConvention.12" },
    onChange: rerenderHud,
  });
  reg(SETTINGS.HUD_AUTO_OPEN, {
    name: "MULTICLOCK.Settings.HudAutoOpen.Name",
    hint: "MULTICLOCK.Settings.HudAutoOpen.Hint",
    scope: "client", config: true, type: Boolean, default: true,
  });
  reg(SETTINGS.HUD_COMPACT, {
    name: "MULTICLOCK.Settings.HudCompact.Name",
    hint: "MULTICLOCK.Settings.HudCompact.Hint",
    scope: "client", config: true, type: Boolean, default: false,
    onChange: rerenderHud,
  });
  reg(SETTINGS.HUD_COLLAPSED, {
    scope: "client", config: false, type: Array, default: [],
  });
}
