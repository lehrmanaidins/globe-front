import { listedMaps, maps } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, test } from "vitest";

describe("listedMaps", () => {
  test("keeps every map that isn't hidden", () => {
    expect(listedMaps).toEqual(maps.filter((m) => m.hidden !== true));
  });

  test("lists only the globe maps", () => {
    expect(maps.length).toBeGreaterThan(0);
    for (const m of maps) expect(m.type.startsWith("World")).toBe(true);
  });
});
