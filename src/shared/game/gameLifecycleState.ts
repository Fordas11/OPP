import type { Game } from './game.js';

export interface GameLifecycleState {
  enter(game: Game): void;
  update(game: Game, dt: number): void;
}

export class PlayingState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'playing'; }
  public update(game: Game, dt: number): void { game.runPlayingTick(dt); }
}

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

export class VictoryState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'victory'; }
  public update(_game: Game, _dt: number): void { /* Game is complete. */ }
}

export class DefeatState implements GameLifecycleState {
  public enter(game: Game): void { game.state.phase = 'defeat'; }
  public update(_game: Game, _dt: number): void { /* Wait for restart. */ }
}
