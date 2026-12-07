/**
 * ClockStore: the single source of truth for clocks.
 *
 * Storage: one hidden world setting (`clocks`) holding every ClockData keyed by id, plus
 * `defaultClockId`. Only GMs write; writes are serialized through a promise queue so rapid
 * button clicks never lose updates. Players' requests are forwarded to the active GM with
 * Foundry's query API (CONFIG.queries).
 *
 * Time model:
 *  - An unlinked clock stores its own `time` (seconds since its calendar epoch).
 *  - At most one clock is "linked" to Foundry's core world time: its time is
 *    `game.time.worldTime + offset`. Advancing it advances core world time, so everything that
 *    reads game.time (PF2e, other modules, combat round advancement) keeps working for that clock.
 *
 * Events: every client fires HOOKS.TIME_CHANGED / HOOKS.DAY_CHANGED / HOOKS.CLOCKS_CHANGED when
 * the setting (or core world time, for the linked clock) changes.
 */
import { MODULE_ID, SETTINGS, HOOKS, QUERY, TIME_OF_DAY } from "../constants.mjs";
import { CalendarEngine, englishOrdinal } from "../calendar/engine.mjs";
import { sanitizeClock, randomId } from "./clock-data.mjs";
import { getPreset } from "../calendar/presets.mjs";

/** Engine options using Foundry i18n (evaluated lazily, after i18n is ready) */
function engineOptions() {
  const i18n = game.i18n;
  const has = key => i18n?.has?.(key);
  const loc = (key, fallback) => (has(key) ? i18n.localize(key) : fallback);
  const pr = globalThis.Intl?.PluralRules ? new Intl.PluralRules(i18n?.lang ?? "en", { type: "ordinal" }) : null;
  const ordinal = n => {
    const rule = pr ? pr.select(n) : "other";
    const key = `MULTICLOCK.Ordinal.${rule}`;
    return has(key) ? i18n.format(key, { n }) : englishOrdinal(n);
  };
  return {
    // English ordinals unless the active language provides MULTICLOCK.Ordinal.<pluralRule> keys
    ordinal: (i18n?.lang && i18n.lang !== "en" && has("MULTICLOCK.Ordinal.other")) ? ordinal : englishOrdinal,
    moonPhaseNames: {
      new: loc("MULTICLOCK.Moon.new", "New Moon"),
      waxingCrescent: loc("MULTICLOCK.Moon.waxingCrescent", "Waxing Crescent"),
      firstQuarter: loc("MULTICLOCK.Moon.firstQuarter", "First Quarter"),
      waxingGibbous: loc("MULTICLOCK.Moon.waxingGibbous", "Waxing Gibbous"),
      full: loc("MULTICLOCK.Moon.full", "Full Moon"),
      waningGibbous: loc("MULTICLOCK.Moon.waningGibbous", "Waning Gibbous"),
      lastQuarter: loc("MULTICLOCK.Moon.lastQuarter", "Last Quarter"),
      waningCrescent: loc("MULTICLOCK.Moon.waningCrescent", "Waning Crescent"),
    },
    durationLabels: {
      year: [loc("MULTICLOCK.Unit.year", "year"), loc("MULTICLOCK.Unit.years", "years")],
      day: [loc("MULTICLOCK.Unit.day", "day"), loc("MULTICLOCK.Unit.days", "days")],
      hour: [loc("MULTICLOCK.Unit.hour", "hour"), loc("MULTICLOCK.Unit.hours", "hours")],
      minute: [loc("MULTICLOCK.Unit.minute", "minute"), loc("MULTICLOCK.Unit.minutes", "minutes")],
      second: [loc("MULTICLOCK.Unit.second", "second"), loc("MULTICLOCK.Unit.seconds", "seconds")],
    },
    meridiem: { am: loc("MULTICLOCK.Time.AM", "AM"), pm: loc("MULTICLOCK.Time.PM", "PM") },
  };
}

