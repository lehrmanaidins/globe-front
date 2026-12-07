// Add global mocks or configuration here if needed
import "vitest-canvas-mock";
// Registers the per-test DOM teardown. Imported here, and not from individual
// test files, so its hooks are registered before any test file's own -- see the
// hook-order note in that file.
import "./domTeardown";

// ServerEnv.gitCommit() throws when unset; the dev server sets GIT_COMMIT=DEV,
// so tests exercising server code (e.g. the lobby feed) mirror that.
process.env.GIT_COMMIT ??= "DEV";

// The store is switched off in the game (src/client/StoreSwitch.ts) but its
// code is kept for a store of this game's own; its tests run with it on.
// tests/client/StoreSwitch.test.ts checks the off state.
import { storeSwitch } from "../src/client/StoreSwitch";
storeSwitch.enabled = true;
