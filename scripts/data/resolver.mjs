/**
 * Clock resolution: which clock does a document belong to?
 *
 * Rules (first match wins):
 *  Scene                 → scene flag → default clock
 *  Actor (unlinked token)→ if the token's scene has an explicit clock and enforces it → scene clock
 *                          → actor flag (delta-merged) → token's scene clock → default
 *  Actor (world/linked)  → actor flag → default
 *                          (linked actors are moved onto an enforcing scene's clock by writing their
 *                           flag when a token is placed; see integrations/assignment.mjs)
 *  Token                 → its actor's clock (unlinked rules) or the scene clock when it has no actor
 *  Item / ActiveEffect   → owning actor's clock → default
 *  Combat                → combat scene → first combatant actor → default
 *  ChatMessage           → speaker actor → speaker scene → default
 */
import { MODULE_ID, FLAGS, SETTINGS } from "../constants.mjs";

export class ClockResolver {
  /** @param {import("./store.mjs").ClockStore} store */
  constructor(store) {
    this.store = store;
  }

  #valid(id) {
    return this.store.has(id) ? id : null;
  }

  get defaultId() {
    return this.store.defaultId;
  }

  /* -------------------------------------------- */
  /*  Scenes                                      */
  /* -------------------------------------------- */

  /** The clock explicitly assigned to a scene, or null */
  explicitSceneClock(scene) {
    return this.#valid(scene?.getFlag?.(MODULE_ID, FLAGS.CLOCK) ?? scene?.flags?.[MODULE_ID]?.[FLAGS.CLOCK]);
  }

  forScene(scene) {
    return this.explicitSceneClock(scene) ?? this.defaultId;
  }

  /** Does this scene force its tokens' actors onto its clock? Only scenes with an explicit clock enforce. */
  sceneEnforces(scene) {
    if (!this.explicitSceneClock(scene)) return false;
    const flag = scene.getFlag?.(MODULE_ID, FLAGS.ENFORCE) ?? "default";
    if (flag === "enabled") return true;
    if (flag === "disabled") return false;
    return !!game.settings.get(MODULE_ID, SETTINGS.SCENE_ENFORCE_DEFAULT);
  }

  /* -------------------------------------------- */
  /*  Actors & tokens                             */
  /* -------------------------------------------- */

  /** The clock explicitly assigned to an actor (for synthetic actors this includes the base actor's flag) */
  explicitActorClock(actor) {
    return this.#valid(actor?.getFlag?.(MODULE_ID, FLAGS.CLOCK) ?? actor?.flags?.[MODULE_ID]?.[FLAGS.CLOCK]);
  }

  forActor(actor) {
    if (!actor) return this.defaultId;
    // Synthetic (unlinked token) actor
    const tokenDoc = actor.isToken ? actor.token : null;
    const scene = tokenDoc?.parent ?? null;
    if (scene) {
      const sceneClock = this.explicitSceneClock(scene);
      if (sceneClock && this.sceneEnforces(scene)) return sceneClock;
      return this.explicitActorClock(actor) ?? sceneClock ?? this.defaultId;
    }
    return this.explicitActorClock(actor) ?? this.defaultId;
  }

  forToken(tokenDoc) {
    if (!tokenDoc) return this.defaultId;
    const doc = tokenDoc.document ?? tokenDoc; // accept Token placeables too
    if (doc.actor) return this.forActor(doc.actor);
    return this.forScene(doc.parent);
  }

  /* -------------------------------------------- */
  /*  Other documents                             */
  /* -------------------------------------------- */

  forItem(item) {
    return this.forActor(item?.actor ?? (item?.parent instanceof Actor ? item.parent : null));
  }

  forActiveEffect(effect) {
    const parent = effect?.parent;
    if (!parent) return this.defaultId;
    if (parent instanceof Actor) return this.forActor(parent);
    return this.forItem(parent);
  }

  forCombat(combat) {
    if (!combat) return this.defaultId;
    const scene = combat.scene ?? (combat.sceneId ? game.scenes.get(combat.sceneId) : null) ?? null;
    if (scene && this.explicitSceneClock(scene)) return this.explicitSceneClock(scene);
    const first = combat.combatants?.find(c => c.actor)?.actor;
    if (first) return this.forActor(first);
    return this.forScene(scene);
  }

  forChatMessage(message) {
    const speaker = message?.speaker ?? {};
    const scene = speaker.scene ? game.scenes.get(speaker.scene) : null;
    const tokenDoc = (scene && speaker.token) ? scene.tokens.get(speaker.token) : null;
    if (tokenDoc?.actor) return this.forActor(tokenDoc.actor);
    const actor = speaker.actor ? game.actors.get(speaker.actor) : null;
    if (actor) return this.forActor(actor);
    if (scene) return this.forScene(scene);
    return this.defaultId;
  }

  /** Resolve any supported document (or placeable) to a clock id */
  forDocument(doc) {
    if (!doc) return this.defaultId;
    const d = doc.document ?? doc;
    switch (d.documentName) {
      case "Scene": return this.forScene(d);
      case "Actor": return this.forActor(d);
      case "Token": return this.forToken(d);
      case "Item": return this.forItem(d);
      case "ActiveEffect": return this.forActiveEffect(d);
      case "Combat": return this.forCombat(d);
      case "Combatant": return d.actor ? this.forActor(d.actor) : this.forCombat(d.parent);
      case "ChatMessage": return this.forChatMessage(d);
      default: return this.defaultId;
    }
  }

  /* -------------------------------------------- */
  /*  Visibility                                  */
  /* -------------------------------------------- */

  /**
   * Clock ids a user should see in the HUD, most relevant first.
   * GMs see every clock. Players see clocks of actors they own, of their assigned character,
   * and of the scene they are viewing (unless the clock is hidden). With "players see all clocks"
   * enabled, they see every non-hidden clock.
   * @param {User} [user]
   */
  visibleClockIds(user = game.user) {
    const all = this.store.clocks;
    if (user?.isGM) return all.map(c => c.id);
    const visible = id => {
      const c = this.store.get(id);
      return !!c && !c.hidden;
    };
    if (game.settings.get(MODULE_ID, SETTINGS.PLAYERS_SEE_ALL)) {
      return all.filter(c => !c.hidden).map(c => c.id);
    }
    const ids = [];
    const push = id => { if (id && visible(id) && !ids.includes(id)) ids.push(id); };
    if (user?.character) push(this.forActor(user.character));
    const viewed = (user?.id === game.user.id ? canvas?.scene : game.scenes.get(user?.viewedScene)) ?? null;
    if (viewed) push(this.forScene(viewed));
    for (const actor of game.actors ?? []) {
      if (actor.type === "party") continue;
      if (actor.hasPlayerOwner && actor.testUserPermission(user, "OWNER")) push(this.forActor(actor));
    }
    if (!ids.length) push(this.defaultId);
    return ids;
  }

  /** The single most relevant clock for a user (used for compact displays) */
  primaryClockId(user = game.user) {
    if (user?.isGM) {
      const scene = canvas?.scene;
      return scene ? this.forScene(scene) : this.defaultId;
    }
    return this.visibleClockIds(user)[0] ?? this.defaultId;
  }
}