export class ClockStore {
  /** @type {Map<string, {data: object, engine: CalendarEngine}>} */
  #cache = new Map();
  /** Last known time per clock id, used to compute deltas */
  #lastTimes = new Map();
  /** Write queue */
  #queue = Promise.resolve();
  /** Options attached by the local writer, consumed when the change arrives */
  #pendingMeta = new Map();
  /** Last seen core world time (for linked clock deltas) */
  #lastWorldTime = 0;
  #ready = false;
  /** Active preview spec (see preview()) */
  #preview = null;

  /* -------------------------------------------- */
  /*  Setup                                       */
  /* -------------------------------------------- */

  registerSettings() {
    game.settings.register(MODULE_ID, SETTINGS.CLOCKS, {
      scope: "world",
      config: false,
      type: Object,
      default: {},
      onChange: () => this.#onClocksChanged(),
    });
    game.settings.register(MODULE_ID, SETTINGS.DEFAULT_CLOCK, {
      scope: "world",
      config: false,
      type: String,
      default: "",
      onChange: () => this.#onClocksChanged({ definitionsOnly: true }),
    });
    game.settings.register(MODULE_ID, SETTINGS.DATA_VERSION, {
      scope: "world",
      config: false,
      type: Number,
      default: 0,
    });

    Hooks.on("updateWorldTime", (worldTime, delta, options) => this.#onWorldTimeChanged(worldTime, delta, options));
  }

  /** Register the GM-side query handler (call during init) */
  registerQueries() {
    CONFIG.queries ??= {};
    CONFIG.queries[QUERY] = async (data, queryOptions) => this.#handleQuery(data, queryOptions);
  }

  /** Build the cache. Call once in `ready`. */
  initialize() {
    this.#lastWorldTime = game.time.worldTime;
    this.#rebuild();
    for (const { data } of this.#cache.values()) this.#lastTimes.set(data.id, this.#timeOf(data));
    this.#ready = true;
  }

  get ready() {
    return this.#ready;
  }

  /* -------------------------------------------- */
  /*  Reading                                     */
  /* -------------------------------------------- */

  #raw() {
    const value = game.settings.get(MODULE_ID, SETTINGS.CLOCKS);
    return (value && typeof value === "object") ? value : {};
  }

  #rebuild() {
    const raw = this.#raw();
    const opts = engineOptions();
    const next = new Map();
    Object.values(raw).forEach((entry, i) => {
      const data = sanitizeClock(entry, i);
      const prev = this.#cache.get(data.id);
      // Reuse the engine if the calendar did not change (cheap equality via JSON)
      const calJson = JSON.stringify(data.calendar);
      const engine = (prev && prev.calJson === calJson) ? prev.engine : new CalendarEngine(data.calendar, opts);
      next.set(data.id, { data, engine, calJson });
    });
    this.#cache = next;
  }

