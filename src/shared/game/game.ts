import { CHEAT_CODES, CheatInvoker, CheatReceiver } from '../cheats/cheats.js';
import { ConsoleError, parseCommand } from '../console/interpreter.js';
import { GameConsoleContext } from '../console/gameConsoleContext.js';
import { ConsoleContextProxy } from '../console/consoleProxy.js';
import { createDamageChain } from '../damage/damageChain.js';
import { CollectPickupVisitor, DescribePickupVisitor, NeedsPickupVisitor, restorePickup, type Pickup } from '../pickups/pickups.js';
import { DIFFICULTIES, MOVE_STEP, SWING_TIME, type Difficulty } from '../core/constants.js';
import { createEnemies, createPickups, playerSpawn } from './level.js';
import { createMazeLayout, isWallAt } from '../maze/maze.js';
import { distance } from '../core/math.js';
import { ARROW_PROTOTYPE, Arrow, SPLIT_ANGLE, SPLIT_FROM_LEVEL } from '../weapons/arrow.js';
import { canSee, hasClearLine, moveBody, movePlayer, type MoveKeys } from './movement.js';
import type { Enemy, GameState, Player, PlayerInput } from '../core/types.js';
import { strategyFor } from '../enemies/enemyStrategies.js';
import { EffectObserver, GameEventPublisher } from '../events/gameEvents.js';
import { themeForLevel, visualsFrom, type FloorRules, type ThemeFactory } from '../themes/themeFactory.js';
import { Sword, UPGRADES, type Weapon } from '../weapons/weapon.js';
import { GameCheckpoint, type GameMemento } from './gameMemento.js';
import { EnemyFactory } from '../enemies/enemyFactory.js';
import { DefeatState, FloorTransitionState, PlayingState, type GameLifecycleState, VictoryState } from './gameLifecycleState.js';

const NO_INPUT: PlayerInput = { up: false, down: false, left: false, right: false, aim: 0, attack: false, shoot: false, seq: 0 };
const LAST_LEVEL = 5;
const KILLS_PER_UPGRADE = 3;
const MAX_AMMO = 20;
const SHOOT_COOLDOWN = 0.3;
const ARROW_STEP = 8; // px; small so arrows can't skip walls
const MAX_QUEUED_MOVES = 8;

/** The co-op game; the server calls update() every tick. */
export class Game {
  public readonly state: GameState;
  private readonly settings: { sight: number; damage: number };
  private readonly inputs = new Map<number, PlayerInput>();
  private readonly moves = new Map<number, Array<MoveKeys & { seq: number }>>(); // queued steps per player
  private readonly events = new GameEventPublisher();
  private readonly weapons = new Map<number, Weapon>();
  private readonly upgradesEarned = new Map<number, number>();
  private readonly cheats = new Map<number, CheatInvoker>();
  private readonly cheatReceivers = new Map<number, CheatReceiver>();
  /** Caretaker: tokens are scoped to this room and their data stays opaque. */
  private readonly checkpoints = new Map<number, GameMemento>();
  private arrows: Arrow[] = [];
  private pickups: Pickup[];
  private readonly damageChain = createDamageChain();
  private theme: ThemeFactory;
  private floorRules: FloorRules;
  private lifecycle: GameLifecycleState;

  public constructor(difficulty: Difficulty, playerIds: number[], private readonly roomCode: string) {
    this.settings = DIFFICULTIES[difficulty];
    this.theme = themeForLevel(1);
    this.floorRules = this.theme.createFloorRules();
    const layout = createMazeLayout(this.theme.mazeVariant);
    this.pickups = createPickups(1, layout.tiles, [...layout.iceTiles, ...layout.fireTiles, ...layout.healingTiles]);
    this.state = {
      level: 1,
      phase: 'playing',
      banner: 2.2,
      players: playerIds.map((id, index) => this.createPlayer(id, index)),
      enemies: createEnemies(1, layout.tiles, playerIds.length, layout.fireTiles),
      maze: layout.tiles,
      iceTiles: layout.iceTiles,
      fireTiles: layout.fireTiles,
      healingTiles: layout.healingTiles,
      pickups: this.pickups,
      effects: [],
      arrows: [],
      theme: this.theme.id,
      themeVisuals: visualsFrom(this.theme),
      enemiesFrozen: false,
    };
    this.events.subscribe(new EffectObserver(this.state, () => this.theme.createEffectAppearance().hitColor));
    for (const id of playerIds) {
      this.inputs.set(id, { ...NO_INPUT });
      this.moves.set(id, []);
      this.weapons.set(id, new Sword());
      this.cheats.set(id, new CheatInvoker());
      this.cheatReceivers.set(id, new CheatReceiver(this.state.players.find(p => p.id === id)!, this.state));
    }
    this.state.players.forEach(player => this.describeWeapon(player));
    this.lifecycle = new PlayingState();
    this.lifecycle.enter(this);
  }

