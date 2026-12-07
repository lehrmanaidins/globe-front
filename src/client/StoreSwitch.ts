/**
 * The store sold OpenFront's items and paid OpenFront, so it is switched off:
 * no menu entry, no page, no buy buttons, no links into it. The code stays so
 * a store of this game's own can be built on it later — flip `enabled` then.
 *
 * Tests of the store code turn it on (tests/setup.ts).
 */
export const storeSwitch = { enabled: false };

export function storeEnabled(): boolean {
  return storeSwitch.enabled;
}
