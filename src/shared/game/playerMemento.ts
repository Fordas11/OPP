import type { Player } from '../core/types.js';

type PlayerSnapshot = Pick<Player, 'x' | 'y' | 'hp' | 'speed' | 'ammo' | 'shield' | 'godMode'>;

/** Opaque token: its saved values are deliberately not exposed to callers. */
export interface PlayerMemento { readonly __playerMemento: unique symbol; }

// Only this module can read the snapshots. A caretaker may store a token but
// cannot inspect or alter the saved state.
const snapshots = new WeakMap<object, PlayerSnapshot>();

/** Originator: the only class that can create and restore a player's state. */
export class PlayerCheckpoint {
  public constructor(private readonly player: Player) {}

  public save(): PlayerMemento {
    const token = {} as PlayerMemento;
    snapshots.set(token, {
      x: this.player.x, y: this.player.y, hp: this.player.hp,
      speed: this.player.speed, ammo: this.player.ammo,
      shield: this.player.shield, godMode: this.player.godMode,
    });
    return token;
  }

  public restore(token: PlayerMemento): boolean {
    const snapshot = snapshots.get(token);
    if (!snapshot) return false;
    Object.assign(this.player, structuredClone(snapshot));
    return true;
  }
}