  public removePlayer(playerId: number): void {
    this.state.players = this.state.players.filter(p => p.id !== playerId);
    this.inputs.delete(playerId);
    this.moves.delete(playerId);
    this.weapons.delete(playerId);
    this.upgradesEarned.delete(playerId);
    this.arrows = this.arrows.filter(arrow => arrow.ownerId !== playerId);
    this.cheats.delete(playerId);
    this.cheatReceivers.delete(playerId);
    // Every room snapshot contains all members. Once membership changes, no
    // saved snapshot is valid: restoring it could bring an absent player back.
    this.checkpoints.clear();
  }

  /** Command client. */
  public cheat(playerId: number, code: string): void {
    const receiver = this.cheatReceivers.get(playerId);
    const createCommand = CHEAT_CODES[code];
    if (!receiver || !createCommand || this.state.phase !== 'playing') return;
    const command = createCommand(receiver);
    this.cheats.get(playerId)!.run(command);
    receiver.announce(`CHEAT: ${command.describe()}`);
  }

  /** Undoes the player's last cheat. */
  public undoCheat(playerId: number): void {
    const receiver = this.cheatReceivers.get(playerId);
    if (!receiver || this.state.phase !== 'playing') return;
    const command = this.cheats.get(playerId)!.undo();
    receiver.announce(command ? `UNDO: ${command.describe()}` : 'nothing to undo');
  }

  /** Interpreter client: runs a console line for one player and returns the answer. */
  public runConsole(playerId: number, isHost: boolean, text: string): string {
    const player = this.state.players.find(p => p.id === playerId);
    const receiver = this.cheatReceivers.get(playerId);
    if (!player || !receiver || this.state.phase !== 'playing') return 'The console only works during a game.';
    const normalized = text.trim().toLowerCase();
    if (normalized === 'save') {
      const checkpoint = new GameCheckpoint(this.roomCode);
      this.checkpoints.set(playerId, checkpoint.save(this.state, this.pickups, this.arrows.map(arrow => arrow.toSnapshot()), this.upgradesEarned));
      return `Checkpoint saved for room ${this.roomCode}.`;
    }
    if (normalized === 'restore') {
      const memento = this.checkpoints.get(playerId);
      const snapshot = memento ? new GameCheckpoint(this.roomCode).restore(memento) : undefined;
      if (!snapshot) return 'No checkpoint for this room.';
      this.restoreCheckpoint(snapshot);
      return `Checkpoint restored for room ${this.roomCode}.`;
    }
    const real = new GameConsoleContext(player, this.state, receiver);
    // Proxy: the interpreter only sees the proxy, which checks rights and limits before the real context.
    const context = new ConsoleContextProxy(real, { playerId, isHost }, () => this.state.enemies.length);
    try {
      parseCommand(text.slice(0, 100)).interpret(context);
    } catch (error) {
      if (!(error instanceof ConsoleError)) throw error;
      context.say(error.message);
    }
    return real.lines.join(' ');
  }

  /** Stores the input and queues it as one movement step. Clicks stay until used. */
  public setInput(playerId: number, input: PlayerInput): void {
    const old = this.inputs.get(playerId);
    const moves = this.moves.get(playerId);
    if (!old || !moves) return;
    const next: PlayerInput = {
      up: input.up === true,
      down: input.down === true,
      left: input.left === true,
      right: input.right === true,
      aim: Number.isFinite(input.aim) ? input.aim : 0,
      attack: old.attack || input.attack === true,
      shoot: old.shoot || input.shoot === true,
      seq: Number.isFinite(input.seq) ? input.seq : old.seq,
    };
    this.inputs.set(playerId, next);
    moves.push(next);
    if (moves.length > MAX_QUEUED_MOVES) moves.shift();
  }

