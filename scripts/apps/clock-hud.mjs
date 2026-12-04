/**
 * Clock HUD: a singleton window showing one card per visible clock, with time controls.
 */
import { MODULE_ID, SETTINGS, TEMPLATES, TIME_OF_DAY } from "../constants.mjs";
import { eventsOnDay } from "../calendar/events.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Client setting key holding the HUD window position */
const POSITION_SETTING = "hudPosition";

/** Icons and i18n keys for each period of the day (Font Awesome icons shipped with Foundry) */
const PERIODS = {
  night: "fa-solid fa-moon-stars",
  dawn: "fa-solid fa-sunrise",
  morning: "fa-solid fa-sun",
  noon: "fa-solid fa-sun-bright",
  afternoon: "fa-solid fa-sun",
  dusk: "fa-solid fa-sunset",
};

/** Icons for the time-of-day buttons */
const ANCHOR_ICONS = {
  dawn: "fa-solid fa-sunrise",
  noon: "fa-solid fa-sun",
  dusk: "fa-solid fa-sunset",
  midnight: "fa-solid fa-moon-stars",
};

/** Units offered in the custom advance row (keys understood by CalendarEngine#add) */
const CUSTOM_UNITS = ["rounds", "minutes", "hours", "days", "weeks", "months", "years"];

/** Maximum number of today's events listed on a card */
const MAX_TODAY_EVENTS = 4;

let hud = null;

function getApi() {
  return game.modules.get(MODULE_ID)?.api;
}

function canView() {
  return game.user.isGM || !!game.settings.get(MODULE_ID, SETTINGS.PLAYERS_CAN_VIEW);
}

function notifyError(err) {
  console.error(`${MODULE_ID} |`, err);
  ui.notifications.error(err?.message ?? String(err));
}