  /** All clocks sorted by `sort` then name */
  get clocks() {
    return [...this.#cache.values()]
      .map(c => c.data)
      .filter(c => !this.#preview?.exclude?.has(c.id))
      .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  }

  get size() {
    return this.#cache.size;
  }

  has(id) {
    if (this.#preview?.exclude?.has(id)) return false;
    return !!id && this.#cache.has(id);
  }

  /** @returns {object|null} ClockData (treat as read-only) */
  get(id) {
    return this.#cache.get(id)?.data ?? null;
  }

  get defaultId() {
    const id = this.#preview?.defaultId ?? game.settings.get(MODULE_ID, SETTINGS.DEFAULT_CLOCK);
    if (this.has(id)) return id;
    return this.clocks[0]?.id ?? null;
  }

  get defaultClock() {
    return this.get(this.defaultId);
  }

  get linkedClock() {
    return this.clocks.find(c => c.linked) ?? null;
  }

  /** @returns {CalendarEngine|null} */
  engine(id) {
    return this.#cache.get(id)?.engine ?? null;
  }

  #timeOf(data) {
    return data.linked ? (game.time.worldTime + data.offset) : data.time;
  }

  /** Current time of a clock in its own seconds */
  getTime(id) {
    const data = this.get(id);
    return data ? this.#timeOf(data) : game.time.worldTime;
  }

  /** Calendar components of a clock's current time */
  getComponents(id) {
    const engine = this.engine(id);
    return engine ? engine.timeToComponents(this.getTime(id)) : null;
  }

  /**
   * A presentation-ready snapshot of a clock (used by the HUD, API and enrichers).
   * @param {string} id
   * @param {{convention?: 12|24}} [options]
   */
  snapshot(id, { convention } = {}) {
    const data = this.get(id);
    const engine = this.engine(id);
    if (!data || !engine) return null;
    convention ??= Number(game.settings.get(MODULE_ID, SETTINGS.TIME_CONVENTION)) || 24;
    const time = this.#timeOf(data);
    const comps = engine.timeToComponents(time);
    const season = comps.season >= 0 ? engine.config.seasons[comps.season] : null;
    return {
      id: data.id,
      name: data.name,
      color: data.color,
      icon: data.icon,
      linked: data.linked,
      hidden: data.hidden,
      isDefault: data.id === this.defaultId,
      time,
      components: comps,
      date: engine.formatDate(comps, { convention }),
      shortDate: engine.formatShortDate(comps, { convention }),
      clock: engine.formatTime(comps, { convention }),
      clockShort: engine.formatTime(comps, { convention, seconds: false }),
      period: engine.periodOfDay(time),
      isDaytime: engine.isDaytime(time),
      darkness: engine.darknessAt(time),
      season,
      moons: engine.moonPhases(time),
      daylight: engine.daylight(comps),
      monthName: engine.config.months[comps.month]?.name ?? "",
      weekdayName: comps.weekday >= 0 ? engine.config.weekdays[comps.weekday].name : "",
      secondsPerRound: engine.secondsPerRound,
    };
  }

  /* -------------------------------------------- */
  /*  Permission helpers                          */
  /* -------------------------------------------- */

  /** Can `user` advance/rewind clock `id`? (GMs always can) */
  canAdvance(id, user = game.user) {
    if (user?.isGM) return true;
    const data = this.get(id);
    if (!data || data.hidden) return false;
    const setting = data.playersCanAdvance;
    const allowed = setting === "default" ? !!game.settings.get(MODULE_ID, SETTINGS.PLAYERS_CAN_ADVANCE) : setting === "enabled";
    if (!allowed) return false;
    const api = game.modules.get(MODULE_ID)?.api;
    return api?.visibleClockIds?.(user)?.includes(id) ?? false;
  }

  /* -------------------------------------------- */
  /*  Writing (GM)                                */
  /* -------------------------------------------- */

  #assertGM() {
    if (!game.user.isGM) throw new Error(game.i18n.localize("MULTICLOCK.Error.GMOnly"));
  }

  /**
   * Should this GM client forward the write to the active GM? All writes go through the active
   * GM's single queue so two GM clients never overwrite each other's changes.
   */
  #shouldForward() {
    return game.user.isGM && !game.user.isActiveGM && !!game.users.activeGM;
  }