  public update(dt: number): void {
    this.state.effects = [];
    this.lifecycle.update(this, dt);
  }

  /** Used by PlayingState only. */
  public runPlayingTick(dt: number): void {
    const state = this.state;
    state.banner = Math.max(0, state.banner - dt);
    for (const player of state.players) this.updatePlayer(player, dt);
    this.updateArrows(dt);
    state.arrows = this.arrows;
    for (const enemy of state.enemies) this.updateEnemy(enemy, dt);

    if (state.players.every(player => player.hp <= 0)) this.setLifecycleState(new DefeatState());
    else if (state.enemies.length === 0) this.setLifecycleState(state.level >= LAST_LEVEL ? new VictoryState() : new FloorTransitionState());
  }

  /** State Context operation: switches behaviour, then lets the new state initialise itself. */
  public setLifecycleState(next: GameLifecycleState): void {
    this.lifecycle = next;
    next.enter(this);
  }

  /** FloorTransitionState clears queued movement so players cannot move during the transition. */
  public clearQueuedMoves(): void { this.moves.forEach(moves => { moves.length = 0; }); }

  /** New maze and enemies; players back to the start room. */
  /** Called by FloorTransitionState after its short transition delay. */
  public beginNextFloor(): void {
    const state = this.state;
    state.level++;
    this.theme = themeForLevel(state.level);
    this.floorRules = this.theme.createFloorRules();
    state.theme = this.theme.id;
    state.themeVisuals = visualsFrom(this.theme);
    const layout = createMazeLayout(this.theme.mazeVariant);
    state.maze = layout.tiles;
    state.iceTiles = layout.iceTiles;
    state.fireTiles = layout.fireTiles;
    state.healingTiles = layout.healingTiles;
    this.pickups = createPickups(state.level, layout.tiles, [...layout.iceTiles, ...layout.fireTiles, ...layout.healingTiles]);
    state.pickups = this.pickups;
    state.enemies = createEnemies(state.level, state.maze, state.players.length, layout.fireTiles);
    state.players.forEach((player, index) => Object.assign(player, playerSpawn(index), { ammo: player.maxAmmo }));
    this.arrows = [];
    state.arrows = [];
    state.banner = 2.2;
  }

  /** Restores the full room, including every enemy and all floor objects. */
  private restoreCheckpoint(snapshot: {
    state: GameState;
    arrows: ReturnType<Arrow['toSnapshot']>[];
    upgrades: Array<[number, number]>;
  }): void {
    const restored = structuredClone(snapshot.state);
    const enemyFactory = new EnemyFactory();
    restored.enemies = restored.enemies.map(enemy => enemyFactory.restore(enemy));
    this.pickups = restored.pickups.map(restorePickup);
    restored.pickups = this.pickups;
    this.arrows = snapshot.arrows.map(Arrow.fromSnapshot);
    restored.arrows = this.arrows;
    restored.effects = [];
    Object.assign(this.state, restored);

    this.theme = themeForLevel(this.state.level);
    this.floorRules = this.theme.createFloorRules();
    this.upgradesEarned.clear();
    this.weapons.clear();
    for (const [id, count] of snapshot.upgrades) this.upgradesEarned.set(id, count);
    this.cheats.clear();
    this.cheatReceivers.clear();
    for (const player of this.state.players) {
      let weapon: Weapon = new Sword();
      for (let index = 0; index < (this.upgradesEarned.get(player.id) ?? 0); index++) weapon = new UPGRADES[index](weapon);
      this.weapons.set(player.id, weapon);
      this.cheats.set(player.id, new CheatInvoker());
      this.cheatReceivers.set(player.id, new CheatReceiver(player, this.state));
      this.describeWeapon(player);
      this.moves.get(player.id)!.length = 0;
    }
  }

  /** Decorator: wraps the weapon in an upgrade every few kills. */
  private upgradeWeapon(player: Player): void {
    const earned = Math.min(Math.floor(player.kills / KILLS_PER_UPGRADE), UPGRADES.length);
    let have = this.upgradesEarned.get(player.id) ?? 0;
    while (have < earned) {
      const Upgrade = UPGRADES[have++];
      this.weapons.set(player.id, new Upgrade(this.weapons.get(player.id)!));
    }
    this.upgradesEarned.set(player.id, have);
    this.describeWeapon(player);
  }