export class ClockHud extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(options = {}) {
    super(foundry.utils.mergeObject({ position: ClockHud.#savedPosition() }, options, { inplace: false }));
  }

  static DEFAULT_OPTIONS = {
    id: "multiclock-hud",
    classes: ["multiclock", "mc-hud"],
    tag: "div",
    window: {
      title: "MULTICLOCK.Title",
      icon: "fa-solid fa-clock",
      resizable: true,
      minimizable: true,
    },
    position: { width: 340, height: "auto" },
    actions: {
      toggleCollapse: ClockHud.#onToggleCollapse,
      step: { buttons: [0, 2], handler: ClockHud.#onStep },
      timeOfDay: { buttons: [0, 2], handler: ClockHud.#onTimeOfDay },
      customAdvance: ClockHud.#onCustomAdvance,
      openCalendar: ClockHud.#onOpenCalendar,
      setDate: ClockHud.#onSetDate,
      editClock: ClockHud.#onEditClock,
      toggleRealtime: ClockHud.#onToggleRealtime,
      createClock: ClockHud.#onOpenManager,
      openManager: ClockHud.#onOpenManager,
      openAssignments: ClockHud.#onOpenAssignments,
      toggleCompact: ClockHud.#onToggleCompact,
    },
  };

  static PARTS = {
    body: { template: `${TEMPLATES}/hud/clock-hud.hbs`, scrollable: [".mc-hud-cards"] },
  };

  /** Is Ctrl/Cmd currently held (flips advance buttons to rewind)? */
  #retract = false;

  /** Document and window the key listeners are bound to */
  #listenerDocument = null;
  #listenerWindow = null;

  /** Custom row inputs per clock, preserved across re-renders */
  #customInputs = new Map();

  /** Debounced persistence of the window position */
  #savePosition = foundry.utils.debounce(position => this.#persistPosition(position), 500);
  #lastSavedPosition = "";

  /* -------------------------------------------- */
  /*  Position persistence                        */
  /* -------------------------------------------- */

  static #savedPosition() {
    let saved = {};
    try {
      saved = game.settings.get(MODULE_ID, POSITION_SETTING) ?? {};
    } catch {
      saved = {};
    }
    const position = {};
    const finite = v => typeof v === "number" && Number.isFinite(v);
    if (finite(saved.width)) position.width = Math.max(240, saved.width);
    if (finite(saved.height)) position.height = Math.max(120, saved.height);
    const width = position.width ?? 340;
    const maxLeft = Math.max(0, window.innerWidth - Math.min(width, window.innerWidth) - 10);
    const maxTop = Math.max(0, window.innerHeight - 100);
    position.left = finite(saved.left) ? Math.min(Math.max(0, saved.left), maxLeft) : Math.max(10, window.innerWidth - width - 360);
    position.top = finite(saved.top) ? Math.min(Math.max(0, saved.top), maxTop) : 80;
    return position;
  }

  /** @override */
  _onPosition(position) {
    super._onPosition?.(position);
    if (!this.rendered || this.minimized) return;
    this.#savePosition({ ...position });
  }

  #persistPosition(position) {
    const data = {};
    for (const key of ["left", "top", "width", "height"]) {
      const v = position?.[key];
      if (typeof v === "number" && Number.isFinite(v)) data[key] = Math.round(v);
      else if (key === "height" && v === "auto") data[key] = "auto";
    }
    const json = JSON.stringify(data);
    if (json === this.#lastSavedPosition) return;
    this.#lastSavedPosition = json;
    game.settings.set(MODULE_ID, POSITION_SETTING, data).catch(err => console.warn(`${MODULE_ID} | could not save HUD position`, err));
  }

  /* -------------------------------------------- */
  /*  Header controls                             */
  /* -------------------------------------------- */

  /** @override */
  _getHeaderControls() {
    const controls = super._getHeaderControls();
    const compact = !!game.settings.get(MODULE_ID, SETTINGS.HUD_COMPACT);
    controls.push({
      action: "toggleCompact",
      icon: compact ? "fa-solid fa-expand" : "fa-solid fa-compress",
      label: compact ? "MULTICLOCK.Hud.Expanded" : "MULTICLOCK.Hud.Compact",
    });
    if (game.user.isGM) {
      controls.push({ action: "openManager", icon: "fa-solid fa-calendar-days", label: "MULTICLOCK.Hud.OpenManager" });
      controls.push({ action: "openAssignments", icon: "fa-solid fa-people-arrows", label: "MULTICLOCK.Hud.OpenAssignments" });
    }
    return controls;
  }

  /* -------------------------------------------- */
  /*  Context                                     */
  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = getApi();
    const isGM = game.user.isGM;
    const compact = !!game.settings.get(MODULE_ID, SETTINGS.HUD_COMPACT);
    const collapsedSetting = game.settings.get(MODULE_ID, SETTINGS.HUD_COLLAPSED);
    const collapsed = new Set(Array.isArray(collapsedSetting) ? collapsedSetting : []);
    const convention = Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) || 24;

    const ready = !!api?.store?.ready;
    const ids = (ready && canView()) ? (api.visibleClockIds() ?? []) : [];

    // Markers: current scene, own character, selected tokens
    const scene = canvas?.scene ?? null;
    const sceneClock = (ready && scene) ? api.resolver.forScene(scene) : null;
    const character = game.user.character ?? null;
    const characterClock = (ready && character) ? api.resolver.forActor(character) : null;
    const selected = new Map();
    if (ready && canvas?.ready) {
      for (const token of canvas.tokens?.controlled ?? []) {
        const id = api.resolver.forToken(token.document);
        if (!id) continue;
        if (!selected.has(id)) selected.set(id, []);
        selected.get(id).push(token.name ?? token.document?.name ?? "");
      }
    }

    const cards = ids
      .map(id => this.#prepareCard(api, id, { isGM, convention, collapsed, sceneClock, characterClock, character, selected }))
      .filter(Boolean);

    return Object.assign(context, {
      isGM,
      compact,
      ready,
      cards,
      hasCards: cards.length > 0,
      emptyLabel: game.i18n.localize(isGM ? "MULTICLOCK.Hud.EmptyGM" : "MULTICLOCK.Hud.Empty"),
      canCreate: isGM && typeof api?.apps?.openManager === "function",
    });
  }

  #prepareCard(api, id, { isGM, convention, collapsed, sceneClock, characterClock, character, selected }) {
    const snap = api.snapshot(id, { convention });
    const clock = api.getClock(id);
    const engine = api.getEngine(id);
    if (!snap || !clock || !engine) return null;
    const i18n = game.i18n;
    const comps = snap.components;
    const canAdvance = !!api.canAdvance(id);

    const period = {
      key: snap.period,
      icon: PERIODS[snap.period] ?? "fa-solid fa-clock",
      label: i18n.localize(`MULTICLOCK.Hud.Period.${snap.period}`),
    };
    const season = snap.season ? { name: snap.season.name, icon: snap.season.icon || "fa-solid fa-leaf" } : null;
    const moons = (snap.moons ?? []).map(m => ({
      icon: m.icon,
      tooltip: `${m.name}: ${m.label}`,
    }));

    // Time-of-day anchors with today's computed times
    const dayStart = snap.time - comps.secondsOfDay;
    const anchors = canAdvance ? TIME_OF_DAY.map(anchor => {
      const at = dayStart + (snap.daylight?.[anchor] ?? 0);
      const time = engine.formatTime(at, { convention, seconds: false });
      const label = i18n.localize(`MULTICLOCK.Hud.Anchor.${anchor}`);
      return {
        anchor,
        icon: ANCHOR_ICONS[anchor],
        label,
        tooltipAdvance: i18n.format("MULTICLOCK.Hud.ToAnchor.advance", { anchor: label, time }),
        tooltipRetract: i18n.format("MULTICLOCK.Hud.ToAnchor.retract", { anchor: label, time }),
      };
    }) : [];

    // Fixed step buttons
    const steps = [];
    if (canAdvance) {
      if (engine.secondsPerRound > 0) steps.push({ unit: "rounds", amount: 1, label: i18n.localize("MULTICLOCK.Hud.Step.round") });
      steps.push({ unit: "minutes", amount: 1, label: i18n.localize("MULTICLOCK.Hud.Step.minute") });
      steps.push({ unit: "minutes", amount: 10, label: i18n.localize("MULTICLOCK.Hud.Step.tenMinutes") });
      steps.push({ unit: "hours", amount: 1, label: i18n.localize("MULTICLOCK.Hud.Step.hour") });
      steps.push({ unit: "days", amount: 1, label: i18n.localize("MULTICLOCK.Hud.Step.day") });
      if (engine.secondsPerWeek > 0) steps.push({ unit: "weeks", amount: 1, label: i18n.localize("MULTICLOCK.Hud.Step.week") });
    }

    // Custom row
    const saved = this.#customInputs.get(id) ?? {};
    const unitKeys = CUSTOM_UNITS.filter(u => u !== "rounds" || engine.secondsPerRound > 0);
    const customUnit = unitKeys.includes(saved.unit) ? saved.unit : "hours";
    const units = unitKeys.map(u => ({ value: u, label: i18n.localize(`MULTICLOCK.Hud.Units.${u}`), selected: u === customUnit }));

    // Today's events
    let events = [];
    try {
      events = eventsOnDay(clock.events, engine, comps, { includeGM: isGM }).slice(0, MAX_TODAY_EVENTS).map(({ event, time, allDay }) => ({
        title: event.title,
        color: event.color || "",
        time: allDay ? i18n.localize("MULTICLOCK.Hud.AllDay") : engine.formatTime(time, { convention, seconds: false }),
        past: !allDay && time < snap.time,
        gmOnly: isGM && event.visibility !== "players",
      }));
    } catch (err) {
      console.warn(`${MODULE_ID} | could not list events for clock ${id}`, err);
    }

    const selectedNames = selected.get(id) ?? [];
    const isCollapsed = collapsed.has(id);
    const isScene = !!sceneClock && sceneClock === id;
    const isCharacter = !isGM && !!characterClock && characterClock === id;
    const isSelected = selectedNames.length > 0;
    return {
      id,
      name: snap.name,
      icon: snap.icon || "fa-solid fa-clock",
      color: snap.color,
      isDefault: snap.isDefault,
      linked: snap.linked,
      hidden: snap.hidden,
      isScene,
      isCharacter,
      characterTooltip: character ? i18n.format("MULTICLOCK.Hud.CharacterHint", { name: character.name }) : "",
      isSelected,
      hasMarkers: isScene || isCharacter || isSelected,
      hasMeta: !!season || moons.length > 0 || !!comps.intercalary,
      selectedTooltip: i18n.format("MULTICLOCK.Hud.SelectedHint", { names: selectedNames.join(", ") }),
      collapsed: isCollapsed,
      collapseLabel: i18n.localize(isCollapsed ? "MULTICLOCK.Hud.Expand" : "MULTICLOCK.Hud.Collapse"),
      date: snap.date,
      shortDate: snap.shortDate,
      clock: snap.clock,
      clockShort: snap.clockShort,
      intercalary: !!comps.intercalary,
      period,
      season,
      moons,
      events,
      canAdvance,
      steps,
      anchors,
      units,
      customAmount: saved.amount ?? "",
      canSetDate: canAdvance && typeof api.apps.openSetDate === "function",
      canEdit: isGM && typeof api.apps.openEditor === "function",
      canCalendar: typeof api.apps.openCalendar === "function",
      isGM,
      realtime: !!clock.realtime?.enabled,
      realtimeLabel: i18n.localize(clock.realtime?.enabled ? "MULTICLOCK.Hud.RealtimeStop" : "MULTICLOCK.Hud.RealtimeStart"),
    };
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /** @override */
  _preRender(context, options) {
    // Remember which input had focus so a re-render (e.g. a real-time tick) does not steal it
    this._mcFocus = null;
    const active = this.element?.ownerDocument?.activeElement;
    if (this.rendered && active && this.element.contains(active) && active.dataset?.mcField) {
      const card = active.closest("[data-clock-id]");
      this._mcFocus = {
        clockId: card?.dataset.clockId,
        field: active.dataset.mcField,
        selectionStart: active.selectionStart ?? null,
        selectionEnd: active.selectionEnd ?? null,
      };
    }
    return super._preRender(context, options);
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    this.#bindKeyListeners();
    this.element.classList.toggle("mc-retract", this.#retract);
    this.element.classList.toggle("mc-compact-mode", !!context.compact);
    this.#applyRetractTooltips();

    // Custom row: remember values; Enter advances
    for (const input of this.element.querySelectorAll("[data-mc-field]")) {
      const card = input.closest("[data-clock-id]");
      const clockId = card?.dataset.clockId;
      if (!clockId) continue;
      const remember = () => {
        const entry = this.#customInputs.get(clockId) ?? {};
        entry[input.dataset.mcField] = input.value;
        this.#customInputs.set(clockId, entry);
      };
      input.addEventListener("input", remember);
      input.addEventListener("change", remember);
      if (input.dataset.mcField === "amount") {
        input.addEventListener("keydown", event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          this.#customAdvance(clockId, (event.ctrlKey || event.metaKey || event.shiftKey) ? -1 : 1);
        });
      }
    }

    // Restore focus
    const focus = this._mcFocus;
    this._mcFocus = null;
    if (focus?.clockId) {
      const card = [...this.element.querySelectorAll("[data-clock-id]")].find(el => el.dataset.clockId === focus.clockId);
      const input = card?.querySelector(`[data-mc-field="${focus.field}"]`);
      if (input) {
        input.focus({ preventScroll: true });
        try {
          if (focus.selectionStart !== null) input.setSelectionRange(focus.selectionStart, focus.selectionEnd);
        } catch {
          /* number inputs do not support selection ranges */
        }
      }
    }
  }

  /** @override */
  _onClose(options) {
    this.#unbindKeyListeners();
    this.#setRetract(false);
    super._onClose(options);
  }

  /* -------------------------------------------- */
  /*  Ctrl/Cmd = rewind                           */
  /* -------------------------------------------- */

  #onKey = event => {
    if (event.key !== "Control" && event.key !== "Meta") return;
    if (event.repeat) return;
    this.#setRetract(event.type === "keydown");
  };

  #onBlur = () => this.#setRetract(false);

  #bindKeyListeners() {
    const doc = this.element?.ownerDocument;
    if (!doc || doc === this.#listenerDocument) return;
    this.#unbindKeyListeners();
    this.#listenerDocument = doc;
    this.#listenerWindow = doc.defaultView ?? null;
    doc.addEventListener("keydown", this.#onKey);
    doc.addEventListener("keyup", this.#onKey);
    this.#listenerWindow?.addEventListener("blur", this.#onBlur);
  }

  #unbindKeyListeners() {
    this.#listenerDocument?.removeEventListener("keydown", this.#onKey);
    this.#listenerDocument?.removeEventListener("keyup", this.#onKey);
    this.#listenerWindow?.removeEventListener("blur", this.#onBlur);
    this.#listenerDocument = null;
    this.#listenerWindow = null;
  }

  #setRetract(value) {
    value = !!value;
    if (value === this.#retract) return;
    this.#retract = value;
    if (!this.element) return;
    this.element.classList.toggle("mc-retract", value);
    this.#applyRetractTooltips();
  }

  #applyRetractTooltips() {
    if (!this.element) return;
    for (const button of this.element.querySelectorAll("button[data-tooltip-advance]")) {
      const text = this.#retract ? button.dataset.tooltipRetract : button.dataset.tooltipAdvance;
      button.dataset.tooltipText = text;
      button.setAttribute("aria-label", text);
    }
  }

  /** Should a click rewind instead of advance? */
  #isRetract(event) {
    return event?.button === 2 || this.#retract || !!event?.ctrlKey || !!event?.metaKey;
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  static #clockIdOf(target) {
    return target?.closest?.("[data-clock-id]")?.dataset.clockId ?? null;
  }