  /** Forward a write to the active GM (from an assistant/secondary GM client) */
  async #forward(action, args) {
    return game.users.activeGM.query(QUERY, { action, args, userId: game.user.id }, { timeout: 15000 });
  }

  /** Run `fn` in this client's serialized write queue */
  #enqueue(fn) {
    const p = this.#queue.then(fn, fn);
    this.#queue = p.catch(() => null);
    return p;
  }

  /** Apply a mutation to a fresh copy of the stored clocks and save it (must run inside the queue) */
  async #write(fn) {
    const clocks = foundry.utils.deepClone(this.#raw());
    await fn(clocks);
    let i = 0;
    for (const [id, data] of Object.entries(clocks)) clocks[id] = sanitizeClock({ ...data, id }, i++);
    await game.settings.set(MODULE_ID, SETTINGS.CLOCKS, clocks);
    return clocks;
  }

  /**
   * Serialize a mutation of the stored clocks object.
   * @param {(clocks: Record<string, object>) => void|Promise<void>} fn  Mutates a deep clone in place
   */
  async #mutate(fn) {
    this.#assertGM();
    return this.#enqueue(() => this.#write(fn));
  }

  /**
   * Create a clock.
   * @param {object} [data]          Partial ClockData
   * @param {object} [options]
   * @param {string} [options.preset]   Preset id for the calendar when data.calendar is absent
   * @param {object} [options.date]     {year, month, day, hour, minute, second} to start at
   * @returns {Promise<object>} the created ClockData
   */
  async create(data = {}, options = {}) {
    this.#assertGM();
    if (this.#shouldForward()) return this.#forward("create", [data, options]);
    const { preset, date } = options;
    const id = data.id && !this.has(data.id) ? data.id : randomId();
    let calendar = data.calendar;
    let defaultDate = null;
    if (!calendar) {
      const p = getPreset(preset ?? "golarion-ar");
      calendar = p.calendar;
      defaultDate = p.defaultDate;
    }
    const engine = new CalendarEngine(calendar);
    const startDate = date ?? defaultDate;
    const time = (data.time !== undefined) ? data.time : (startDate ? engine.componentsToTime(startDate) : 0);
    const sort = Math.max(-1, ...this.clocks.map(c => c.sort)) + 1;
    let created;
    await this.#mutate(clocks => {
      const linked = !!data.linked;
      if (linked) for (const c of Object.values(clocks)) {
        if (c.linked) { c.time = game.time.worldTime + (Number(c.offset) || 0); c.linked = false; c.offset = 0; }
      }
      created = { ...data, id, calendar, time, sort: data.sort ?? sort, linked, offset: linked ? (time - game.time.worldTime) : 0 };
      clocks[id] = created;
    });
    if (!this.has(game.settings.get(MODULE_ID, SETTINGS.DEFAULT_CLOCK))) await this.setDefault(id);
    return this.get(id) ?? sanitizeClock(created);
  }

  /**
   * Update a clock's definition (name, color, events, realtime, …).
   * `linked`/`offset`/`time`/`calendar` cannot be changed here; use setLinked()/setTime()/setCalendar().
   */
  async update(id, changes = {}) {
    this.#assertGM();
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    if (this.#shouldForward()) return this.#forward("update", [id, changes]);
    const { linked, offset, time, calendar, id: _ignored, ...rest } = changes;
    await this.#mutate(clocks => {
      const current = clocks[id];
      if (!current) return;
      const merged = foundry.utils.mergeObject(current, rest, { inplace: false, insertKeys: true, insertValues: true, performDeletions: true });
      // Arrays must be replaced, not merged
      for (const key of ["events"]) if (key in rest) merged[key] = rest[key];
      clocks[id] = merged;
    });
    return this.get(id);
  }

  /**
   * The time a clock would have after switching to `calendar` (keeping the same calendar date and
   * proportional time of day when keepDate is true).
   */
  previewCalendarTime(id, calendar, { keepDate = true } = {}) {
    const oldEngine = this.engine(id);
    const oldTime = this.getTime(id);
    if (!oldEngine || !keepDate) return oldTime;
    const newEngine = new CalendarEngine(calendar);
    const c = oldEngine.timeToComponents(oldTime);
    const frac = c.secondsOfDay / oldEngine.secondsPerDay;
    const month = Math.min(c.month, newEngine.config.months.length - 1);
    const day = Math.min(c.day, Math.max(1, newEngine.daysInMonth(c.year, month)));
    return newEngine.componentsToTime({ year: c.year, month, day }) + Math.round(frac * newEngine.secondsPerDay);
  }

  /**
   * Replace a clock's calendar, keeping the same calendar date when `keepDate` (default true).
   * Effects are NOT re-based here; use api.setCalendar which does that first.
   */
  async setCalendar(id, calendar, { keepDate = true } = {}) {
    this.#assertGM();
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    if (this.#shouldForward()) return this.#forward("setCalendar", [id, calendar, { keepDate }]);
    const newTime = this.previewCalendarTime(id, calendar, { keepDate });
    // When the years switch between counting up and down, the current year stays put; move every
    // event year to the other side of it so events keep their place in time (5 years ago stays 5 years ago).
    const oldEngine = this.engine(id);
    const flipAround = (keepDate && oldEngine && oldEngine.yearStep !== new CalendarEngine(calendar).yearStep)
      ? oldEngine.timeToComponents(this.getTime(id)).year
      : null;
    await this.#enqueue(() => {
      this.#pendingMeta.set(id, { reason: "calendar", userId: game.user.id });
      return this.#write(clocks => {
        const cur = clocks[id];
        if (!cur) return;
        cur.calendar = calendar;
        if (flipAround !== null && Array.isArray(cur.events)) {
          cur.events = cur.events.map(e => (Number.isFinite(e?.year) ? { ...e, year: (2 * flipAround) - e.year } : e));
        }
        if (cur.linked) cur.offset = newTime - game.time.worldTime;
        else cur.time = newTime;
      });
    });
    return this.get(id);
  }

  async delete(id) {
    this.#assertGM();
    if (!this.has(id)) return;
    if (this.#shouldForward()) return this.#forward("delete", [id]);
    await this.#mutate(clocks => { delete clocks[id]; });
    if (game.settings.get(MODULE_ID, SETTINGS.DEFAULT_CLOCK) === id) {
      await game.settings.set(MODULE_ID, SETTINGS.DEFAULT_CLOCK, this.clocks[0]?.id ?? "");
    }
  }

  async duplicate(id) {
    const data = this.get(id);
    if (!data) throw new Error(`Unknown clock ${id}`);
    const copy = foundry.utils.deepClone(data);
    delete copy.id;
    copy.name = game.i18n.format("MULTICLOCK.Manager.CopyName", { name: data.name });
    copy.linked = false;
    copy.time = this.getTime(id);
    copy.offset = 0;
    copy.events = (copy.events ?? []).map(e => ({ ...e, id: randomId() }));
    return this.create(copy);
  }

  async setDefault(id) {
    this.#assertGM();
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    if (this.#shouldForward()) return this.#forward("setDefault", [id]);
    await game.settings.set(MODULE_ID, SETTINGS.DEFAULT_CLOCK, id);
  }

  /** Reorder: ids in the desired order */
  async reorder(ids) {
    this.#assertGM();
    if (this.#shouldForward()) return this.#forward("reorder", [ids]);
    await this.#mutate(clocks => {
      ids.forEach((id, i) => { if (clocks[id]) clocks[id].sort = i; });
    });
  }

  /**
   * Link a clock to Foundry's core world time (unlinking any other clock), or unlink it.
   * Linking never changes the clock's own displayed time: an offset absorbs the difference.
   */
  async setLinked(id, linked) {
    this.#assertGM();
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    if (this.#shouldForward()) return this.#forward("setLinked", [id, linked]);
    await this.#mutate(clocks => {
      const wt = game.time.worldTime;
      for (const c of Object.values(clocks)) {
        const current = c.linked ? (wt + (Number(c.offset) || 0)) : (Number(c.time) || 0);
        const shouldLink = linked && c.id === id;
        if (c.linked && !shouldLink) { c.linked = false; c.time = current; c.offset = 0; }
        else if (!c.linked && shouldLink) { c.linked = true; c.offset = current - wt; }
      }
    });
  }

  /* -------------------------------------------- */
  /*  Previews (used to re-base effects safely)   */
  /* -------------------------------------------- */

  /**
   * Evaluate `fn` as if the default clock were `defaultId` and the clocks in `exclude` did not exist.
   * Synchronous; used to predict which clock each actor will resolve to after an operation.
   * @template T
   * @param {{defaultId?: string, exclude?: string[]}} spec
   * @param {() => T} fn
   * @returns {T}
   */
  preview({ defaultId, exclude = [] } = {}, fn) {
    const previous = this.#preview;
    this.#preview = { defaultId, exclude: new Set(exclude) };
    try {
      return fn();
    } finally {
      this.#preview = previous;
    }
  }

  /* -------------------------------------------- */
  /*  Time changes (anyone; players are routed)   */
  /* -------------------------------------------- */

  /**
   * Advance (or rewind, with a negative value) a clock. The target is computed when the write
   * actually runs, so rapid clicks, real-time ticks and combat rounds never overwrite each other.
   * @param {string} id
   * @param {number|object} delta  Seconds, or units for CalendarEngine#add ({days: 1, hours: 2, months: 1, rounds: 3, ...})
   * @param {object} [options]     Free-form metadata passed to TIME_CHANGED listeners (e.g. {reason: "combat"})
   */
  async advance(id, delta, options = {}) {
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    if (typeof delta !== "number" && (!delta || typeof delta !== "object")) throw new Error("Invalid delta");
    if (typeof delta === "number" && !Number.isFinite(delta)) throw new Error("Invalid delta");
    if (!game.user.isGM) return this.#request({ action: "advance", clockId: id, delta, options });
    if (this.#shouldForward()) return this.#forward("advance", [id, delta, options]);
    return this.#enqueue(() => {
      const current = this.getTime(id);
      const target = (typeof delta === "number") ? Math.round(current + delta) : this.engine(id).add(current, delta);
      return this.#applyTime(id, target, options);
    });
  }

  /**
   * Set a clock to an absolute time (seconds) or date components.
   * @param {string} id
   * @param {number|object} time  Seconds or {year, month, day, hour, minute, second}
   * @param {object} [options]
   */
  async setTime(id, time, options = {}) {
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    const target = Math.round(typeof time === "number" ? time : this.engine(id).componentsToTime(time));
    if (!Number.isFinite(target)) throw new Error("Invalid time");
    if (!game.user.isGM) return this.#request({ action: "setTime", clockId: id, time: target, options });
    if (this.#shouldForward()) return this.#forward("setTime", [id, target, options]);
    return this.#enqueue(() => this.#applyTime(id, target, options));
  }

  /**
   * Move a clock to the next (or previous) dawn/noon/dusk/midnight.
   * @param {string} id
   * @param {"dawn"|"noon"|"dusk"|"midnight"} anchor
   * @param {"advance"|"retract"} [mode]
   */
  async toTimeOfDay(id, anchor, mode = "advance", options = {}) {
    if (!TIME_OF_DAY.includes(anchor)) throw new Error(`Unknown time of day: ${anchor}`);
    if (!this.has(id)) throw new Error(`Unknown clock ${id}`);
    mode = mode === "retract" ? "retract" : "advance";
    options = { reason: anchor, ...options };
    if (!game.user.isGM) return this.#request({ action: "toTimeOfDay", clockId: id, anchor, mode, options });
    if (this.#shouldForward()) return this.#forward("toTimeOfDay", [id, anchor, mode, options]);
    return this.#enqueue(() => {
      const current = this.getTime(id);
      const diff = this.engine(id).diffToTimeOfDay(current, anchor, mode);
      return this.#applyTime(id, current + diff, options);
    });
  }

  /** Write a clock's time (inside the queue) */
  async #applyTime(id, target, options = {}) {
    const data = this.get(id);
    if (!data) return null;
    const current = this.getTime(id);
    if (target === current) return target;
    this.#pendingMeta.set(id, { ...options, userId: options.userId ?? game.user.id });
    if (data.linked) {
      await game.time.advance(target - current, { [MODULE_ID]: { clockId: id, ...options } });
    } else {
      await this.#write(clocks => { if (clocks[id]) clocks[id].time = target; });
    }
    return target;
  }

  /** Player → GM */
  async #request(payload) {
    if (!this.canAdvance(payload.clockId)) {
      ui.notifications.warn("MULTICLOCK.Error.NoPermission", { localize: true });
      return null;
    }
    const gm = game.users.activeGM;
    if (!gm) {
      ui.notifications.warn("MULTICLOCK.Error.NoGM", { localize: true });
      return null;
    }
    return gm.query(QUERY, { ...payload, userId: game.user.id }, { timeout: 15000 });
  }

  /** Actions a (secondary) GM client may forward to the active GM */
  static #GM_ACTIONS = ["create", "update", "setCalendar", "delete", "setDefault", "reorder", "setLinked", "advance", "setTime", "toTimeOfDay"];

  /** GM-side handler of player requests and forwarded GM writes */
  async #handleQuery(data, queryOptions = {}) {
    if (!game.user.isActiveGM || !data) return null;
    // Forwarded GM write: the sender must be verified by Foundry, not by the payload
    if (Array.isArray(data.args)) {
      const sender = queryOptions?.user;
      if (!sender?.isGM || !ClockStore.#GM_ACTIONS.includes(data.action)) return null;
      return this[data.action](...data.args);
    }
    const user = queryOptions?.user ?? game.users.get(data.userId);
    if (!user || !this.has(data.clockId) || !this.canAdvance(data.clockId, user)) return null;
    const options = { ...(data.options ?? {}), userId: user.id };
    switch (data.action) {
      case "advance": {
        const d = data.delta;
        const valid = (typeof d === "number" && Number.isFinite(d)) || (d && typeof d === "object");
        return valid ? this.advance(data.clockId, d, options) : null;
      }
      case "setTime":
        return Number.isFinite(Number(data.time)) ? this.setTime(data.clockId, Number(data.time), options) : null;
      case "toTimeOfDay":
        return TIME_OF_DAY.includes(data.anchor) ? this.toTimeOfDay(data.clockId, data.anchor, data.mode, options) : null;
      default:
        return null;
    }
  }

  /* -------------------------------------------- */
  /*  Change dispatch                             */
  /* -------------------------------------------- */

  #onClocksChanged({ definitionsOnly = false } = {}) {
    const before = new Map(this.#lastTimes);
    const oldEngines = new Map([...this.#cache.entries()].map(([id, c]) => [id, c.engine]));
    this.#rebuild();
    Hooks.callAll(HOOKS.CLOCKS_CHANGED, Object.fromEntries(this.clocks.map(c => [c.id, c])));
    if (definitionsOnly) return;
    for (const data of this.clocks) {
      const time = this.#timeOf(data);
      const prev = before.get(data.id);
      this.#lastTimes.set(data.id, time);
      if (prev === undefined || prev === time) continue;
      this.#dispatchTimeChange(data.id, time, time - prev, oldEngines.get(data.id), "setting");
    }
    for (const id of before.keys()) if (!this.has(id)) this.#lastTimes.delete(id);
  }

  #onWorldTimeChanged(worldTime, delta, options = {}) {
    this.#lastWorldTime = worldTime;
    if (!this.#ready) return;
    const linked = this.linkedClock;
    if (!linked) return;
    const time = this.#timeOf(linked);
    const prev = this.#lastTimes.get(linked.id);
    this.#lastTimes.set(linked.id, time);
    if (prev === undefined || prev === time) return;
    const meta = options?.[MODULE_ID] ?? {};
    if (!this.#pendingMeta.has(linked.id) && Object.keys(meta).length) this.#pendingMeta.set(linked.id, meta);
    // Otherwise core time was moved by combat, PF2e or another module
    if (!this.#pendingMeta.has(linked.id)) this.#pendingMeta.set(linked.id, { reason: "worldTime" });
    this.#dispatchTimeChange(linked.id, time, time - prev, undefined, "worldTime");
  }

  /**
   * @param {"setting"|"worldTime"} source  What moved the clock: the clocks setting, or core world time
   */
  #dispatchTimeChange(id, time, delta, oldEngine, source = "setting") {
    const options = { ...(this.#pendingMeta.get(id) ?? {}), source };
    this.#pendingMeta.delete(id);
    Hooks.callAll(HOOKS.TIME_CHANGED, id, time, delta, options);
    const engine = this.engine(id);
    if (!engine) return;
    const before = (oldEngine ?? engine).timeToComponents(time - delta);
    const after = engine.timeToComponents(time);
    if (before.totalDays !== after.totalDays) Hooks.callAll(HOOKS.DAY_CHANGED, id, after, before);
  }
}