  /** Copies weapon stats into the player for display. */
  private describeWeapon(player: Player): void {
    const weapon = this.weapons.get(player.id)!;
    player.weapon = { name: weapon.name(), damage: weapon.damage(), reach: weapon.reach() };
  }

  private createPlayer(id: number, index: number): Player {
    const { x, y } = playerSpawn(index);
    return { id, x, y, r: 18, hp: 6, maxHp: 6, aim: 0, attack: 0, cooldown: 0, hurt: 0, speed: 245, environmentTimer: 0, kills: 0, weapon: { name: '', damage: 0, reach: 0 }, ammo: MAX_AMMO, maxAmmo: MAX_AMMO, godMode: false, shield: 0, notice: '', noticeTimer: 0, inputSeq: 0 };
  }

  private updatePlayer(player: Player, dt: number): void {
    player.noticeTimer = Math.max(0, player.noticeTimer - dt);
    const moves = this.moves.get(player.id)!;
    if (player.hp <= 0) { moves.length = 0; return; }
    const input = this.inputs.get(player.id)!;

    player.aim = input.aim;
    player.attack = Math.max(0, player.attack - dt);
    player.cooldown = Math.max(0, player.cooldown - dt);
    player.hurt = Math.max(0, player.hurt - dt);

    for (const move of moves) {
      movePlayer(player, move, MOVE_STEP, this.state.maze, this.state.enemies);
      player.inputSeq = move.seq;
    }
    moves.length = 0;

    const hpBefore = player.hp;
    const floorResult = this.floorRules.apply(player, this.state, dt);
    if (player.godMode) player.hp = Math.max(player.hp, hpBefore); // god mode
    if (floorResult !== 'none') this.events.notify({ type: floorResult, x: player.x, y: player.y });
    this.collectPickup(player);

    if (input.attack) {
      input.attack = false;
      this.swingSword(player);
    }
    if (input.shoot) {
      input.shoot = false;
      this.shootArrow(player);
    }
  }

  /** Visitors: pick up the first item here that the player can use. Composite client: a chest is handled like any other item. */
  private collectPickup(player: Player): void {
    const needs = new NeedsPickupVisitor(player);
    const pickup = this.pickups.find(item => distance(player, item) < player.r + 14 && item.accept(needs));
    if (!pickup) return;

    pickup.accept(new CollectPickupVisitor(player));
    const { text, color } = pickup.accept(new DescribePickupVisitor());
    player.notice = text;
    player.noticeTimer = 2;
    this.pickups = this.pickups.filter(item => item !== pickup);
    this.state.pickups = this.pickups;
    this.events.notify({ type: 'pickup-collected', x: pickup.x, y: pickup.y, color });
  }

  private swingSword(player: Player): void {
    if (player.cooldown > 0) return;
    player.attack = SWING_TIME;
    player.cooldown = 0.35;

    const state = this.state;
    const weapon = this.weapons.get(player.id)!;
    for (const enemy of state.enemies) {
      const angle = Math.atan2(enemy.y - player.y, enemy.x - player.x);
      const inReach = distance(player, enemy) < weapon.reach() && Math.cos(angle - player.aim) > -0.15;
      if (!inReach || !hasClearLine(player, enemy, state.maze)) continue;

      enemy.hp -= weapon.damage();
      enemy.hit = 0.16;
      moveBody(enemy, Math.cos(angle) * 20, Math.sin(angle) * 20, state.maze);
      this.events.notify({ type: 'enemy-hit', x: enemy.x, y: enemy.y });
    }

    this.creditKills(player);
  }

  /** Removes dead enemies and credits the kills. */
  private creditKills(player: Player): void {
    const state = this.state;
    const before = state.enemies.length;
    state.enemies = state.enemies.filter(enemy => {
      if (enemy.hp > 0) return true;
      this.events.notify({ type: 'enemy-defeated', x: enemy.x, y: enemy.y });
      return false;
    });
    player.kills += before - state.enemies.length;
    this.upgradeWeapon(player);
  }

