import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../src/client/components/DesktopNavBar";
import "../../src/client/components/MobileNavBar";
import type { PurchaseButton } from "../../src/client/components/PurchaseButton";
import "../../src/client/components/PurchaseButton";
import { storeEnabled, storeSwitch } from "../../src/client/StoreSwitch";

// jsdom has no ResizeObserver; some nav children construct one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Mountable = HTMLElement & { updateComplete: Promise<unknown> };

async function mount<T extends Mountable>(tag: string): Promise<T> {
  const el = document.createElement(tag) as T;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const storeItem = (root: ParentNode) =>
  root.querySelector('[data-page="page-item-store"]');

// The store sold OpenFront's items, so it is off in the game; tests/setup.ts
// turns it on for the store's own tests. These run with it as players get it.
describe("store switch", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    window.currentPageId = "page-play";
  });
  afterEach(() => {
    storeSwitch.enabled = true;
  });

  it("is off in the game", async () => {
    // Fresh copy of the module, without the test setup's override.
    vi.resetModules();
    const fresh = await import("../../src/client/StoreSwitch");
    expect(fresh.storeEnabled()).toBe(false);
  });

  describe("when off", () => {
    beforeEach(() => {
      storeSwitch.enabled = false;
    });

    it("leaves the store out of both nav bars", async () => {
      expect(storeEnabled()).toBe(false);
      expect(storeItem(await mount("desktop-nav-bar"))).toBeNull();
      expect(storeItem(await mount("mobile-nav-bar"))).toBeNull();
    });

    it("renders no buy button", async () => {
      const button = document.createElement(
        "purchase-button",
      ) as PurchaseButton;
      button.dollarPrice = "$5";
      document.body.appendChild(button);
      await button.updateComplete;
      expect(button.querySelector("button")).toBeNull();
    });
  });

  describe("when on", () => {
    it("shows the store in both nav bars", async () => {
      storeSwitch.enabled = true;
      expect(storeItem(await mount("desktop-nav-bar"))).not.toBeNull();
      expect(storeItem(await mount("mobile-nav-bar"))).not.toBeNull();
    });
  });
});
