/**
 * Set Date dialog: pick an exact date and time for one clock.
 */
import { MODULE_ID, SETTINGS, TEMPLATES } from "../constants.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Open instances by clock id */
const instances = new Map();

function getApi() {
  return game.modules.get(MODULE_ID)?.api;
}

function toInt(value, fallback) {
  if (value === "" || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export class SetDateDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} options
   * @param {string} options.clockId
   */
  constructor({ clockId, ...options } = {}) {
    super(foundry.utils.mergeObject({ id: `multiclock-setdate-${clockId}` }, options, { inplace: false }));
    this.clockId = clockId;
    this.#resetToNow();
  }

  static DEFAULT_OPTIONS = {
    classes: ["multiclock", "mc-set-date"],
    tag: "form",
    window: {
      title: "MULTICLOCK.SetDate.Title",
      icon: "fa-solid fa-calendar-pen",
      contentClasses: ["standard-form"],
    },
    position: { width: 440, height: "auto" },
    form: {
      handler: SetDateDialog.#onSubmit,
      submitOnChange: false,
      closeOnSubmit: true,
    },
    actions: {
      cancel: SetDateDialog.#onCancel,
      resetNow: SetDateDialog.#onResetNow,
    },
  };

  static PARTS = {
    form: { template: `${TEMPLATES}/hud/set-date.hbs` },
    footer: { template: "templates/generic/form-footer.hbs" },
  };

  /** Values currently entered: {year, month, day, hour, minute, second} */
  #values = { year: 0, month: 0, day: 1, hour: 0, minute: 0, second: 0 };

  #hooks = [];

  get clock() {
    return getApi()?.getClock(this.clockId) ?? null;
  }

  get engine() {
    return getApi()?.getEngine(this.clockId) ?? null;
  }

  /** @override */
  get title() {
    const base = game.i18n.localize("MULTICLOCK.SetDate.Title");
    const name = this.clock?.name;
    return name ? `${base}: ${name}` : base;
  }

  #convention() {
    return Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) || 24;
  }

  #resetToNow() {
    const comps = getApi()?.getComponents(this.clockId);
    if (!comps) return;
    this.#values = {
      year: comps.year,
      month: comps.month,
      day: comps.day,
      hour: comps.hour,
      minute: comps.minute,
      second: comps.second,
    };
  }

  /** Clamp the entered values to the calendar */
  #clampValues(values = this.#values) {
    const engine = this.engine;
    if (!engine) return values;
    const t = engine.config.time;
    const months = engine.config.months;
    const year = toInt(values.year, this.#values.year);
    const month = clamp(toInt(values.month, 0), 0, months.length - 1);
    const daysInMonth = engine.daysInMonth(year, month);
    return {
      year,
      month,
      day: clamp(toInt(values.day, 1), 1, Math.max(1, daysInMonth)),
      hour: clamp(toInt(values.hour, 0), 0, Math.max(0, t.hoursPerDay - 1)),
      minute: clamp(toInt(values.minute, 0), 0, Math.max(0, t.minutesPerHour - 1)),
      second: clamp(toInt(values.second, 0), 0, Math.max(0, t.secondsPerMinute - 1)),
    };
  }

  /** Read the form into #values (clamped) */
  #readForm() {
    const form = this.element;
    if (!form) return this.#values;
    const get = name => form.querySelector(`[name="${name}"]`)?.value;
    this.#values = this.#clampValues({
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hour: get("hour"),
      minute: get("minute"),
      second: get("second"),
    });
    return this.#values;
  }

  /** Preview of the resulting date and the difference from now */
  #preview() {
    const api = getApi();
    const engine = this.engine;
    if (!engine) return { date: "", diff: "", direction: "same" };
    const convention = this.#convention();
    const target = engine.componentsToTime(this.#values);
    const now = api.getTime(this.clockId);
    const date = `${engine.formatDate(target, { convention })}, ${engine.formatTime(target, { convention })}`;
    const delta = target - now;
    let diff;
    let direction = "same";
    if (delta === 0) diff = game.i18n.localize("MULTICLOCK.SetDate.Same");
    else {
      direction = delta > 0 ? "later" : "earlier";
      diff = game.i18n.format(`MULTICLOCK.SetDate.${delta > 0 ? "Later" : "Earlier"}`, { duration: engine.formatDuration(delta) });
    }
    return { date, diff, direction };
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = getApi();
    const clock = this.clock;
    const engine = this.engine;
    if (!clock || !engine) return Object.assign(context, { missing: true, buttons: this.#buttons(false) });

    this.#values = this.#clampValues();
    const v = this.#values;
    const convention = this.#convention();
    const cfg = engine.config;
    const i18n = game.i18n;

    const months = cfg.months.map((m, i) => ({
      value: i,
      label: m.intercalary ? i18n.format("MULTICLOCK.SetDate.IntercalaryMonth", { name: m.name }) : m.name,
      selected: i === v.month,
    }));

    const daysInMonth = engine.daysInMonth(v.year, v.month);
    const monthStart = engine.componentsToTime({ year: v.year, month: v.month, day: 1 });
    const days = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const comps = engine.timeToComponents(monthStart + ((d - 1) * engine.secondsPerDay));
      const weekday = comps.weekday >= 0 ? cfg.weekdays[comps.weekday]?.name : "";
      days.push({ value: d, label: weekday ? `${d} — ${weekday}` : String(d), selected: d === v.day });
    }

    const { year: yearLabel, era: eraName } = engine.formatYear(v.year);
    // With a "before era" label the displayed year differs from the stored year (e.g. year 0 → "1 BR")
    const era = (yearLabel !== String(v.year) && eraName) ? `(${yearLabel} ${eraName})` : eraName;
    const now = api.getTime(this.clockId);
    return Object.assign(context, {
      rootId: this.id,
      missing: false,
      clock: { name: clock.name, color: clock.color, icon: clock.icon || "fa-solid fa-clock" },
      values: v,
      era,
      months,
      days,
      noDays: daysInMonth < 1,
      maxHour: Math.max(0, cfg.time.hoursPerDay - 1),
      maxMinute: Math.max(0, cfg.time.minutesPerHour - 1),
      maxSecond: Math.max(0, cfg.time.secondsPerMinute - 1),
      now: `${engine.formatDate(now, { convention })}, ${engine.formatTime(now, { convention })}`,
      preview: this.#preview(),
      buttons: this.#buttons(daysInMonth >= 1),
    });
  }

  #buttons(canSubmit) {
    return [
      { type: "submit", icon: "fa-solid fa-check", label: "MULTICLOCK.SetDate.Submit", disabled: !canSubmit },
      { type: "button", action: "cancel", icon: "fa-solid fa-xmark", label: "MULTICLOCK.SetDate.Cancel" },
    ];
  }

  /** Listeners on the root form element (which persists across re-renders), bound once */
  #bindFormListeners() {
    const form = this.element;
    form.addEventListener("input", () => {
      this.#readForm();
      this.#updatePreview();
    });
    form.addEventListener("change", event => {
      const name = event.target?.name;
      const values = this.#readForm();
      // The list of days depends on the year and month
      if (name === "year" || name === "month") {
        this.render();
        return;
      }
      // Show the clamped value in number inputs (e.g. 30 → 23 on a 24-hour day)
      if (["hour", "minute", "second"].includes(name) && event.target.value !== "") event.target.value = values[name];
      this.#updatePreview();
    });
  }

  /** Update the preview line without re-rendering (keeps focus while typing) */
  #updatePreview() {
    const el = this.element?.querySelector(".mc-preview");
    if (!el) return;
    const { date, diff, direction } = this.#preview();
    const dateEl = el.querySelector(".mc-preview-date");
    const diffEl = el.querySelector(".mc-preview-diff");
    if (dateEl) dateEl.textContent = date;
    if (diffEl) {
      diffEl.textContent = diff;
      diffEl.dataset.direction = direction;
    }
  }

  /** @override */
  _preRender(context, options) {
    // Keep keyboard focus on the same field across re-renders (year/month changes re-render the day list)
    const active = this.element?.ownerDocument?.activeElement;
    this._mcFocus = (this.rendered && active && this.element.contains(active)) ? active.name || null : null;
    return super._preRender(context, options);
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if (!options.isFirstRender && this.window?.title) this.window.title.textContent = this.title;
    const name = this._mcFocus;
    this._mcFocus = null;
    if (name) this.element.querySelector(`[name="${name}"]`)?.focus({ preventScroll: true });
  }

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.#bindFormListeners();
    const api = getApi();
    const on = (hook, fn) => this.#hooks.push([hook, Hooks.on(hook, fn)]);
    on(api.HOOKS.TIME_CHANGED, clockId => {
      if (clockId !== this.clockId || !this.rendered) return;
      const nowEl = this.element.querySelector(".mc-now-value");
      const engine = this.engine;
      if (nowEl && engine) {
        const now = api.getTime(this.clockId);
        const convention = this.#convention();
        nowEl.textContent = `${engine.formatDate(now, { convention })}, ${engine.formatTime(now, { convention })}`;
      }
      this.#updatePreview();
    });
    on(api.HOOKS.CLOCKS_CHANGED, () => {
      if (!this.rendered) return;
      if (!api.store.has(this.clockId)) {
        this.close();
        return;
      }
      this.#readForm();
      this.render();
    });
  }

  /** @override */
  _onClose(options) {
    for (const [hook, id] of this.#hooks) Hooks.off(hook, id);
    this.#hooks = [];
    if (instances.get(this.clockId) === this) instances.delete(this.clockId);
    super._onClose(options);
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  static async #onSubmit(event, form, formData) {
    const api = getApi();
    if (!api?.store.has(this.clockId)) {
      ui.notifications.warn("MULTICLOCK.SetDate.Missing", { localize: true });
      return;
    }
    const values = this.#readForm();
    const engine = this.engine;
    if (engine.daysInMonth(values.year, values.month) < 1) {
      ui.notifications.warn("MULTICLOCK.SetDate.NoDays", { localize: true });
      return;
    }
    try {
      await api.setTime(this.clockId, { ...values }, { reason: "setDate" });
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(err?.message ?? String(err));
    }
  }

  static #onCancel() {
    this.close();
  }

  static #onResetNow() {
    this.#resetToNow();
    this.render();
  }
}

/**
 * Register api.apps.openSetDate(clockId).
 * @param {object} api
 */
export function registerSetDate(api) {
  api.apps.openSetDate = async (clockId) => {
    clockId ??= api.primaryClockId();
    if (!api.store.has(clockId)) {
      ui.notifications.warn("MULTICLOCK.SetDate.Missing", { localize: true });
      return null;
    }
    if (!api.canAdvance(clockId)) {
      ui.notifications.warn("MULTICLOCK.Error.NoPermission", { localize: true });
      return null;
    }
    let app = instances.get(clockId);
    if (!app) {
      app = new SetDateDialog({ clockId });
      instances.set(clockId, app);
    }
    if (app.rendered) {
      if (app.minimized) await app.maximize();
      app.bringToFront?.();
      return app;
    }
    await app.render({ force: true });
    return app;
  };
}
