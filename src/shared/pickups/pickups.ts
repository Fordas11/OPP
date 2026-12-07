import { MAX_SHIELD } from '../core/constants.js';
import type { Player, PickupData } from '../core/types.js';

/**
 * Visitor: the items on the floor (elements) are a few fixed kinds,
 * but we need several different operations on them. Each operation is a visitor,
 * so the item classes do not grow every time we add one.
 */
export interface PickupVisitor<R> {
  visitHeart(pickup: HeartPickup): R;
  visitAmmo(pickup: AmmoPickup): R;
  visitShield(pickup: ShieldPickup): R;
  /** Gets the results of the chest's children and joins them into one. */
  visitChest(chest: ChestPickup, childResults: R[]): R;
}

/**
 * Composite: a chest holds other pickups (even other chests), and the game treats it like any single item.
 *
 *   Component = Pickup       Operation() = accept(), plus Add / Remove / GetChild
 *   Leaf      = HeartPickup, AmmoPickup, ShieldPickup
 *   Composite = ChestPickup  (keeps children, accept() goes down to every child)
 *   Client    = Game.collectPickup(), it never checks if an item is a chest
 *
 * Element base class. Own fields are sent to the browser as JSON, methods are not.
 */
export abstract class Pickup implements PickupData {
  public constructor(public readonly kind: PickupData['kind'], public readonly x: number, public readonly y: number, public readonly amount: number) {}

  /** Operation() */
  public abstract accept<R>(visitor: PickupVisitor<R>): R;

  /** Add(item). A leaf has no children. */
  public add(_item: Pickup): void { throw new Error(`${this.kind} cannot hold items.`); }

  /** Remove(item). A leaf has no children. */
  public remove(_item: Pickup): void { throw new Error(`${this.kind} cannot hold items.`); }

  /** GetChild(index). A leaf has no children. */
  public getChild(_index: number): Pickup | undefined { return undefined; }

  public childCount(): number { return 0; }
}

// ---------- Leaves ----------

export class HeartPickup extends Pickup {
  public constructor(x: number, y: number) { super('heart', x, y, 2); }
  public accept<R>(visitor: PickupVisitor<R>): R { return visitor.visitHeart(this); }
}

export class AmmoPickup extends Pickup {
  public constructor(x: number, y: number) { super('ammo', x, y, 8); }
  public accept<R>(visitor: PickupVisitor<R>): R { return visitor.visitAmmo(this); }
}

export class ShieldPickup extends Pickup {
  public constructor(x: number, y: number) { super('shield', x, y, 1); }
  public accept<R>(visitor: PickupVisitor<R>): R { return visitor.visitShield(this); }
}

// ---------- Composite ----------

export class ChestPickup extends Pickup {
  private readonly children: Pickup[] = [];

  public constructor(x: number, y: number) { super('chest', x, y, 0); }

  public override add(item: Pickup): void { this.children.push(item); }

  public override remove(item: Pickup): void {
    const index = this.children.indexOf(item);
    if (index !== -1) this.children.splice(index, 1);
  }

  public override getChild(index: number): Pickup | undefined { return this.children[index]; }

  public override childCount(): number { return this.children.length; }

  /** Operation(): runs the visitor on every child first, then lets the visitor join the results. */
  public accept<R>(visitor: PickupVisitor<R>): R {
    const results: R[] = [];
    for (let i = 0; i < this.childCount(); i++) results.push(this.getChild(i)!.accept(visitor));
    return visitor.visitChest(this, results);
  }

  /** The browser only needs to draw the chest, so the children are not sent. */
  public toJSON(): PickupData {
    return { kind: this.kind, x: this.x, y: this.y, amount: this.childCount() };
  }
}

export interface PickupSnapshot extends PickupData {
  children?: PickupSnapshot[];
}

/** Captures the nested chest contents that normal client JSON intentionally omits. */
export function snapshotPickup(pickup: Pickup): PickupSnapshot {
  const snapshot: PickupSnapshot = {
    kind: pickup.kind,
    x: pickup.x,
    y: pickup.y,
    amount: pickup.amount,
  };
  if (pickup instanceof ChestPickup) {
    snapshot.children = [];
    for (let index = 0; index < pickup.childCount(); index++) {
      const child = pickup.getChild(index);
      if (child) snapshot.children.push(snapshotPickup(child));
    }
  }
  return snapshot;
}

/** Restores snapshot data to real Visitor elements, including nested chests. */
export function restorePickup(data: PickupSnapshot): Pickup {
  switch (data.kind) {
    case 'heart': return new HeartPickup(data.x, data.y);
    case 'ammo': return new AmmoPickup(data.x, data.y);
    case 'shield': return new ShieldPickup(data.x, data.y);
    case 'chest': {
      const chest = new ChestPickup(data.x, data.y);
      for (const child of data.children ?? []) chest.add(restorePickup(child));
      return chest;
    }
  }
}

/** Visitor 1: would this player gain anything? If not, the item stays for a teammate. */
export class NeedsPickupVisitor implements PickupVisitor<boolean> {
  public constructor(private readonly player: Player) {}
  public visitHeart(): boolean { return this.player.hp < this.player.maxHp; }
  public visitAmmo(): boolean { return this.player.ammo < this.player.maxAmmo; }
  public visitShield(): boolean { return this.player.shield < MAX_SHIELD; }
  /** A chest is worth opening if anything inside is useful. */
  public visitChest(_chest: ChestPickup, childResults: boolean[]): boolean { return childResults.some(Boolean); }
}

/** Visitor 2: gives the item's bonus to the player. */
export class CollectPickupVisitor implements PickupVisitor<void> {
  public constructor(private readonly player: Player) {}
  public visitHeart(pickup: HeartPickup): void { this.player.hp = Math.min(this.player.maxHp, this.player.hp + pickup.amount); }
  public visitAmmo(pickup: AmmoPickup): void { this.player.ammo = Math.min(this.player.maxAmmo, this.player.ammo + pickup.amount); }
  public visitShield(pickup: ShieldPickup): void { this.player.shield = Math.min(MAX_SHIELD, this.player.shield + pickup.amount); }
  /** The children were already collected by ChestPickup.accept(). */
  public visitChest(): void {}
}

/** Visitor 3: text above the knight and particle color after pickup. */
export class DescribePickupVisitor implements PickupVisitor<{ text: string; color: string }> {
  public visitHeart(pickup: HeartPickup): { text: string; color: string } { return { text: `+${pickup.amount} HP`, color: '#ff6f91' }; }
  public visitAmmo(pickup: AmmoPickup): { text: string; color: string } { return { text: `+${pickup.amount} ARROWS`, color: '#f3d58b' }; }
  public visitShield(): { text: string; color: string } { return { text: 'SHIELD', color: '#7fb8ff' }; }
  public visitChest(_chest: ChestPickup, childResults: { text: string; color: string }[]): { text: string; color: string } {
    return { text: childResults.map(result => result.text).join(' '), color: '#e8b64c' };
  }
}