  /** Prototype: every arrow is a clone. */
  private shootArrow(player: Player): void {
    if (player.cooldown > 0 || player.ammo <= 0) return;
    player.ammo--;
    player.cooldown = SHOOT_COOLDOWN;

    const startX = player.x + Math.cos(player.aim) * (player.r + 4);
    const startY = player.y + Math.sin(player.aim) * (player.r + 4);
    const blocked = isWallAt(this.state.maze, startX, startY); // against a wall: shoot from the body
    this.arrows.push(ARROW_PROTOTYPE.clone().launch(player.id, blocked ? player.x : startX, blocked ? player.y : startY, player.aim));
  }

  private updateArrows(dt: number): void {
    const flying: Arrow[] = [];
    for (const arrow of this.arrows) this.flyArrow(arrow, dt, flying);
    this.arrows = flying;
  }

  /** Moves one arrow; survivors and copies go to `flying`. */
  private flyArrow(arrow: Arrow, dt: number, flying: Arrow[]): void {
    const { maze, enemies, players } = this.state;
    const owner = players.find(p => p.id === arrow.ownerId)!;
    const total = arrow.stats.speed * dt;
    const steps = Math.max(1, Math.ceil(total / ARROW_STEP));
    const step = total / steps;
    const copies: Arrow[] = [];

    for (let i = 0; i < steps; i++) {
      const nextX = arrow.x + Math.cos(arrow.angle) * step;
      const nextY = arrow.y + Math.sin(arrow.angle) * step;

      if (isWallAt(maze, nextX, nextY)) {
        if (arrow.bouncesLeft <= 0) { flying.push(...copies); return; } // no bounces left
        const hitSide = isWallAt(maze, nextX, arrow.y);
        const hitTop = isWallAt(maze, arrow.x, nextY);
        if (hitSide && !hitTop) arrow.angle = Math.PI - arrow.angle;
        else if (hitTop && !hitSide) arrow.angle = -arrow.angle;
        else arrow.angle += Math.PI; // corner
        arrow.bouncesLeft--;
        this.events.notify({ type: 'arrow-bounce', x: arrow.x, y: arrow.y });
        // Prototype: from floor 5 every bounce splits the arrow.
        if (this.state.level >= SPLIT_FROM_LEVEL) copies.push(arrow.clone().turn(SPLIT_ANGLE));
        continue;
      }

      arrow.x = nextX;
      arrow.y = nextY;
      const target = enemies.find(enemy => distance(arrow, enemy) < enemy.r + 4);
      if (target) {
        target.hp -= arrow.stats.damage;
        target.hit = 0.16;
        moveBody(target, Math.cos(arrow.angle) * 12, Math.sin(arrow.angle) * 12, maze);
        this.events.notify({ type: 'enemy-hit', x: target.x, y: target.y });
        this.creditKills(owner);
        flying.push(...copies);
        return;
      }
    }
    flying.push(arrow, ...copies);
  }

  private updateEnemy(enemy: Enemy, dt: number): void {
    const { maze, players } = this.state;
    enemy.hit = Math.max(0, enemy.hit - dt);
    enemy.attackTimer -= dt;
    if (this.state.enemiesFrozen) return; // freeze cheat

    const alive = players.filter(p => p.hp > 0);
    const visible = alive.filter(p => canSee(enemy, p, this.settings.sight, maze));
    const target = nearest(enemy, visible);

    strategyFor(enemy, target).move(enemy, { maze, target, dt });

    // Chain of Responsibility: the damage rules decide what a hit does.
    if (enemy.attackTimer > 0) return;
    for (const victim of alive.filter(p => distance(p, enemy) < 41)) {
      const outcome = this.damageChain.handle({ victim, amount: this.settings.damage });
      if (outcome === 'ignored') continue;
      enemy.attackTimer = 1.05;
      this.events.notify({ type: outcome === 'shield-broken' ? 'shield-broken' : 'player-hit', x: victim.x, y: victim.y });
      break;
    }
  }
}

function nearest(from: Enemy, players: Player[]): Player | undefined {
  let best: Player | undefined;
  for (const player of players) {
    if (!best || distance(from, player) < distance(from, best)) best = player;
  }
  return best;
}
