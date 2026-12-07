import type { EnemyKind } from '../enemies/enemyFactory.js';
import { ConsoleError, type ConsoleContext } from './interpreter.js';

export const MAX_ENEMIES = 30; // console spawns stop at this many enemies on the floor

/** Who is typing in the console. */
export interface ConsoleUser {
  playerId: number;
  isHost: boolean;
}

/**
 * Proxy (protection): stands in front of the real GameConsoleContext and has the same interface,
 * so the Interpreter does not know it talks to a proxy.
 * Before passing a command on it checks:
 *  - rights: commands that change the game for everyone (god, freeze, spawn) are host only;
 *  - limits: spawn cannot push the floor over MAX_ENEMIES;
 *  - log: every command that changes the game is written to the server log.
 * A refused command throws ConsoleError, so the rest of the line is not run.
 */
export class ConsoleContextProxy implements ConsoleContext {
  public constructor(
    private readonly real: ConsoleContext,
    private readonly user: ConsoleUser,
    private readonly enemyCount: () => number,
  ) {}

  public say(text: string): void { this.real.say(text); }

  public heal(): void {
    this.log('heal');
    this.real.heal();
  }

  public setSpeed(speed: number): void {
    this.log(`speed ${speed}`);
    this.real.setSpeed(speed);
  }

  public setGodMode(on: boolean): void {
    this.requireHost('god mode');
    this.log(`god ${on ? 'on' : 'off'}`);
    this.real.setGodMode(on);
  }

  public setEnemiesFrozen(on: boolean): void {
    this.requireHost('freeze enemies');
    this.log(`freeze ${on ? 'on' : 'off'}`);
    this.real.setEnemiesFrozen(on);
  }

  public spawn(kind: EnemyKind, count: number): void {
    this.requireHost('spawn enemies');
    if (this.enemyCount() + count > MAX_ENEMIES) {
      throw new ConsoleError(`Too many enemies (max ${MAX_ENEMIES} on the floor).`);
    }
    this.log(`spawn ${kind} ${count}`);
    this.real.spawn(kind, count);
  }

  public giveArrows(amount: number): void {
    this.log(`give arrows ${amount}`);
    this.real.giveArrows(amount);
  }

  public giveShield(amount: number): void {
    this.log(`give shield ${amount}`);
    this.real.giveShield(amount);
  }

  private requireHost(action: string): void {
    if (!this.user.isHost) throw new ConsoleError(`Only the host can ${action}.`);
  }

  private log(command: string): void {
    console.log(`[console] player ${this.user.playerId + 1}${this.user.isHost ? ' (host)' : ''}: ${command}`);
  }
}
