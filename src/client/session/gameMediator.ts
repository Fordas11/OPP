/**
 * Mediator contract. UI colleagues use this interface instead of calling each
 * other or reaching directly into networking, input, and screen classes.
 */
export interface GameMediator {
  createRoom(): Promise<void>;
  joinRoom(rawCode: string): Promise<void>;
  startGame(): void;
  restart(): void;
  leave(message?: string): void;
  togglePause(): void;

  isPlaying(): boolean;
  pressKey(code: string): void;
  releaseKey(code: string): void;
  releaseAllKeys(): void;
  moveMouse(event: MouseEvent, canvas: HTMLCanvasElement): void;
  attack(): void;
  shoot(): void;
  sendCheat(code: string): void;
  undoCheat(): void;
  openConsole(): void;
  sendConsole(text: string): void;
}
