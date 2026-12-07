/**
 * Calendar Editor: one window per clock to edit the clock's settings and its whole calendar.
 *
 * The editor works on an in-memory draft (`#draft`, initialised from api.getClock(id)). Every form
 * change re-reads the form into the draft and re-renders so the previews follow; structural actions
 * (add/remove/move rows, presets, quick builder) mutate the draft directly. Nothing is written until
 * Save, which calls api.setCalendar (if the calendar changed) and api.updateClock.
 */
import { MODULE_ID, SETTINGS, HOOKS, TEMPLATES } from "../constants.mjs";
import { MOON_PHASES } from "../calendar/engine.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const TEMPLATE_ROOT = `${TEMPLATES}/editor`;
const ROW_CONTROLS = `${TEMPLATE_ROOT}/row-controls.hbs`;

/** Open editors by clock id */
const instances = new Map();

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

const getApi = () => game.modules.get(MODULE_ID)?.api;
const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

function escapeHtml(value) {
  const s = String(value ?? "");
  if (typeof foundry.utils.escapeHTML === "function") return foundry.utils.escapeHTML(s);
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

const isBlank = v => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Integer from a form value, or `fallback` when blank/invalid */
function int(value, fallback) {
  if (isBlank(value)) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** Number from a form value, or `fallback` when blank/invalid */
function num(value, fallback) {
  if (isBlank(value)) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const str = (value, fallback = "") => (value === null || value === undefined) ? fallback : String(value);

/** Checkbox value: FormDataExtended yields booleans; tolerate "on"/"true" and absence (= unchecked) */
const bool = value => value === true || value === "true" || value === "on" || value === 1;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** Round to at most `digits` decimals (for display of fractional hours/minutes) */
const round = (value, digits = 4) => {
  const f = 10 ** digits;
  return Math.round(Number(value) * f) / f;
};

/** Array from an array or an object keyed "0","1",… (what expandObject produces) */
function listFrom(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  return Object.keys(value)
    .filter(k => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map(k => value[k]);
}

/** Localized engine options (moon phases, durations, meridiem) */
function engineOptions() {
  const has = key => game.i18n.has?.(key);
  const l = (key, fallback) => (has(key) ? loc(key) : fallback);
  const moonPhaseNames = Object.fromEntries(MOON_PHASES.map(p => [p.key, l(`MULTICLOCK.Moon.${p.key}`, p.key)]));
  const unit = k => [l(`MULTICLOCK.Unit.${k}`, k), l(`MULTICLOCK.Unit.${k}s`, `${k}s`)];
  return {
    moonPhaseNames,
    durationLabels: { year: unit("year"), day: unit("day"), hour: unit("hour"), minute: unit("minute"), second: unit("second") },
    meridiem: { am: l("MULTICLOCK.Time.AM", "AM"), pm: l("MULTICLOCK.Time.PM", "PM") },
  };
}

function timeConvention() {
  try {
    return Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) === 12 ? 12 : 24;
  } catch {
    return 24;
  }
}

const TOKENS = ["weekday", "weekdayShort", "day", "dayPad", "dayOrdinal", "month", "monthShort", "monthNumber", "monthPad", "year", "era", "season"];
const WEEK_MODES = { continuous: "ModeContinuous", month: "ModeMonth", year: "ModeYear" };
const LISTS = ["weekdays", "months", "seasons", "moons"];

/* -------------------------------------------- */
/*  Application                                 */
/* -------------------------------------------- */

export class CalendarEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} options
   * @param {string} options.clockId
   */
  constructor({ clockId, ...options } = {}) {
    super(foundry.utils.mergeObject({ id: `multiclock-editor-${clockId}` }, options, { inplace: false }));
    this.clockId = clockId;
    this.#loadDraft();
  }

  static DEFAULT_OPTIONS = {
    classes: ["multiclock", "mc-editor"],
    tag: "form",
    window: {
      title: "MULTICLOCK.Editor.Title",
      icon: "fa-solid fa-calendar-pen",
      resizable: true,
      contentClasses: ["standard-form"],
    },
    position: { width: 680, height: 720 },
    form: {
      handler: CalendarEditor.#onSubmit,
      submitOnChange: false,
      closeOnSubmit: false,
    },
    actions: {
      addRow: CalendarEditor.#onAddRow,
      removeRow: CalendarEditor.#onRemoveRow,
      moveRowUp: CalendarEditor.#onMoveRowUp,
      moveRowDown: CalendarEditor.#onMoveRowDown,
      loadPreset: CalendarEditor.#onLoadPreset,
      buildMonths: CalendarEditor.#onBuildMonths,
      resetDraft: CalendarEditor.#onResetDraft,
      closeEditor: CalendarEditor.#onCloseEditor,
    },
  };

  static PARTS = {
    tabs: { template: "templates/generic/tab-navigation.hbs" },
    general: { template: `${TEMPLATE_ROOT}/general.hbs`, scrollable: [""] },
    time: { template: `${TEMPLATE_ROOT}/time.hbs`, scrollable: [""] },
    weekdays: { template: `${TEMPLATE_ROOT}/weekdays.hbs`, templates: [ROW_CONTROLS], scrollable: [""] },
    months: { template: `${TEMPLATE_ROOT}/months.hbs`, templates: [ROW_CONTROLS], scrollable: [""] },
    years: { template: `${TEMPLATE_ROOT}/years.hbs`, scrollable: [""] },
    seasons: { template: `${TEMPLATE_ROOT}/seasons.hbs`, templates: [ROW_CONTROLS], scrollable: [""] },
    moons: { template: `${TEMPLATE_ROOT}/moons.hbs`, templates: [ROW_CONTROLS], scrollable: [""] },
    format: { template: `${TEMPLATE_ROOT}/format.hbs`, scrollable: [""] },
    status: { template: `${TEMPLATE_ROOT}/status.hbs` },
    footer: { template: "templates/generic/form-footer.hbs" },
  };

  static TABS = {
    primary: {
      initial: "general",
      labelPrefix: "MULTICLOCK.Editor.Tabs",
      tabs: [
        { id: "general", icon: "fa-solid fa-sliders" },
        { id: "time", icon: "fa-solid fa-sun" },
        { id: "weekdays", icon: "fa-solid fa-calendar-week" },
        { id: "months", icon: "fa-solid fa-calendar-days" },
        { id: "years", icon: "fa-solid fa-hourglass-half" },
        { id: "seasons", icon: "fa-solid fa-leaf" },
        { id: "moons", icon: "fa-solid fa-moon" },
        { id: "format", icon: "fa-solid fa-font" },
      ],
    },
  };

  /** Part ids that are tab sections */
  static #TAB_PARTS = new Set(["general", "time", "weekdays", "months", "years", "seasons", "moons", "format"]);

  /* -------------------------------------------- */
  /*  State                                       */
  /* -------------------------------------------- */

  /** Editable clock fields + calendar (raw, un-normalized so rows can be empty while editing) */
  #draft = null;
  /** JSON of the clock definition the draft was last synced with */
  #syncedDef = "";
  /** Clock name at load time (for messages after deletion) */
  #lastName = "";
  /** Selected preset in the loader */
  #presetChoice = "";
  /** Quick builder inputs */
  #builder = { daysPerWeek: 7, weeksPerMonth: 4, monthsPerYear: 12, weekdays: false };
  /** Engine cache for the draft */
  #engineCache = { json: "", engine: null };
  #saving = false;
  #pointerActive = false;
  #renderPending = false;

  get clock() {
    return getApi()?.getClock(this.clockId) ?? null;
  }

  /** @override */
  get title() {
    const name = this.clock?.name ?? this.#lastName;
    return fmt("MULTICLOCK.Editor.Title", { name });
  }

  /* -------------------------------------------- */
  /*  Draft management                            */
  /* -------------------------------------------- */

  /** (Re)initialise the draft from the stored clock. @returns {boolean} false if the clock is gone */
  #loadDraft() {
    const api = getApi();
    const clock = api?.getClock(this.clockId);
    if (!clock) return false;
    const c = foundry.utils.deepClone(clock);
    const spm = api.getEngine(this.clockId)?.secondsPerMinute || 60;
    this.#draft = {
      name: c.name,
      color: c.color,
      icon: c.icon,
      description: c.description ?? "",
      hidden: !!c.hidden,
      playersCanAdvance: c.playersCanAdvance,
      announce: c.announce,
      announceMinutes: round((c.announceThreshold ?? 0) / spm),
      darknessSync: c.darknessSync !== false,
      realtime: { enabled: !!c.realtime?.enabled, rate: c.realtime?.rate ?? 1, pauseInCombat: c.realtime?.pauseInCombat !== false },
      calendar: c.calendar,
    };
    this.#lastName = c.name;
    this.#syncedDef = JSON.stringify(this.#clockDefinition(clock));
    if (!this.#presetChoice || !(this.#presetChoice in (api.presets ?? {}))) this.#presetChoice = Object.keys(api.presets ?? {})[0] ?? "";
    this.#initBuilder();
    return true;
  }

  /** Quick builder defaults derived from the draft */
  #initBuilder() {
    const cal = this.#draft.calendar;
    const daysPerWeek = Math.max(1, cal.weekdays?.length || 7);
    const regular = (cal.months ?? []).filter(m => !m.intercalary);
    const avg = regular.length ? regular.reduce((s, m) => s + (Number(m.days) || 0), 0) / regular.length : 28;
    this.#builder = {
      daysPerWeek,
      weeksPerMonth: Math.max(1, Math.round(avg / daysPerWeek)),
      monthsPerYear: Math.max(1, regular.length || 12),
      weekdays: false,
    };
  }

  /** A comparable definition of a stored clock (fields the editor can change) */
  #clockDefinition(clock) {
    const api = getApi();
    return {
      name: clock.name,
      color: clock.color,
      icon: clock.icon,
      description: clock.description ?? "",
      hidden: !!clock.hidden,
      playersCanAdvance: clock.playersCanAdvance,
      announce: clock.announce,
      announceThreshold: clock.announceThreshold ?? 0,
      darknessSync: clock.darknessSync !== false,
      realtime: { enabled: !!clock.realtime?.enabled, rate: Number(clock.realtime?.rate ?? 1), pauseInCombat: clock.realtime?.pauseInCombat !== false },
      calendar: api.normalizeCalendar(clock.calendar).calendar,
    };
  }

  /** The draft as it would be stored (same shape and key order as #clockDefinition) */
  #draftDefinition() {
    const api = getApi();
    const d = this.#draft;
    const calendar = api.normalizeCalendar(d.calendar).calendar;
    const engine = this.#engine();
    const clock = this.clock;
    return {
      name: String(d.name ?? "").trim() || calendar.name || "Clock",
      color: String(d.color || clock?.color || "#888888"),
      icon: String(d.icon || "").trim() || "fa-solid fa-clock",
      description: String(d.description ?? ""),
      hidden: !!d.hidden,
      playersCanAdvance: ["default", "enabled", "disabled"].includes(d.playersCanAdvance) ? d.playersCanAdvance : "default",
      announce: ["none", "gm", "all"].includes(d.announce) ? d.announce : "none",
      announceThreshold: Math.max(0, Math.round((Number(d.announceMinutes) || 0) * engine.secondsPerMinute)),
      darknessSync: !!d.darknessSync,
      realtime: { enabled: !!d.realtime.enabled, rate: Math.max(0, Number(d.realtime.rate) || 0), pauseInCombat: !!d.realtime.pauseInCombat },
      calendar,
    };
  }

  get isDirty() {
    if (!this.#draft) return false;
    return JSON.stringify(this.#draftDefinition()) !== this.#syncedDef;
  }

  /** CalendarEngine for the draft calendar (cached by content) */
  #engine() {
    const json = JSON.stringify(this.#draft.calendar);
    if (this.#engineCache.json !== json || !this.#engineCache.engine) {
      this.#engineCache = { json, engine: new (getApi().CalendarEngine)(this.#draft.calendar, engineOptions()) };
    }
    return this.#engineCache.engine;
  }

  /** The clock's current moment expressed in the draft calendar (same mapping as store.setCalendar keepDate) */
  #draftNow(engine) {
    const api = getApi();
    const oldEngine = api.getEngine(this.clockId);
    if (!oldEngine) return 0;
    const c = oldEngine.timeToComponents(api.getTime(this.clockId));
    const frac = c.secondsOfDay / oldEngine.secondsPerDay;
    const month = Math.min(c.month, engine.config.months.length - 1);
    const day = Math.min(c.day, Math.max(1, engine.daysInMonth(c.year, month)));
    return engine.componentsToTime({ year: c.year, month, day }) + Math.round(frac * engine.secondsPerDay);
  }

  /** Read the whole form into the draft */
  #readForm() {
    const form = this.element;
    if (!(form instanceof HTMLFormElement) || !this.#draft) return;
    const data = foundry.utils.expandObject(new foundry.applications.ux.FormDataExtended(form).object);
    const d = this.#draft;

    // UI-only state
    if ("presetChoice" in data) this.#presetChoice = str(data.presetChoice, this.#presetChoice);
    if (data.builder) {
      const b = data.builder;
      this.#builder = {
        daysPerWeek: Math.max(1, int(b.daysPerWeek, this.#builder.daysPerWeek)),
        weeksPerMonth: Math.max(1, int(b.weeksPerMonth, this.#builder.weeksPerMonth)),
        monthsPerYear: Math.max(1, int(b.monthsPerYear, this.#builder.monthsPerYear)),
        weekdays: bool(b.weekdays),
      };
    }

    // Clock fields
    if ("name" in data) d.name = str(data.name);
    if ("color" in data) d.color = str(data.color, d.color) || d.color;
    if ("icon" in data) d.icon = str(data.icon).trim();
    if ("description" in data) d.description = str(data.description);
    if ("playersCanAdvance" in data) d.playersCanAdvance = str(data.playersCanAdvance, "default");
    if ("announce" in data) d.announce = str(data.announce, "none");
    if ("announceMinutes" in data) d.announceMinutes = Math.max(0, num(data.announceMinutes, 0));
    // Checkboxes: absent means unchecked
    d.hidden = bool(data.hidden);
    d.darknessSync = bool(data.darknessSync);
    const rt = data.realtime ?? {};
    d.realtime = {
      enabled: bool(rt.enabled),
      rate: Math.max(0, num(rt.rate, d.realtime.rate)),
      pauseInCombat: bool(rt.pauseInCombat),
    };

    if (data.calendar) d.calendar = this.#readCalendar(data.calendar, d.calendar);
  }

  /** Merge expanded form data over the previous draft calendar, coercing types */
  #readCalendar(src, prev) {
    const t = src.time ?? {};
    const pt = prev.time ?? {};
    const time = {
      hoursPerDay: int(t.hoursPerDay, pt.hoursPerDay ?? 24),
      minutesPerHour: int(t.minutesPerHour, pt.minutesPerHour ?? 60),
      secondsPerMinute: int(t.secondsPerMinute, pt.secondsPerMinute ?? 60),
      secondsPerRound: Math.max(0, int(t.secondsPerRound, pt.secondsPerRound ?? 6)),
    };

    const rows = (key, map) => (key in src) ? listFrom(src[key]).map((row, i) => map(row ?? {}, (prev[key] ?? [])[i] ?? {}, i)) : (prev[key] ?? []);

    const weekdays = rows("weekdays", (w, p) => ({
      name: str(w.name, p.name ?? ""),
      abbreviation: str(w.abbreviation, p.abbreviation ?? ""),
      isRestDay: bool(w.isRestDay),
    }));

    const months = rows("months", (m, p) => ({
      name: str(m.name, p.name ?? ""),
      abbreviation: str(m.abbreviation, p.abbreviation ?? ""),
      days: Math.max(0, int(m.days, p.days ?? 30)),
      leapDays: isBlank(m.leapDays) ? null : Math.max(0, int(m.leapDays, 0)),
      intercalary: bool(m.intercalary),
    }));

    const ly = src.leapYear ?? {};
    const pl = prev.leapYear ?? {};
    const leapYear = {
      enabled: bool(ly.enabled),
      interval: Math.max(1, int(ly.interval, pl.interval ?? 4)),
      start: int(ly.start, pl.start ?? 0),
      skipInterval: Math.max(0, int(ly.skipInterval, 0)),
      unskipInterval: Math.max(0, int(ly.unskipInterval, 0)),
    };

    const y = src.years ?? {};
    const py = prev.years ?? {};
    const years = {
      yearZero: int(y.yearZero, py.yearZero ?? 0),
      era: ("era" in y) ? str(y.era).trim() : (py.era ?? ""),
      eraBefore: ("eraBefore" in y) ? str(y.eraBefore).trim() : (py.eraBefore ?? ""),
      direction: ("direction" in y) ? (y.direction === "down" ? "down" : "up") : (py.direction ?? "up"),
    };

    const w = src.weeks ?? {};
    const pw = prev.weeks ?? {};
    const weeks = {
      firstWeekday: Math.max(0, int(w.firstWeekday, pw.firstWeekday ?? 0)),
      mode: Object.hasOwn(WEEK_MODES, w.mode) ? w.mode : (pw.mode ?? "continuous"),
    };

    const seasons = rows("seasons", (s, p) => ({
      name: str(s.name, p.name ?? ""),
      month: Math.max(0, int(s.month, p.month ?? 0)),
      day: Math.max(1, int(s.day, p.day ?? 1)),
      icon: str(s.icon, p.icon ?? "").trim(),
    }));

    const dl = src.daylight ?? {};
    const pd = prev.daylight ?? {};
    const daylight = {
      dawn: isBlank(dl.dawn) ? null : num(dl.dawn, null),
      dusk: isBlank(dl.dusk) ? null : num(dl.dusk, null),
      variation: clamp(num(dl.variation, pd.variation ?? 0), 0, 0.9),
      peakMonth: Math.max(0, int(dl.peakMonth, pd.peakMonth ?? 0)),
      peakDay: Math.max(1, int(dl.peakDay, pd.peakDay ?? 1)),
      twilight: isBlank(dl.twilight) ? null : Math.max(0, num(dl.twilight, 0)),
    };

    const moons = rows("moons", (m, p) => ({
      name: str(m.name, p.name ?? ""),
      cycle: Math.max(0.01, num(m.cycle, p.cycle ?? 29.53)),
      offset: num(m.offset, p.offset ?? 0),
      color: str(m.color, p.color ?? "#e0e0e0") || "#e0e0e0",
    }));

    const f = src.format ?? {};
    const pf = prev.format ?? {};
    const format = {
      date: ("date" in f) ? str(f.date) : (pf.date ?? ""),
      intercalaryDate: ("intercalaryDate" in f) ? str(f.intercalaryDate) : (pf.intercalaryDate ?? ""),
      short: ("short" in f) ? str(f.short) : (pf.short ?? ""),
    };

    return {
      name: ("name" in src) ? str(src.name) : (prev.name ?? ""),
      time, weekdays, months, leapYear, years, weeks, seasons, daylight, moons, format,
    };
  }

  /** Keep month/weekday references valid after structural changes */
  #clampReferences() {
    const cal = this.#draft.calendar;
    const nMonths = cal.months.length;
    const nWeekdays = cal.weekdays.length;
    const lastMonth = Math.max(0, nMonths - 1);
    for (const s of cal.seasons) s.month = clamp(Number(s.month) || 0, 0, lastMonth);
    cal.daylight.peakMonth = clamp(Number(cal.daylight.peakMonth) || 0, 0, lastMonth);
    cal.weeks.firstWeekday = clamp(Number(cal.weeks.firstWeekday) || 0, 0, Math.max(0, nWeekdays - 1));
  }

  /**
   * Remap month/weekday index references after rows were moved or removed.
   * @param {string} list
   * @param {(index: number) => number} map  new index for an old index (-1 when removed)
   */
  #remapReferences(list, map) {
    const cal = this.#draft.calendar;
    const fix = i => {
      const j = map(Number(i) || 0);
      return j < 0 ? Number(i) || 0 : j;
    };
    if (list === "months") {
      for (const s of cal.seasons) s.month = fix(s.month);
      cal.daylight.peakMonth = fix(cal.daylight.peakMonth);
    } else if (list === "weekdays") {
      cal.weeks.firstWeekday = fix(cal.weeks.firstWeekday);
    }
    this.#clampReferences();
  }

  /** Re-render now, or right after the current click finished (so the click isn't lost to a re-render) */
  #requestRender() {
    if (!this.rendered) return;
    if (this.#pointerActive) {
      this.#renderPending = true;
      return;
    }
    this.render();
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = getApi();
    if (!this.#draft) this.#loadDraft();
    const d = this.#draft;
    const cal = d.calendar;
    const engine = this.#engine();
    const convention = timeConvention();
    const now = this.#draftNow(engine);
    const nowComps = engine.timeToComponents(now);
    const hpd = engine.hoursPerDay;

    const option = (value, label, selected) => ({ value, label, selected: String(value) === String(selected) });
    const monthOptions = selected => cal.months.map((m, i) => option(i, m.name || fmt("MULTICLOCK.Editor.Row.NewMonth", { n: i + 1 }), selected));

    // General
    let worldDefault = false;
    try { worldDefault = !!game.settings.get(MODULE_ID, SETTINGS.PLAYERS_CAN_ADVANCE); } catch { /* not registered */ }
    const playersOptions = [
      option("default", fmt("MULTICLOCK.Editor.General.PlayersDefault", { value: loc(worldDefault ? "MULTICLOCK.Editor.General.Enabled" : "MULTICLOCK.Editor.General.Disabled") }), d.playersCanAdvance),
      option("enabled", loc("MULTICLOCK.Editor.General.Enabled"), d.playersCanAdvance),
      option("disabled", loc("MULTICLOCK.Editor.General.Disabled"), d.playersCanAdvance),
    ];
    const announceOptions = [
      option("none", loc("MULTICLOCK.Editor.General.AnnounceNone"), d.announce),
      option("gm", loc("MULTICLOCK.Editor.General.AnnounceGM"), d.announce),
      option("all", loc("MULTICLOCK.Editor.General.AnnounceAll"), d.announce),
    ];
    const presetOptions = Object.entries(api.presets ?? {}).map(([id, p]) => option(id, p.name, this.#presetChoice));

    // Time / daylight
    const autoNum = n => String(round(n, 2));
    const daylight = {
      dawn: cal.daylight.dawn === null ? "" : round(cal.daylight.dawn),
      dusk: cal.daylight.dusk === null ? "" : round(cal.daylight.dusk),
      twilight: cal.daylight.twilight === null ? "" : round(cal.daylight.twilight),
      variation: cal.daylight.variation ?? 0,
      variationLabel: `${Math.round((cal.daylight.variation ?? 0) * 100)}%`,
      peakMonth: cal.daylight.peakMonth,
      peakDay: cal.daylight.peakDay,
      autoDawn: autoNum(hpd * 0.25),
      autoDusk: autoNum(hpd * 0.75),
      autoTwilight: autoNum(hpd / 48),
      monthOptions: monthOptions(cal.daylight.peakMonth),
    };
    const daylightRows = this.#daylightRows(engine, nowComps, convention);

    // Weekdays
    const weekdayRows = cal.weekdays.map((w, i, arr) => ({ ...w, index: i, isFirst: i === 0, isLast: i === arr.length - 1 }));
    const firstWeekdayOptions = cal.weekdays.map((w, i) => option(i, w.name || fmt("MULTICLOCK.Editor.Row.NewWeekday", { n: i + 1 }), cal.weeks.firstWeekday));
    const weekModeOptions = Object.entries(WEEK_MODES).map(([value, key]) => option(value, loc(`MULTICLOCK.Editor.Weekdays.${key}`), cal.weeks.mode));
    const weekModeHint = loc(`MULTICLOCK.Editor.Weekdays.${WEEK_MODES[cal.weeks.mode] ?? "ModeContinuous"}Hint`);

    // Months
    const monthRows = cal.months.map((m, i, arr) => ({
      ...m,
      leapDays: m.leapDays ?? "",
      index: i,
      isFirst: i === 0,
      isLast: i === arr.length - 1,
    }));
    const leapDiffers = engine.config.leapYear.enabled && engine.leapYearDays !== engine.normalYearDays;
    const yearSummary = {
      normal: fmt("MULTICLOCK.Editor.Months.Normal", { days: engine.normalYearDays }),
      leap: leapDiffers ? fmt("MULTICLOCK.Editor.Months.Leap", { days: engine.leapYearDays }) : "",
      count: fmt("MULTICLOCK.Editor.Months.Count", { months: cal.months.length, weeks: cal.weekdays.length }),
      intercalary: engine.normalIntercalary ? fmt("MULTICLOCK.Editor.Months.IntercalaryDays", { days: engine.normalIntercalary }) : "",
    };

    // Years
    const leapYears = this.#nextLeapYears(engine, nowComps.year);

    // Seasons
    const seasonRows = cal.seasons.map((s, i, arr) => ({
      ...s,
      index: i,
      isFirst: i === 0,
      isLast: i === arr.length - 1,
      monthOptions: monthOptions(s.month),
    }));
    const currentSeason = nowComps.season >= 0 ? engine.config.seasons[nowComps.season]?.name : "";

    // Moons
    const phases = engine.moonPhases(now);
    const moonRows = cal.moons.map((m, i, arr) => ({
      ...m,
      index: i,
      isFirst: i === 0,
      isLast: i === arr.length - 1,
      phase: phases[i] ? `${phases[i].icon} ${phases[i].label}` : "",
    }));

    // Format
    const tokenValues = engine.tokens(nowComps, { convention });
    const tokens = TOKENS.map(key => ({
      token: `{${key}}`,
      label: loc(`MULTICLOCK.Editor.Format.Token.${key}`),
      example: tokenValues[key] ?? "",
    }));
    const formatPreview = {
      date: engine.formatDate(nowComps, { convention }),
      short: engine.formatShortDate(nowComps, { convention }),
      intercalary: this.#intercalaryPreview(engine, nowComps.year, convention),
    };

    // Status
    const errors = engine.errors.map(code => {
      const key = `MULTICLOCK.Editor.Errors.${code}`;
      return game.i18n.has(key) ? loc(key) : fmt("MULTICLOCK.Editor.Errors.unknown", { code });
    });
    const warnings = engine.warnings.map(code => {
      const key = `MULTICLOCK.Editor.Warnings.${code}`;
      return game.i18n.has(key) ? loc(key) : fmt("MULTICLOCK.Editor.Warnings.unknown", { code });
    });

    return Object.assign(context, {
      tabs: this._prepareTabs("primary"),
      draft: d,
      cal,
      iconPreview: d.icon || "fa-solid fa-clock",
      playersOptions,
      announceOptions,
      presetOptions,
      hasPresets: presetOptions.length > 0,
      daylight,
      daylightRows,
      weekdayRows,
      firstWeekdayOptions,
      weekModeOptions,
      weekModeHint,
      firstWeekdayHint: fmt("MULTICLOCK.Editor.Weekdays.FirstWeekdayHint", { year: cal.years?.yearZero ?? 0 }),
      monthRows,
      yearSummary,
      builder: this.#builder,
      leapYears,
      leapEnabled: !!cal.leapYear.enabled,
      seasonRows,
      currentSeason,
      moonRows,
      tokens,
      formatPreview,
      now: {
        date: engine.formatDate(nowComps, { convention }),
        time: engine.formatTime(nowComps, { convention, seconds: false }),
      },
      errors,
      warnings,
      hasErrors: errors.length > 0,
      hasWarnings: warnings.length > 0,
      dirty: this.isDirty,
    });
  }

  /** @override */
  async _preparePartContext(partId, context, options) {
    context = await super._preparePartContext(partId, context, options);
    if (CalendarEditor.#TAB_PARTS.has(partId)) context.tab = context.tabs?.[partId];
    if (partId === "footer") {
      context.buttons = [
        { type: "submit", icon: "fa-solid fa-floppy-disk", label: "MULTICLOCK.Editor.Footer.Save", disabled: context.hasErrors },
        { type: "button", action: "resetDraft", icon: "fa-solid fa-arrow-rotate-left", label: "MULTICLOCK.Editor.Footer.Reset" },
        { type: "button", action: "closeEditor", icon: "fa-solid fa-xmark", label: "MULTICLOCK.Editor.Footer.Close" },
      ];
    }
    return context;
  }

  /** Midnight/dawn/noon/dusk for today and (with seasonal variation) the longest and shortest days */
  #daylightRows(engine, nowComps, convention) {
    const spd = engine.secondsPerDay;
    const row = (labelKey, time) => {
      const start = engine.startOfDay(time);
      const comps = engine.timeToComponents(start);
      const d = engine.daylight(comps);
      const at = s => engine.formatTime(start + s, { convention, seconds: false });
      return {
        label: loc(labelKey),
        date: engine.formatShortDate(comps, { convention }),
        midnight: at(d.midnight),
        dawn: at(d.dawn),
        noon: at(d.noon),
        dusk: at(d.dusk),
        length: engine.formatDuration(Math.max(0, d.dusk - d.dawn), { maxTerms: 2 }),
      };
    };
    const rows = [row("MULTICLOCK.Editor.Time.Today", nowComps.time)];
    const c = engine.config;
    if (c.daylight.variation > 0) {
      const year = nowComps.year;
      const month = clamp(c.daylight.peakMonth, 0, c.months.length - 1);
      const day = clamp(c.daylight.peakDay, 1, Math.max(1, engine.daysInMonth(year, month)));
      const peak = engine.componentsToTime({ year, month, day });
      rows.push(row("MULTICLOCK.Editor.Time.Longest", peak));
      rows.push(row("MULTICLOCK.Editor.Time.Shortest", peak + (Math.floor(engine.daysInYear(year) / 2) * spd)));
    }
    return rows;
  }

  /** Up to 8 leap years from `fromYear` (inclusive) */
  #nextLeapYears(engine, fromYear) {
    const ly = engine.config.leapYear;
    if (!ly.enabled) return { enabled: false, years: [], none: "" };
    const years = [];
    const span = 20000;
    // Upcoming years in time order (displayed years go down in a calendar that counts down)
    for (let i = 0, y = fromYear; i < span && years.length < 8; i++, y = engine.shiftYear(y)) {
      if (engine.isLeapYear(y)) {
        const { year, era } = engine.formatYear(y);
        years.push({ year: era ? `${year} ${era}` : year, current: y === fromYear });
      }
    }
    return { enabled: true, years, none: years.length ? "" : fmt("MULTICLOCK.Editor.Years.None", { years: span }) };
  }

  /** Formatted first intercalary day of `year`, or "" if the calendar has none */
  #intercalaryPreview(engine, year, convention) {
    const months = engine.config.months;
    for (const y of [0, 1, 2, 3, 4].map(n => engine.shiftYear(year, n))) {
      for (let i = 0; i < months.length; i++) {
        if (!months[i].intercalary || engine.daysInMonth(y, i) < 1) continue;
        return engine.formatDate(engine.componentsToTime({ year: y, month: i, day: 1 }), { convention });
      }
    }
    return "";
  }

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    // A form change re-renders the window; if that happens between pointerdown and click, the click is lost.
    // Defer change-driven renders until the pointer is released (after the click has been dispatched).
    this.element.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      this.#pointerActive = true;
      const doc = this.element?.ownerDocument ?? document;
      const release = () => {
        doc.removeEventListener("pointerup", release, true);
        doc.removeEventListener("pointercancel", release, true);
        this.#pointerActive = false;
        setTimeout(() => {
          if (!this.#renderPending) return;
          this.#renderPending = false;
          if (this.rendered) this.render();
        }, 0);
      };
      doc.addEventListener("pointerup", release, true);
      doc.addEventListener("pointercancel", release, true);
    }, true);
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if (!options.isFirstRender && this.window?.title) this.window.title.textContent = this.title;
    // Live label for the seasonal variation slider
    const slider = this.element.querySelector("input[name='calendar.daylight.variation']");
    const output = this.element.querySelector("[data-variation-output]");
    if (slider && output) slider.addEventListener("input", () => { output.textContent = `${Math.round(Number(slider.value) * 100)}%`; });
  }

  /** @override */
  _onChangeForm(formConfig, event) {
    super._onChangeForm(formConfig, event);
    if (event?.target?.closest?.("[data-no-refresh]")) return;
    this.#readForm();
    this.#requestRender();
  }

  /** @override */
  _onClose(options) {
    super._onClose(options);
    if (instances.get(this.clockId) === this) instances.delete(this.clockId);
  }

  /* -------------------------------------------- */
  /*  External changes                            */
  /* -------------------------------------------- */

  /** Called when clock definitions changed (any client) */
  _onClocksChanged() {
    if (!this.rendered || this.#saving) return;
    const clock = this.clock;
    if (!clock) {
      ui.notifications.warn(fmt("MULTICLOCK.Editor.Deleted", { name: this.#lastName }));
      this.close();
      return;
    }
    const def = JSON.stringify(this.#clockDefinition(clock));
    if (def === this.#syncedDef) {
      // Only the time moved (unlinked clocks report time changes as definition changes)
      this.render({ parts: ["status"] });
      return;
    }
    const wasDirty = this.isDirty;
    this.#lastName = clock.name;
    if (!wasDirty) {
      this.#loadDraft();
      this.#requestRender();
    } else {
      this.#syncedDef = def;
      this.render({ parts: ["status"] });
    }
  }

  /** Called when this clock's time changed */
  _onTimeChanged() {
    if (this.rendered && !this.#saving) this.render({ parts: ["status"] });
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  static #rowTarget(target) {
    const list = target.closest("[data-list]")?.dataset.list;
    const index = Number(target.closest("[data-index]")?.dataset.index);
    return { list: LISTS.includes(list) ? list : null, index };
  }

  static #onAddRow(event, target) {
    this.#readForm();
    const list = target.closest("[data-list]")?.dataset.list;
    if (!LISTS.includes(list)) return;
    const cal = this.#draft.calendar;
    const rows = cal[list];
    const n = rows.length + 1;
    switch (list) {
      case "weekdays":
        rows.push({ name: fmt("MULTICLOCK.Editor.Row.NewWeekday", { n }), abbreviation: "", isRestDay: false });
        break;
      case "months": {
        const last = [...rows].reverse().find(m => !m.intercalary);
        rows.push({ name: fmt("MULTICLOCK.Editor.Row.NewMonth", { n }), abbreviation: "", days: last?.days ?? 30, leapDays: null, intercalary: false });
        break;
      }
      case "seasons":
        rows.push({ name: fmt("MULTICLOCK.Editor.Row.NewSeason", { n }), month: 0, day: 1, icon: "" });
        break;
      case "moons":
        rows.push({ name: fmt("MULTICLOCK.Editor.Row.NewMoon", { n }), cycle: 29.53, offset: 0, color: "#d8d8e8" });
        break;
    }
    this.#clampReferences();
    this.render();
  }

  static #onRemoveRow(event, target) {
    this.#readForm();
    const { list, index } = CalendarEditor.#rowTarget(target);
    const rows = list ? this.#draft.calendar[list] : null;
    if (!rows || !Number.isInteger(index) || index < 0 || index >= rows.length) return;
    rows.splice(index, 1);
    this.#remapReferences(list, i => (i < index ? i : (i > index ? i - 1 : -1)));
    this.render();
  }

  static #onMoveRowUp(event, target) {
    this.#moveRow(target, -1);
  }

  static #onMoveRowDown(event, target) {
    this.#moveRow(target, 1);
  }

  #moveRow(target, dir) {
    this.#readForm();
    const { list, index } = CalendarEditor.#rowTarget(target);
    const rows = list ? this.#draft.calendar[list] : null;
    if (!rows || !Number.isInteger(index)) return;
    const j = index + dir;
    if (index < 0 || j < 0 || index >= rows.length || j >= rows.length) return;
    [rows[index], rows[j]] = [rows[j], rows[index]];
    this.#remapReferences(list, i => (i === index ? j : (i === j ? index : i)));
    this.render();
  }

  static async #onLoadPreset() {
    this.#readForm();
    const api = getApi();
    const id = this.#presetChoice;
    const preset = api.presets?.[id];
    if (!preset) return;
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.Editor.General.LoadPresetTitle", icon: "fa-solid fa-calendar-plus" },
      content: `<p>${fmt("MULTICLOCK.Editor.General.LoadPresetContent", { preset: escapeHtml(preset.name) })}</p>`,
      rejectClose: false,
      modal: true,
    });
    if (!ok || !this.#draft) return;
    this.#draft.calendar = api.getPreset(id).calendar;
    this.#initBuilder();
    this.render();
  }

  static async #onBuildMonths() {
    this.#readForm();
    const api = getApi();
    const b = this.#builder;
    const days = b.daysPerWeek * b.weeksPerMonth;
    const content = fmt("MULTICLOCK.Editor.Months.BuildContent", {
      weekdays: b.weekdays ? loc("MULTICLOCK.Editor.Months.BuildContentWeekdays") : "",
      months: b.monthsPerYear,
      days,
    });
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.Editor.Months.BuildTitle", icon: "fa-solid fa-wand-magic-sparkles" },
      content: `<p>${content}</p>`,
      rejectClose: false,
      modal: true,
    });
    if (!ok || !this.#draft) return;
    const cal = this.#draft.calendar;
    const generated = api.buildUniformCalendar({
      ...cal.time,
      daysPerWeek: b.daysPerWeek,
      weeksPerMonth: b.weeksPerMonth,
      monthsPerYear: b.monthsPerYear,
    });
    cal.months = generated.months;
    if (b.weekdays) cal.weekdays = generated.weekdays;
    this.#clampReferences();
    this.render();
  }

  static async #onResetDraft() {
    if (this.isDirty) {
      const ok = await DialogV2.confirm({
        window: { title: "MULTICLOCK.Editor.Reset.Title", icon: "fa-solid fa-arrow-rotate-left" },
        content: `<p>${loc("MULTICLOCK.Editor.Reset.Content")}</p>`,
        rejectClose: false,
        modal: true,
      });
      if (!ok) return;
    }
    if (!this.#loadDraft()) {
      ui.notifications.warn(fmt("MULTICLOCK.Editor.Deleted", { name: this.#lastName }));
      this.close();
      return;
    }
    this.render();
  }

  static async #onCloseEditor() {
    this.#readForm();
    if (this.isDirty) {
      const ok = await DialogV2.confirm({
        window: { title: "MULTICLOCK.Editor.Reset.Title", icon: "fa-solid fa-xmark" },
        content: `<p>${loc("MULTICLOCK.Editor.Reset.Content")}</p>`,
        rejectClose: false,
        modal: true,
      });
      if (!ok) return;
    }
    this.close();
  }

  /** Save the draft */
  static async #onSubmit(event, form, formData) {
    if (this.#saving) return;
    this.#readForm();
    const api = getApi();
    const clock = this.clock;
    if (!clock) {
      ui.notifications.warn(fmt("MULTICLOCK.Editor.Deleted", { name: this.#lastName }));
      this.close();
      return;
    }
    if (!game.user.isGM) {
      ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
      return;
    }
    const engine = this.#engine();
    if (engine.errors.length) {
      ui.notifications.error(loc("MULTICLOCK.Editor.SaveBlocked"));
      return;
    }
    const def = this.#draftDefinition();
    const current = this.#clockDefinition(clock);
    const calendarChanged = JSON.stringify(def.calendar) !== JSON.stringify(current.calendar);
    const { calendar, ...changes } = def;
    this.#saving = true;
    try {
      if (calendarChanged) await api.setCalendar(this.clockId, calendar, { keepDate: true });
      await api.updateClock(this.clockId, changes);
      ui.notifications.info(fmt("MULTICLOCK.Editor.Saved", { name: changes.name }));
    } catch (err) {
      console.error(`${MODULE_ID} | saving clock ${this.clockId} failed`, err);
      ui.notifications.error(loc("MULTICLOCK.Editor.SaveFailed"));
      return;
    } finally {
      this.#saving = false;
    }
    if (!this.#loadDraft()) {
      this.close();
      return;
    }
    this.render();
  }
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

export function registerEditor(api) {
  api.apps.openEditor = (clockId) => {
    if (!game.user.isGM) {
      ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
      return null;
    }
    clockId ??= api.store.defaultId;
    if (!api.store.has(clockId)) {
      ui.notifications.warn(loc("MULTICLOCK.Editor.Unknown"));
      return null;
    }
    let app = instances.get(clockId);
    if (!app) {
      app = new CalendarEditor({ clockId });
      instances.set(clockId, app);
    }
    app.render({ force: true });
    if (app.rendered) app.bringToFront?.();
    return app;
  };

  Hooks.on(HOOKS.CLOCKS_CHANGED, () => {
    for (const app of [...instances.values()]) app._onClocksChanged();
  });
  Hooks.on(HOOKS.TIME_CHANGED, (clockId) => {
    instances.get(clockId)?._onTimeChanged();
  });
}
