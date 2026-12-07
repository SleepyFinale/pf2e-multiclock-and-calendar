/**
 * Clock Manager: the GM's overview of every clock (create, import/export, link, reorder, delete…).
 * Registered as a settings menu, so it must work with a no-argument constructor; it is a singleton.
 */
import { MODULE_ID, FLAGS, HOOKS, TEMPLATES } from "../constants.mjs";
import { CLOCK_COLORS } from "../data/clock-data.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const NEW_CLOCK_TEMPLATE = `${TEMPLATES}/manager/new-clock.hbs`;

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

const getApi = () => game.modules.get(MODULE_ID)?.api;
const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

export function escapeHtml(value) {
  const s = String(value ?? "");
  if (typeof foundry.utils.escapeHTML === "function") return foundry.utils.escapeHTML(s);
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

function slugify(name) {
  const slug = String(name ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "clock";
}

/** Count world actors and scenes explicitly assigned to each clock id */
function assignmentCounts() {
  const counts = new Map();
  const bump = (id, key) => {
    if (!id) return;
    const entry = counts.get(id) ?? { actors: 0, scenes: 0 };
    entry[key] += 1;
    counts.set(id, entry);
  };
  for (const actor of game.actors ?? []) bump(actor.flags?.[MODULE_ID]?.[FLAGS.CLOCK], "actors");
  for (const scene of game.scenes ?? []) bump(scene.flags?.[MODULE_ID]?.[FLAGS.CLOCK], "scenes");
  return counts;
}

/** World actors and scenes explicitly assigned to a clock */
function assignedDocuments(clockId) {
  const isOn = doc => doc.flags?.[MODULE_ID]?.[FLAGS.CLOCK] === clockId;
  return [...(game.actors?.filter(isOn) ?? []), ...(game.scenes?.filter(isOn) ?? [])];
}

function notifyError(err, key = "MULTICLOCK.ManagerApp.Failed") {
  console.error(`${MODULE_ID} |`, err);
  ui.notifications.error(loc(key));
}

/** Integer from a form value, or null when blank/invalid */
function intOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/* -------------------------------------------- */
/*  Application                                 */
/* -------------------------------------------- */

export class ClockManager extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @type {ClockManager|null} */
  static #instance = null;

  constructor(options = {}) {
    // Singleton: the settings menu constructs a new instance on every click
    if (ClockManager.#instance) return ClockManager.#instance;
    super(options);
    ClockManager.#instance = this;
  }

  /** The singleton instance, if one was created */
  static get instance() {
    return ClockManager.#instance;
  }

  static DEFAULT_OPTIONS = {
    id: "multiclock-manager",
    classes: ["multiclock", "mc-manager"],
    tag: "div",
    window: {
      title: "MULTICLOCK.ManagerApp.Title",
      icon: "fa-solid fa-calendar-days",
      resizable: true,
    },
    position: { width: 760, height: 560 },
    actions: {
      newClock: ClockManager.#onNewClock,
      importClock: ClockManager.#onImport,
      openAssignments: ClockManager.#onOpenAssignments,
      setDefault: ClockManager.#onSetDefault,
      toggleLink: ClockManager.#onToggleLink,
      edit: ClockManager.#onEdit,
      calendar: ClockManager.#onCalendar,
      setDate: ClockManager.#onSetDate,
      duplicate: ClockManager.#onDuplicate,
      moveUp: ClockManager.#onMoveUp,
      moveDown: ClockManager.#onMoveDown,
      exportClock: ClockManager.#onExport,
      deleteClock: ClockManager.#onDelete,
    },
  };

  static PARTS = {
    main: { template: `${TEMPLATES}/manager/manager.hbs`, scrollable: [".mc-clock-list"] },
  };

  get api() {
    return getApi();
  }

  /* -------------------------------------------- */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = this.api;
    const clocks = api?.store?.clocks ?? [];
    const defaultId = api?.store?.defaultId ?? null;
    const counts = assignmentCounts();
    const rows = clocks.map((clock, index) => {
      const snap = api.snapshot(clock.id);
      const count = counts.get(clock.id) ?? { actors: 0, scenes: 0 };
      const isDefault = clock.id === defaultId;
      const engine = api.getEngine(clock.id);
      let countsHint = fmt("MULTICLOCK.ManagerApp.Counts.Hint", count);
      if (isDefault) countsHint += ` ${loc("MULTICLOCK.ManagerApp.Counts.UnassignedHint")}`;
      return {
        id: clock.id,
        name: clock.name,
        color: clock.color,
        icon: clock.icon || "fa-solid fa-clock",
        calendarName: engine?.config?.name ?? clock.calendar?.name ?? "",
        description: clock.description,
        date: snap?.date ?? "",
        time: snap?.clockShort ?? "",
        isDefault,
        linked: clock.linked,
        hidden: clock.hidden,
        realtime: !!clock.realtime?.enabled,
        realtimeHint: fmt("MULTICLOCK.ManagerApp.Badge.RealtimeHint", { rate: clock.realtime?.rate ?? 1 }),
        actors: count.actors,
        scenes: count.scenes,
        countsHint,
        isFirst: index === 0,
        isLast: index === clocks.length - 1,
        canDelete: clocks.length > 1,
      };
    });
    return Object.assign(context, {
      clocks: rows,
      hasClocks: rows.length > 0,
      hasAssignments: typeof api?.apps?.openAssignments === "function",
      hasCalendar: typeof api?.apps?.openCalendar === "function",
      hasSetDate: typeof api?.apps?.openSetDate === "function",
    });
  }

  /* -------------------------------------------- */
  /*  Row helpers                                 */
  /* -------------------------------------------- */

  /** Clock id of the row containing `target` */
  static #rowId(target) {
    return target.closest("[data-clock-id]")?.dataset.clockId ?? null;
  }

  /** Run an api call, reporting failures */
  async #run(fn) {
    try {
      return await fn();
    } catch (err) {
      notifyError(err);
      return null;
    }
  }

  async #move(id, dir) {
    const ids = this.api.store.clocks.map(c => c.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await this.#run(() => this.api.reorderClocks(ids));
  }

  /* -------------------------------------------- */
  /*  Toolbar actions                             */
  /* -------------------------------------------- */

  static async #onNewClock() {
    await openNewClockDialog(this.api);
  }

  static async #onImport() {
    const api = this.api;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch (err) {
        console.warn(`${MODULE_ID} | invalid import`, err);
        ui.notifications.error(loc("MULTICLOCK.ManagerApp.Import.Invalid"));
        return;
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || !data.calendar || typeof data.calendar !== "object") {
        ui.notifications.error(loc("MULTICLOCK.ManagerApp.Import.Invalid"));
        return;
      }
      const { id: _id, linked: _linked, offset: _offset, sort: _sort, ...rest } = data;
      try {
        const clock = await api.createClock({ ...rest, linked: false });
        ui.notifications.info(fmt("MULTICLOCK.ManagerApp.Import.Done", { name: clock.name }));
      } catch (err) {
        notifyError(err, "MULTICLOCK.ManagerApp.Import.Failed");
      }
    }, { once: true });
    input.click();
  }

  static #onOpenAssignments() {
    this.api.apps.openAssignments?.();
  }

  /* -------------------------------------------- */
  /*  Row actions                                 */
  /* -------------------------------------------- */

  static async #onSetDefault(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) await this.#run(() => this.api.setDefaultClock(id));
  }

  static async #onToggleLink(event, target) {
    const api = this.api;
    const id = ClockManager.#rowId(target);
    const clock = api.getClock(id);
    if (!clock) return;
    const name = escapeHtml(clock.name);
    if (clock.linked) {
      const ok = await DialogV2.confirm({
        window: { title: "MULTICLOCK.ManagerApp.Unlink.Title", icon: "fa-solid fa-link-slash" },
        content: `<p>${fmt("MULTICLOCK.ManagerApp.Unlink.Content", { name })}</p>`,
        rejectClose: false,
        modal: true,
      });
      if (ok) await this.#run(() => api.setLinked(id, false));
      return;
    }
    const other = api.store.linkedClock;
    let content = `<p>${loc("MULTICLOCK.ManagerApp.Link.Content")}</p><p>${fmt("MULTICLOCK.ManagerApp.Link.Question", { name })}</p>`;
    if (other && other.id !== id) content += `<p>${fmt("MULTICLOCK.ManagerApp.Link.Replaces", { other: escapeHtml(other.name) })}</p>`;
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.ManagerApp.Link.Title", icon: "fa-solid fa-link" },
      content,
      rejectClose: false,
      modal: true,
    });
    if (ok) await this.#run(() => api.setLinked(id, true));
  }

  static #onEdit(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) this.api.apps.openEditor?.(id);
  }

  static #onCalendar(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) this.api.apps.openCalendar?.(id);
  }

  static #onSetDate(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) this.api.apps.openSetDate?.(id);
  }

  static async #onDuplicate(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) await this.#run(() => this.api.duplicateClock(id));
  }

  static async #onMoveUp(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) await this.#move(id, -1);
  }

  static async #onMoveDown(event, target) {
    const id = ClockManager.#rowId(target);
    if (id) await this.#move(id, 1);
  }

  static #onExport(event, target) {
    const api = this.api;
    const id = ClockManager.#rowId(target);
    const clock = api.getClock(id);
    if (!clock) return;
    const data = foundry.utils.deepClone(clock);
    // Export the clock's real current time (a linked clock's stored `time` is stale)
    data.time = api.getTime(id);
    data.linked = false;
    data.offset = 0;
    foundry.utils.saveDataToFile(JSON.stringify(data, null, 2), "application/json", `clock-${slugify(clock.name)}.json`);
  }

  static async #onDelete(event, target) {
    const api = this.api;
    const id = ClockManager.#rowId(target);
    const clock = api.getClock(id);
    if (!clock) return;
    const clocks = api.store.clocks;
    if (clocks.length <= 1) {
      ui.notifications.warn(loc("MULTICLOCK.ManagerApp.Delete.Last"));
      return;
    }
    const isDefault = api.store.defaultId === id;
    const target2 = isDefault ? clocks.find(c => c.id !== id) : api.store.defaultClock;
    const docs = assignedDocuments(id);
    const actors = docs.filter(d => d.documentName === "Actor").length;
    const scenes = docs.length - actors;
    let content = `<p>${fmt("MULTICLOCK.ManagerApp.Delete.Content", { name: escapeHtml(clock.name) })}</p>`;
    if (docs.length) {
      content += `<p>${fmt("MULTICLOCK.ManagerApp.Delete.Move", { actors, scenes, target: escapeHtml(target2?.name ?? "") })}</p>`;
    }
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.ManagerApp.Delete.Title", icon: "fa-solid fa-trash" },
      content,
      yes: { default: false },
      no: { default: true },
      rejectClose: false,
      modal: true,
    });
    if (!ok || !api.store.has(id)) return;
    try {
      // A deleted default clock hands its role to the next clock first, so "unassigned" means that clock
      if (isDefault && target2) await api.setDefaultClock(target2.id);
      for (const doc of assignedDocuments(id)) {
        try {
          await api.assign(doc, null);
        } catch (err) {
          console.error(`${MODULE_ID} | could not reassign ${doc.uuid}`, err);
          ui.notifications.warn(fmt("MULTICLOCK.ManagerApp.Delete.MoveFailed", { name: doc.name }));
        }
      }
      await api.deleteClock(id);
      ui.notifications.info(fmt("MULTICLOCK.ManagerApp.Delete.Done", { name: clock.name }));
    } catch (err) {
      notifyError(err);
    }
  }
}

