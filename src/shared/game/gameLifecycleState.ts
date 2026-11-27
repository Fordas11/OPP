import type { Game } from './game.js';

/** State pattern: every game phase decides how Game reacts to an update tick. */
export interface GameLifecycleState {
  enter(game: Game): void;
  update(game: Game, dt: number): void;
}

/** Normal combat and movement state. */
export class PlayingState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'playing'; }
  public update(game: Game, dt: number): void { game.runPlayingTick(dt); }
}

/** A short protected pause between cleared floors. */
export class FloorTransitionState implements GameLifecycleState {
  private remaining = 1.2;
  public enter(game: Game): void {
    game.state.phase = 'transition';
    game.state.banner = this.remaining;
    game.clearQueuedMoves();
  }
  public update(game: Game, dt: number): void {
    this.remaining = Math.max(0, this.remaining - dt);
    game.state.banner = this.remaining;
    if (this.remaining === 0) {
      game.beginNextFloor();
      game.setLifecycleState(new PlayingState());
    }
  }
}

/** Terminal state after the team clears floor five. */
export class VictoryState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'victory'; }
  public update(_game: Game, _dt: number): void { /* Game is complete. */ }
}

/** Terminal state after every player has fallen. */
export class DefeatState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'defeat'; }
  public update(_game: Game, _dt: number): void { /* Wait for restart. */ }
}