  static async #onToggleCollapse(event, target) {
    const id = ClockHud.#clockIdOf(target);
    if (!id) return;
    const current = game.settings.get(MODULE_ID, SETTINGS.HUD_COLLAPSED);
    const set = new Set(Array.isArray(current) ? current : []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    // Drop ids of clocks that no longer exist
    const api = getApi();
    const next = [...set].filter(c => api?.store?.has(c));
    await game.settings.set(MODULE_ID, SETTINGS.HUD_COLLAPSED, next);
    this.render();
  }

  static async #onStep(event, target) {
    const id = ClockHud.#clockIdOf(target);
    const api = getApi();
    if (!id || !api?.store.has(id)) return;
    const unit = target.dataset.unit;
    const amount = Number(target.dataset.amount) || 0;
    if (!unit || !amount) return;
    const sign = this.#isRetract(event) ? -1 : 1;
    try {
      await api.advance(id, { [unit]: sign * amount }, { reason: "hud" });
    } catch (err) {
      notifyError(err);
    }
  }

  static async #onTimeOfDay(event, target) {
    const id = ClockHud.#clockIdOf(target);
    const api = getApi();
    const anchor = target.dataset.anchor;
    if (!id || !api?.store.has(id) || !TIME_OF_DAY.includes(anchor)) return;
    try {
      await api.toTimeOfDay(id, anchor, this.#isRetract(event) ? "retract" : "advance", { reason: "hud" });
    } catch (err) {
      notifyError(err);
    }
  }

  static async #onCustomAdvance(event, target) {
    const id = ClockHud.#clockIdOf(target);
    if (!id) return;
    const direction = Number(target.dataset.direction) < 0 ? -1 : 1;
    await this.#customAdvance(id, direction);
  }

  async #customAdvance(clockId, direction) {
    const api = getApi();
    if (!api?.store.has(clockId)) return;
    const card = [...this.element.querySelectorAll("[data-clock-id]")].find(el => el.dataset.clockId === clockId);
    const amountInput = card?.querySelector('[data-mc-field="amount"]');
    const unitSelect = card?.querySelector('[data-mc-field="unit"]');
    let amount = Number(amountInput?.value);
    const unit = unitSelect?.value;
    if (!CUSTOM_UNITS.includes(unit)) return;
    if (!Number.isFinite(amount) || amount <= 0) {
      ui.notifications.warn("MULTICLOCK.Hud.InvalidAmount", { localize: true });
      amountInput?.focus();
      return;
    }
    // Months and years are calendar-aware and must be whole numbers
    if (unit === "months" || unit === "years") amount = Math.round(amount);
    if (!amount) return;
    try {
      await api.advance(clockId, { [unit]: direction * amount }, { reason: "hud" });
    } catch (err) {
      notifyError(err);
    }
  }

  static #onOpenCalendar(event, target) {
    const id = ClockHud.#clockIdOf(target);
    if (id) getApi()?.apps.openCalendar?.(id);
  }

  static #onSetDate(event, target) {
    const id = ClockHud.#clockIdOf(target);
    if (id) getApi()?.apps.openSetDate?.(id);
  }

  static #onEditClock(event, target) {
    if (!game.user.isGM) return;
    const id = ClockHud.#clockIdOf(target);
    if (id) getApi()?.apps.openEditor?.(id);
  }

  static async #onToggleRealtime(event, target) {
    if (!game.user.isGM) return;
    const id = ClockHud.#clockIdOf(target);
    const api = getApi();
    const clock = id ? api?.getClock(id) : null;
    if (!clock) return;
    try {
      await api.updateClock(id, { realtime: { ...clock.realtime, enabled: !clock.realtime?.enabled } });
    } catch (err) {
      notifyError(err);
    }
  }

  static #onOpenManager() {
    if (!game.user.isGM) return;
    getApi()?.apps.openManager?.();
  }

  static #onOpenAssignments() {
    if (!game.user.isGM) return;
    getApi()?.apps.openAssignments?.();
  }

  static async #onToggleCompact() {
    const compact = !!game.settings.get(MODULE_ID, SETTINGS.HUD_COMPACT);
    // The setting's onChange re-renders the HUD
    await game.settings.set(MODULE_ID, SETTINGS.HUD_COMPACT, !compact);
    if (this.rendered) this.render({ window: { controls: true } });
  }
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