/* -------------------------------------------- */
/*  New clock dialog                            */
/* -------------------------------------------- */

/**
 * Ask for a new clock's name, color, calendar source and start date, create it and open the editor.
 * @returns {Promise<object|null>} the created clock
 */
export async function openNewClockDialog(api = getApi()) {
  if (!game.user.isGM) {
    ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
    return null;
  }
  const clocks = api.store.clocks;
  const usedColors = new Set(clocks.map(c => c.color));
  const color = CLOCK_COLORS.find(c => !usedColors.has(c)) ?? CLOCK_COLORS[clocks.length % CLOCK_COLORS.length];
  const presets = Object.entries(api.presets).map(([id, p]) => ({ id, name: p.name }));
  const content = await foundry.applications.handlebars.renderTemplate(NEW_CLOCK_TEMPLATE, {
    name: loc("MULTICLOCK.NewClock.DefaultName"),
    color,
    presets,
    defaultPreset: "golarion-ar" in api.presets ? "golarion-ar" : presets[0]?.id,
    clocks: clocks.map(c => ({ id: c.id, name: c.name })),
    hasClocks: clocks.length > 0,
    canLink: !api.store.linkedClock,
    builder: { hoursPerDay: 24, minutesPerHour: 60, secondsPerMinute: 60, daysPerWeek: 7, weeksPerMonth: 4, monthsPerYear: 12 },
  });

  const result = await DialogV2.input({
    window: { title: "MULTICLOCK.NewClock.Title", icon: "fa-solid fa-plus" },
    classes: ["multiclock", "mc-new-clock-dialog"],
    position: { width: 460 },
    content,
    ok: { label: "MULTICLOCK.NewClock.Create", icon: "fa-solid fa-check" },
    rejectClose: false,
    modal: true,
  });
  if (!result) return null;
  const data = foundry.utils.expandObject(result);

  // Calendar
  let calendar;
  let baseDate = null;
  const source = data.source;
  if (source === "builder") {
    const b = data.builder ?? {};
    const num = (v, d, min = 1) => Math.max(min, intOrNull(v) ?? d);
    calendar = api.buildUniformCalendar({
      name: String(data.name || "").trim() || undefined,
      hoursPerDay: num(b.hoursPerDay, 24),
      minutesPerHour: num(b.minutesPerHour, 60),
      secondsPerMinute: num(b.secondsPerMinute, 60),
      daysPerWeek: num(b.daysPerWeek, 7),
      weeksPerMonth: num(b.weeksPerMonth, 4),
      monthsPerYear: num(b.monthsPerYear, 12),
    });
    const hpd = calendar.time.hoursPerDay;
    baseDate = { year: calendar.years.yearZero, month: 0, day: 1, hour: Math.floor(hpd / 3) };
  } else if (source === "copy" && api.store.has(data.copyFrom)) {
    calendar = foundry.utils.deepClone(api.getClock(data.copyFrom).calendar);
    const c = api.getComponents(data.copyFrom);
    if (c) baseDate = { year: c.year, month: c.month, day: c.day, hour: c.hour, minute: c.minute };
  } else {
    const preset = api.getPreset(data.preset);
    calendar = preset.calendar;
    baseDate = preset.defaultDate ?? null;
  }

  // Years counting down (like BC); a copied calendar keeps its own direction unless this is ticked
  if (data.countDown) calendar = { ...calendar, years: { ...(calendar.years ?? {}), direction: "down" } };

  // Start date: blank fields fall back to the base date
  const d = data.date ?? {};
  const year = intOrNull(d.year);
  const month = intOrNull(d.month);
  const day = intOrNull(d.day);
  const hour = intOrNull(d.hour);
  let date = baseDate ? { ...baseDate } : null;
  if ([year, month, day, hour].some(v => v !== null)) {
    const engine = new api.CalendarEngine(calendar);
    date = { year: engine.config.years.yearZero, month: 0, day: 1, hour: 0, ...(baseDate ?? {}) };
    if (year !== null) date.year = year;
    if (month !== null) date.month = Math.min(Math.max(month - 1, 0), engine.config.months.length - 1);
    if (hour !== null) date.hour = Math.min(Math.max(hour, 0), engine.hoursPerDay - 1);
    if (day !== null) date.day = day;
    if (year !== null || month !== null) date.minute = 0;
    const maxDay = Math.max(1, engine.daysInMonth(date.year, date.month));
    date.day = Math.min(Math.max(date.day ?? 1, 1), maxDay);
  }

  // A count-down calendar starting at year 1 would run straight into 0, −1, … : ask for a real start year
  if (data.countDown) {
    const startYear = date?.year ?? baseDate?.year ?? calendar.years?.yearZero ?? 1;
    if (startYear <= 1 && !calendar.years?.eraBefore) {
      ui.notifications.warn(loc("MULTICLOCK.NewClock.CountDownYear"));
      return null;
    }
  }

  const name = String(data.name ?? "").trim() || calendar.name || loc("MULTICLOCK.NewClock.DefaultName");
  try {
    const clock = await api.createClock({
      name,
      color: String(data.color || color),
      calendar,
      linked: !!data.linked && !api.store.linkedClock,
    }, { date });
    ui.notifications.info(fmt("MULTICLOCK.NewClock.Created", { name: clock.name }));
    api.apps.openEditor?.(clock.id);
    return clock;
  } catch (err) {
    notifyError(err, "MULTICLOCK.NewClock.Failed");
    return null;
  }
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

export function registerManager(api) {
  api.apps.openManager = () => {
    if (!game.user.isGM) {
      ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
      return null;
    }
    const app = new ClockManager();
    app.render({ force: true });
    if (app.rendered) app.bringToFront?.();
    return app;
  };
  api.apps.newClock = () => openNewClockDialog(api);

  const refresh = foundry.utils.debounce(() => {
    const app = ClockManager.instance;
    if (app?.rendered) app.render();
  }, 150);
  Hooks.on(HOOKS.CLOCKS_CHANGED, refresh);
  Hooks.on(HOOKS.TIME_CHANGED, refresh);
  Hooks.on(HOOKS.ASSIGNMENT_CHANGED, refresh);
  // Assignment counts also change when flags are edited elsewhere (e.g. scene config)
  const onDocUpdate = (doc, changes) => {
    if (foundry.utils.hasProperty(changes ?? {}, `flags.${MODULE_ID}`)) refresh();
  };
  Hooks.on("updateActor", onDocUpdate);
  Hooks.on("updateScene", onDocUpdate);
  Hooks.on("deleteActor", refresh);
  Hooks.on("deleteScene", refresh);
}
