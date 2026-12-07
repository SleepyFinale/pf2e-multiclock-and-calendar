/**
 * Calendar view: a month grid for one clock with moons, events and GM event editing.
 */
import { MODULE_ID, SETTINGS, TEMPLATES } from "../constants.mjs";
import { eventsOnDay, eventOriginDay, eventTimeOnDay, nextOccurrence } from "../calendar/events.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/** Open instances by clock id */
const instances = new Map();

/** Event chips shown inside one grid cell before "+N" */
const MAX_CELL_EVENTS = 2;

/** Number of upcoming occurrences listed */
const UPCOMING_COUNT = 5;

const REPEATS = ["none", "yearly", "monthly", "weekly", "daily"];

const REPEAT_ICONS = {
  yearly: "fa-solid fa-calendar-day",
  monthly: "fa-solid fa-calendar-week",
  weekly: "fa-solid fa-repeat",
  daily: "fa-solid fa-arrows-rotate",
};

function getApi() {
  return game.modules.get(MODULE_ID)?.api;
}

function escapeHtml(value) {
  const s = String(value ?? "");
  if (typeof foundry.utils.escapeHTML === "function") return foundry.utils.escapeHTML(s);
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function toInt(value, fallback) {
  if (value === "" || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function notifyError(err) {
  console.error(`${MODULE_ID} |`, err);
  ui.notifications.error(err?.message ?? String(err));
}

function convention() {
  return Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) || 24;
}

/** Can the current user view this clock's calendar? */
function canView(api, clockId) {
  if (!api?.store?.has(clockId)) return false;
  if (game.user.isGM) return true;
  return (api.visibleClockIds() ?? []).includes(clockId);
}

export class CalendarView extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} options
   * @param {string} options.clockId
   */
  constructor({ clockId, ...options } = {}) {
    super(foundry.utils.mergeObject({ id: `multiclock-calendar-${clockId}` }, options, { inplace: false }));
    this.clockId = clockId;
    this.#goToToday();
  }

  static DEFAULT_OPTIONS = {
    classes: ["multiclock", "mc-calendar"],
    tag: "div",
    window: {
      title: "MULTICLOCK.Calendar.Title",
      icon: "fa-solid fa-calendar-days",
      resizable: true,
      minimizable: true,
    },
    position: { width: 560, height: "auto" },
    actions: {
      prevMonth: CalendarView.#onPrevMonth,
      nextMonth: CalendarView.#onNextMonth,
      prevYear: CalendarView.#onPrevYear,
      nextYear: CalendarView.#onNextYear,
      today: CalendarView.#onToday,
      selectDay: CalendarView.#onSelectDay,
      setDateToDay: CalendarView.#onSetDateToDay,
      addEvent: CalendarView.#onAddEvent,
      editEvent: CalendarView.#onEditEvent,
      deleteEvent: CalendarView.#onDeleteEvent,
      gotoEvent: CalendarView.#onGotoEvent,
    },
  };

  static PARTS = {
    body: { template: `${TEMPLATES}/hud/calendar-view.hbs`, scrollable: [".mc-cal-scroll"] },
  };

  /** Displayed year and month (0-based) */
  #year = 0;
  #month = 0;

  /** Selected day {year, month, day} or null */
  #selected = null;

  #hooks = [];

  #debouncedRender = foundry.utils.debounce(() => {
    if (this.rendered) this.render();
  }, 100);

  get clock() {
    return getApi()?.getClock(this.clockId) ?? null;
  }

  get engine() {
    return getApi()?.getEngine(this.clockId) ?? null;
  }

  /** @override */
  get title() {
    const base = game.i18n.localize("MULTICLOCK.Calendar.Title");
    const name = this.clock?.name;
    return name ? `${base}: ${name}` : base;
  }

  /* -------------------------------------------- */
  /*  Navigation state                            */
  /* -------------------------------------------- */

  #goToToday() {
    const comps = getApi()?.getComponents(this.clockId);
    if (!comps) return;
    this.#year = comps.year;
    this.#month = comps.month;
    this.#selected = { year: comps.year, month: comps.month, day: comps.day };
  }

  /** Move the view by whole months (wrapping years) */
  #shiftMonth(delta) {
    const engine = this.engine;
    if (!engine) return;
    const n = engine.config.months.length;
    const index = this.#month + delta;
    this.#year = engine.shiftYear(this.#year, Math.floor(index / n));
    this.#month = ((index % n) + n) % n;
  }

  /** Keep the displayed month valid after a calendar change */
  #clampView() {
    const engine = this.engine;
    if (!engine) return;
    const n = engine.config.months.length;
    this.#month = Math.min(Math.max(0, this.#month), n - 1);
    if (this.#selected) {
      const s = this.#selected;
      if (s.month >= n || s.day > engine.daysInMonth(s.year, s.month)) this.#selected = null;
    }
  }

  /* -------------------------------------------- */
  /*  Context                                     */
  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = getApi();
    const clock = this.clock;
    const engine = this.engine;
    if (!clock || !engine) return Object.assign(context, { missing: true });

    this.#clampView();
    const i18n = game.i18n;
    const isGM = game.user.isGM;
    const conv = convention();
    const cfg = engine.config;
    const now = api.getTime(this.clockId);
    const today = engine.timeToComponents(now);
    const events = (clock.events ?? []).filter(e => isGM || e.visibility === "players");

    const year = this.#year;
    const month = this.#month;
    const grid = engine.monthGrid(year, month);
    const W = engine.daysPerWeek;
    const sel = this.#selected;
    const isSelectedMonth = !!sel && sel.year === year && sel.month === month;

    const formatEvent = (event, time, allDay) => {
      const timeLabel = allDay ? i18n.localize("MULTICLOCK.Calendar.AllDay") : engine.formatTime(time, { convention: conv, seconds: false });
      const tooltipParts = [`${timeLabel} — ${event.title}`];
      if (event.description) tooltipParts.push(event.description);
      return {
        id: event.id,
        title: event.title,
        description: event.description,
        color: event.color || "",
        time: timeLabel,
        allDay,
        past: time < now && !(allDay && time + engine.secondsPerDay > now),
        gmOnly: isGM && event.visibility !== "players",
        repeatIcon: REPEAT_ICONS[event.repeat] ?? "",
        repeatLabel: event.repeat !== "none" ? i18n.localize(`MULTICLOCK.Calendar.Repeat.${event.repeat}`) : "",
        announce: !!event.announce,
        tooltip: tooltipParts.join("\n"),
      };
    };

    // Days of the displayed month
    const monthEvents = [];
    const days = grid.days.map(d => {
      const comps = engine.timeToComponents(d.time);
      const dayEvents = eventsOnDay(events, engine, comps, { includeGM: isGM }).map(o => formatEvent(o.event, o.time, o.allDay));
      const isToday = today.year === year && today.month === month && today.day === d.day;
      const label = engine.formatDate(comps, { convention: conv });
      for (const ev of dayEvents) monthEvents.push({ ...ev, day: d.day, dateLabel: engine.formatShortDate(comps, { convention: conv }), dayTooltip: label });
      const moons = d.moons ?? [];
      return {
        day: d.day,
        label,
        weekday: d.weekday,
        isRestDay: d.isRestDay,
        isToday,
        isSelected: isSelectedMonth && sel.day === d.day,
        isPast: d.time + engine.secondsPerDay <= now,
        moon: moons[0]?.icon ?? "",
        moonTooltip: moons.map(m => `${m.name}: ${m.label}`).join("\n"),
        events: dayEvents.slice(0, MAX_CELL_EVENTS),
        more: Math.max(0, dayEvents.length - MAX_CELL_EVENTS),
        moreLabel: dayEvents.length > MAX_CELL_EVENTS
          ? i18n.format("MULTICLOCK.Calendar.More", { n: dayEvents.length - MAX_CELL_EVENTS })
          : "",
        eventCount: dayEvents.length,
        allEvents: dayEvents,
      };
    });

    const leading = grid.intercalary ? 0 : Math.min(grid.leading, Math.max(0, W - 1));
    const trailing = grid.intercalary ? 0 : ((W - ((leading + days.length) % W)) % W);
    const weekdays = cfg.weekdays.map(w => ({
      abbr: w.abbreviation || w.name.slice(0, 3),
      name: w.name,
      isRestDay: !!w.isRestDay,
    }));

    // Selected day panel
    let selectedDay = null;
    if (isSelectedMonth) {
      const d = days.find(x => x.day === sel.day);
      if (d) {
        selectedDay = {
          day: d.day,
          label: d.label,
          isToday: d.isToday,
          events: d.allEvents,
          moonTooltip: d.moonTooltip,
          moon: d.moon,
        };
      }
    }

    // Upcoming occurrences
    const upcoming = this.#upcoming(events, engine, now)
      .map(({ event, time }) => {
        const comps = engine.timeToComponents(time);
        const allDay = event.hour === null || event.hour === undefined;
        const ev = formatEvent(event, time, allDay);
        const delta = time - now;
        const inLabel = delta <= 0
          ? i18n.localize("MULTICLOCK.Calendar.Now")
          : i18n.format("MULTICLOCK.Calendar.In", { duration: engine.formatDuration(delta, { maxTerms: 2 }) });
        return {
          ...ev,
          past: false,
          dateLabel: engine.formatDate(comps, { convention: conv }),
          inLabel,
          year: comps.year,
          month: comps.month,
          day: comps.day,
        };
      });

    const { year: yearLabel, era } = engine.formatYear(year);
    const monthData = cfg.months[month];
    const months = cfg.months.map((m, i) => ({
      value: i,
      label: m.intercalary ? i18n.format("MULTICLOCK.Calendar.IntercalaryMonth", { name: m.name }) : m.name,
      selected: i === month,
    }));

    const canSetDate = api.canAdvance(this.clockId);
    return Object.assign(context, {
      missing: false,
      isGM,
      canSetDate,
      clock: { name: clock.name, color: clock.color, icon: clock.icon || "fa-solid fa-clock" },
      todayLabel: `${engine.formatDate(today, { convention: conv })}, ${engine.formatTime(today, { convention: conv, seconds: false })}`,
      isCurrentMonth: today.year === year && today.month === month,
      year,
      yearLabel,
      // With a "before era" label, displayed year differs from the stored year (e.g. year 0 → "1 BR")
      era: (yearLabel !== String(year) && era) ? `(${yearLabel} ${era})` : era,
      monthName: monthData?.name ?? "",
      months,
      intercalary: !!grid.intercalary,
      noDays: days.length === 0,
      columns: Math.max(1, W),
      weekdays,
      leading: Array.from({ length: leading }, (_, i) => i),
      trailing: Array.from({ length: trailing }, (_, i) => i),
      days,
      selectedDay,
      monthEvents,
      upcoming,
    });
  }

  /**
   * The next occurrences (at or after `now`) of all events, soonest first.
   * Each repeat kind is scanned only as far as it can possibly need.
   */
  #upcoming(events, engine, now) {
    const maxMonth = Math.max(1, ...engine.config.months.map(m => Math.max(m.days, m.leapDays ?? 0)));
    const maxYear = Math.max(engine.normalYearDays, engine.leapYearDays, 1);
    // How many days each repeat kind can possibly need to scan (the scan stops at the first hit).
    // Weekly events only skip intercalary days, so two weeks plus the longest month always suffices.
    const spans = {
      daily: 2,
      weekly: (engine.daysPerWeek * 2) + maxMonth + 1,
      monthly: maxYear + maxMonth + 1,
      yearly: (maxYear * 2) + 2,
    };
    const result = [];
    for (const event of events) {
      let time = null;
      try {
        const origin = eventOriginDay(event, engine);
        if (event.repeat === "none" || !REPEATS.includes(event.repeat)) {
          const t = eventTimeOnDay(event, engine, engine.timeToComponents(origin));
          const allDay = event.hour === null || event.hour === undefined;
          // An all-day event stays "upcoming" for the whole day
          if (t >= now || (allDay && t + engine.secondsPerDay > now)) time = t;
        } else {
          const from = Math.max(now, origin);
          const dayStart = engine.startOfDay(now);
          // All-day repeating events happening today count as current
          const scanFrom = (event.hour === null || event.hour === undefined) ? Math.max(dayStart, origin) : from;
          time = nextOccurrence(event, engine, scanFrom, { maxDays: spans[event.repeat] ?? 400 });
        }
      } catch (err) {
        console.warn(`${MODULE_ID} | could not compute the next occurrence of event ${event?.id}`, err);
      }
      if (time !== null) result.push({ event, time });
    }
    return result.sort((a, b) => a.time - b.time).slice(0, UPCOMING_COUNT);
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if (!options.isFirstRender && this.window?.title) this.window.title.textContent = this.title;
    const monthSelect = this.element.querySelector("select[data-mc-field=month]");
    monthSelect?.addEventListener("change", () => {
      const value = toInt(monthSelect.value, this.#month);
      this.#month = value;
      this.render();
    });
    const yearInput = this.element.querySelector("input[data-mc-field=year]");
    yearInput?.addEventListener("change", () => {
      const value = toInt(yearInput.value, null);
      if (value === null) {
        yearInput.value = this.#year;
        return;
      }
      this.#year = value;
      this.render();
    });
    yearInput?.addEventListener("keydown", event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      yearInput.blur();
    });
  }

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    const api = getApi();
    const on = (hook, fn) => this.#hooks.push([hook, Hooks.on(hook, fn)]);
    on(api.HOOKS.TIME_CHANGED, clockId => {
      if (clockId === this.clockId) this.#debouncedRender();
    });
    on(api.HOOKS.CLOCKS_CHANGED, () => {
      if (!this.rendered) return;
      if (!canView(api, this.clockId)) {
        this.close();
        return;
      }
      this.#debouncedRender();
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
  /*  Navigation actions                          */
  /* -------------------------------------------- */

  static #onPrevMonth() {
    this.#shiftMonth(-1);
    this.render();
  }

  static #onNextMonth() {
    this.#shiftMonth(1);
    this.render();
  }

  static #onPrevYear() {
    this.#year = this.engine ? this.engine.shiftYear(this.#year, -1) : this.#year - 1;
    this.render();
  }

  static #onNextYear() {
    this.#year = this.engine ? this.engine.shiftYear(this.#year, 1) : this.#year + 1;
    this.render();
  }

  static #onToday() {
    this.#goToToday();
    this.render();
  }

  static #onSelectDay(event, target) {
    const day = toInt(target.dataset.day, null);
    if (day === null) return;
    const sel = this.#selected;
    const same = sel && sel.year === this.#year && sel.month === this.#month && sel.day === day;
    this.#selected = same ? null : { year: this.#year, month: this.#month, day };
    this.render();
  }

  /** Jump the view to an event occurrence (from the upcoming list) */
  static #onGotoEvent(event, target) {
    const { year, month, day } = target.dataset;
    const y = toInt(year, null);
    const m = toInt(month, null);
    const d = toInt(day, null);
    if (y === null || m === null || d === null) return;
    this.#year = y;
    this.#month = m;
    this.#selected = { year: y, month: m, day: d };
    this.render();
  }

  /* -------------------------------------------- */
  /*  Day actions                                 */
  /* -------------------------------------------- */

  /** Set the clock to the selected day, keeping the current time of day */
  static async #onSetDateToDay(event, target) {
    const api = getApi();
    const engine = this.engine;
    const sel = this.#selected;
    if (!api || !engine || !sel || !api.canAdvance(this.clockId)) return;
    const now = api.getTime(this.clockId);
    const comps = engine.timeToComponents(now);
    const targetTime = engine.componentsToTime({ year: sel.year, month: sel.month, day: sel.day }) + comps.secondsOfDay;
    const delta = targetTime - now;
    if (delta === 0) return;
    const conv = convention();
    const i18n = game.i18n;
    const content = `<p>${escapeHtml(i18n.format("MULTICLOCK.Calendar.SetDateConfirm", {
      date: `${engine.formatDate(targetTime, { convention: conv })}, ${engine.formatTime(targetTime, { convention: conv, seconds: false })}`,
    }))}</p><p class="hint">${escapeHtml(i18n.format(`MULTICLOCK.Calendar.${delta > 0 ? "Later" : "Earlier"}`, {
      duration: engine.formatDuration(delta),
    }))}</p>`;
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.Calendar.SetDate", icon: "fa-solid fa-calendar-check" },
      classes: ["multiclock", "mc-dialog"],
      content,
      rejectClose: false,
      modal: true,
    });
    if (!ok) return;
    try {
      await api.setTime(this.clockId, targetTime, { reason: "calendar" });
    } catch (err) {
      notifyError(err);
    }
  }

  static async #onAddEvent(event, target) {
    if (!game.user.isGM) return;
    const sel = this.#selected ?? { year: this.#year, month: this.#month, day: 1 };
    await this.#editEvent(null, sel);
  }

  static async #onEditEvent(event, target) {
    if (!game.user.isGM) return;
    const id = target.closest("[data-event-id]")?.dataset.eventId;
    const ev = this.clock?.events?.find(e => e.id === id);
    if (!ev) return;
    await this.#editEvent(ev);
  }

  static async #onDeleteEvent(event, target) {
    if (!game.user.isGM) return;
    const api = getApi();
    const id = target.closest("[data-event-id]")?.dataset.eventId;
    const ev = this.clock?.events?.find(e => e.id === id);
    if (!ev) return;
    const ok = await DialogV2.confirm({
      window: { title: "MULTICLOCK.Calendar.DeleteEvent", icon: "fa-solid fa-trash" },
      classes: ["multiclock", "mc-dialog"],
      content: `<p>${escapeHtml(game.i18n.format("MULTICLOCK.Calendar.DeleteConfirm", { title: ev.title }))}</p>`,
      rejectClose: false,
      modal: true,
    });
    if (!ok) return;
    const clock = this.clock;
    if (!clock) return;
    try {
      await api.updateClock(this.clockId, { events: (clock.events ?? []).filter(e => e.id !== id) });
    } catch (err) {
      notifyError(err);
    }
  }

  /**
   * Open the add/edit event dialog and save the result.
   * @param {object|null} existing  The event to edit, or null to create one
   * @param {{year:number, month:number, day:number}} [date]  Date for a new event
   */
  async #editEvent(existing, date) {
    const api = getApi();
    const engine = this.engine;
    if (!api || !engine || !game.user.isGM) return;
    const i18n = game.i18n;
    const cfg = engine.config;
    const ev = existing ?? {
      title: "",
      description: "",
      year: date.year,
      month: date.month,
      day: date.day,
      hour: null,
      minute: 0,
      repeat: "none",
      visibility: "gm",
      announce: true,
      color: "",
    };
    const month = Math.min(Math.max(0, ev.month), cfg.months.length - 1);
    const formId = `${this.id}-event-${foundry.utils.randomID(6)}`;
    const content = await foundry.applications.handlebars.renderTemplate(`${TEMPLATES}/hud/event-form.hbs`, {
      formId,
      event: {
        ...ev,
        hour: (ev.hour === null || ev.hour === undefined) ? "" : ev.hour,
        minute: (ev.hour === null || ev.hour === undefined) ? "" : String(ev.minute ?? 0).padStart(2, "0"),
      },
      months: cfg.months.map((m, i) => ({
        value: i,
        label: m.intercalary ? i18n.format("MULTICLOCK.Calendar.IntercalaryMonth", { name: m.name }) : m.name,
        selected: i === month,
      })),
      maxDay: Math.max(1, ...cfg.months.map(m => Math.max(m.days, m.leapDays ?? 0))),
      maxHour: Math.max(0, engine.hoursPerDay - 1),
      maxMinute: Math.max(0, cfg.time.minutesPerHour - 1),
      repeats: REPEATS.map(r => ({ value: r, label: i18n.localize(`MULTICLOCK.Calendar.Repeat.${r}`), selected: r === ev.repeat })),
      visibilities: ["gm", "players"].map(v => ({ value: v, label: i18n.localize(`MULTICLOCK.Calendar.Visibility.${v}`), selected: v === ev.visibility })),
    });

    let data;
    try {
      data = await DialogV2.input({
        window: {
          title: existing ? "MULTICLOCK.Calendar.EditEvent" : "MULTICLOCK.Calendar.AddEvent",
          icon: existing ? "fa-solid fa-pen-to-square" : "fa-solid fa-calendar-plus",
        },
        classes: ["multiclock", "mc-dialog", "mc-event-dialog"],
        position: { width: 440 },
        content,
        ok: { label: "MULTICLOCK.Calendar.Save", icon: "fa-solid fa-floppy-disk" },
        rejectClose: false,
      });
    } catch {
      return;
    }
    if (!data) return;

    const hourRaw = data.hour;
    const hasHour = hourRaw !== null && hourRaw !== undefined && hourRaw !== "" && Number.isFinite(Number(hourRaw));
    const y = toInt(data.year, ev.year);
    const m = Math.min(Math.max(0, toInt(data.month, month)), cfg.months.length - 1);
    const dMax = Math.max(1, engine.daysInMonth(y, m) || Math.max(1, cfg.months[m]?.leapDays ?? cfg.months[m]?.days ?? 1));
    const changed = {
      id: existing?.id ?? foundry.utils.randomID(),
      title: String(data.title ?? "").trim() || i18n.localize("MULTICLOCK.Calendar.Untitled"),
      description: String(data.description ?? ""),
      year: y,
      month: m,
      day: Math.min(Math.max(1, toInt(data.day, ev.day)), dMax),
      hour: hasHour ? Math.min(Math.max(0, toInt(hourRaw, 0)), engine.hoursPerDay - 1) : null,
      minute: hasHour ? Math.min(Math.max(0, toInt(data.minute, 0)), cfg.time.minutesPerHour - 1) : 0,
      repeat: REPEATS.includes(data.repeat) ? data.repeat : "none",
      visibility: data.visibility === "players" ? "players" : "gm",
      announce: !!data.announce,
      color: String(data.color ?? "").trim(),
    };

    const clock = this.clock;
    if (!clock) return;
    const list = [...(clock.events ?? [])];
    const index = list.findIndex(e => e.id === changed.id);
    if (index >= 0) list[index] = changed;
    else list.push(changed);
    try {
      await api.updateClock(this.clockId, { events: list });
      this.#selected = { year: changed.year, month: changed.month, day: changed.day };
      this.#year = changed.year;
      this.#month = changed.month;
      this.#debouncedRender();
    } catch (err) {
      notifyError(err);
    }
  }
}

/**
 * Register api.apps.openCalendar(clockId).
 * @param {object} api
 */
export function registerCalendarView(api) {
  api.apps.openCalendar = async (clockId) => {
    clockId ??= api.primaryClockId();
    if (!api.store.has(clockId)) {
      ui.notifications.warn("MULTICLOCK.Calendar.Missing", { localize: true });
      return null;
    }
    if (!canView(api, clockId)) {
      ui.notifications.warn("MULTICLOCK.Calendar.NoAccess", { localize: true });
      return null;
    }
    let app = instances.get(clockId);
    if (!app) {
      app = new CalendarView({ clockId });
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
