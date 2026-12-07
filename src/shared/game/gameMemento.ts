import type { ArrowSnapshot } from '../weapons/arrow.js';
import type { GameState } from '../core/types.js';
import { snapshotPickup, type Pickup, type PickupSnapshot } from '../pickups/pickups.js';

interface GameSnapshotState extends Omit<GameState, 'pickups'> {
  pickups: PickupSnapshot[];
}

/** Full room state at one precise moment. It is never exposed outside this module. */
interface GameSnapshot {
  roomCode: string;
  state: GameSnapshotState;
  arrows: ArrowSnapshot[];
  upgrades: Array<[number, number]>;
}

/** Opaque Memento token: callers can store it, but cannot inspect its state. */
export interface GameMemento { readonly __gameMemento: unique symbol; }

const snapshots = new WeakMap<object, GameSnapshot>();

/** Originator helper. Only it can put a snapshot into, or read one from, a Memento. */
export class GameCheckpoint {
  public constructor(private readonly roomCode: string) {}

  public save(state: GameState, pickups: Pickup[], arrows: ArrowSnapshot[], upgrades: Map<number, number>): GameMemento {
    const token = {} as GameMemento;
    // EnemyInstance stores kind/r/maxHp/speed behind Flyweight getters. A raw
    // structuredClone would lose getters, so copy its public JSON shape first.
    const stateForSnapshot: GameSnapshotState = {
      ...state,
      pickups: pickups.map(snapshotPickup),
      enemies: state.enemies.map(enemy => ({
        id: enemy.id, kind: enemy.kind, x: enemy.x, y: enemy.y, r: enemy.r,
        hp: enemy.hp, maxHp: enemy.maxHp, speed: enemy.speed, hit: enemy.hit,
        attackTimer: enemy.attackTimer, wobble: enemy.wobble,
        wanderAngle: enemy.wanderAngle, wanderTime: enemy.wanderTime,
      })),
    };
    snapshots.set(token, structuredClone({ roomCode: this.roomCode, state: stateForSnapshot, arrows, upgrades: [...upgrades] }));
    return token;
  }

  /** A token from another room is deliberately rejected. */
  public restore(token: GameMemento): GameSnapshot | undefined {
    const snapshot = snapshots.get(token);
    if (!snapshot || snapshot.roomCode !== this.roomCode) return undefined;
    return structuredClone(snapshot);
  }
}