async function openHud() {
  if (!canView()) {
    ui.notifications.warn("MULTICLOCK.Hud.NoAccess", { localize: true });
    return null;
  }
  hud ??= new ClockHud();
  if (hud.rendered) {
    if (hud.minimized) await hud.maximize();
    hud.bringToFront?.();
    return hud;
  }
  await hud.render({ force: true });
  return hud;
}

async function toggleHud() {
  if (hud?.rendered) {
    await hud.close();
    return null;
  }
  return openHud();
}

/**
 * Register the HUD: client settings, api.apps entries, scene control, keybinding and re-render hooks.
 * Called during `init`.
 * @param {object} api
 */
export function registerHud(api) {
  game.settings.register(MODULE_ID, POSITION_SETTING, {
    scope: "client",
    config: false,
    type: Object,
    default: {},
  });

  const debouncedRender = foundry.utils.debounce(() => {
    if (hud?.rendered) hud.render();
  }, 50);

  const renderHud = () => {
    if (!hud?.rendered) return;
    if (!canView()) {
      hud.close();
      return;
    }
    debouncedRender();
  };

  api.apps.openHud = openHud;
  api.apps.toggleHud = toggleHud;
  api.apps.renderHud = renderHud;

  game.keybindings.register(MODULE_ID, "toggleHud", {
    name: "MULTICLOCK.Hud.Keybinding",
    hint: "MULTICLOCK.Hud.KeybindingHint",
    editable: [{ key: "KeyK", modifiers: ["Alt"] }],
    onDown: () => {
      api.apps.toggleHud();
      return true;
    },
  });

  Hooks.on("getSceneControlButtons", controls => {
    const tokens = controls?.tokens;
    if (!tokens?.tools) return;
    tokens.tools.multiclock = {
      name: "multiclock",
      title: "MULTICLOCK.Hud.Toggle",
      icon: "fa-solid fa-clock",
      order: Object.keys(tokens.tools).length,
      button: true,
      visible: game.user.isGM || !!game.settings.get(MODULE_ID, SETTINGS.PLAYERS_CAN_VIEW),
      onChange: () => api.apps.toggleHud(),
    };
  });

  // Re-render triggers
  const flagsChanged = changes => foundry.utils.hasProperty(changes ?? {}, `flags.${MODULE_ID}`);
  Hooks.on(api.HOOKS.TIME_CHANGED, renderHud);
  Hooks.on(api.HOOKS.CLOCKS_CHANGED, renderHud);
  Hooks.on(api.HOOKS.READY, renderHud);
  Hooks.on("canvasReady", renderHud);
  Hooks.on("controlToken", renderHud);
  Hooks.on("updateScene", (scene, changes) => {
    if (flagsChanged(changes)) renderHud();
  });
  Hooks.on("updateActor", (actor, changes) => {
    if (flagsChanged(changes) || ("ownership" in (changes ?? {}))) renderHud();
  });
  Hooks.on("updateToken", (token, changes) => {
    if (flagsChanged(changes) || flagsChanged(changes?.delta)) renderHud();
  });
  Hooks.on("updateUser", (user, changes) => {
    if (user?.id !== game.user.id && !game.user.isGM) return;
    if (("character" in (changes ?? {})) || ("role" in (changes ?? {}))) renderHud();
  });

  // Auto-open once the clocks are loaded
  Hooks.once(api.HOOKS.READY, () => {
    try {
      if (!game.settings.get(MODULE_ID, SETTINGS.HUD_AUTO_OPEN)) return;
      if (!canView()) return;
      if (!(api.visibleClockIds() ?? []).length) return;
      openHud();
    } catch (err) {
      console.error(`${MODULE_ID} | could not open the clock HUD`, err);
    }
  });
}
