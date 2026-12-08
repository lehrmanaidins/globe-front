import { launch, gotoHome, openSoloModal } from "./driver.mjs";
import {
  startSoloGame,
  spawn,
  waitForSpawnPhaseEnd,
  clickWorld,
  findExpansionTile,
  attack,
  setAttackRatio,
} from "./game.mjs";
const out = "/tmp/claude-1000/s/910148394168/scratchpad";
const { browser, page } = await launch({ rafIntervalMs: 3000 });
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error" || /shader|program|GLSL/i.test(m.text())) {
    errors.push(m.text().slice(0, 400));
  }
});
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message.slice(0, 400)));
try {
  await gotoHome(page);
  await openSoloModal(page);
  await startSoloGame(page, { bots: 5, instantBuild: true, infiniteGold: true });
  const tile = await spawn(page);
  await waitForSpawnPhaseEnd(page);
  await setAttackRatio(page, 0.8);
  for (let i = 0; i < 3; i++) {
    const t = await findExpansionTile(page, tile);
    if (t) await attack(page, t.x, t.y);
    await page.waitForTimeout(8000);
  }
  // A radar, then a SAM beside it.
  await page.keyboard.press("Digit6");
  await page.waitForTimeout(1500);
  await page.keyboard.press("Digit3");
  await page.waitForTimeout(1000);
  await clickWorld(page, tile.x + 1, tile.y + 1);
  await page.waitForTimeout(8000);
  await page.keyboard.press("Digit6");
  await page.waitForTimeout(1500);
  await page.keyboard.press("Digit2");
  await page.waitForTimeout(1000);
  const spot = await page.evaluate(async (t) => {
    const g = document.querySelector("build-menu").game;
    const me = g.myPlayer();
    for (let dy = -16; dy <= 16; dy += 2) {
      for (let dx = -16; dx <= 16; dx += 2) {
        if (!g.isValidCoord(t.x + dx, t.y + dy)) continue;
        const r = g.ref(t.x + dx, t.y + dy);
        const a = await me.actions(r, ["SAM Launcher"]);
        const b = a.buildableUnits?.find((u) => u.type === "SAM Launcher");
        if (b && b.canBuild !== false) return { x: t.x + dx, y: t.y + dy };
      }
    }
    return null;
  }, tile);
  console.log("sam spot", JSON.stringify(spot));
  console.log(
    "sam at spawn",
    JSON.stringify(
      await page.evaluate(async (t) => {
        const g = document.querySelector("build-menu").game;
        const me = g.myPlayer();
        const a = await me.actions(g.ref(t.x, t.y), ["SAM Launcher"]);
        return JSON.parse(
          JSON.stringify(
            {
              owned: me.numTilesOwned(),
              b: a.buildableUnits,
              disabled: g.config().isUnitDisabled("SAM Launcher"),
            },
            (_k, v) => (typeof v === "bigint" ? String(v) : v),
          ),
        );
      }, tile),
    ).slice(0, 600),
  );
  if (spot) await clickWorld(page, spot.x, spot.y);
  await page.waitForTimeout(12000);
  const state = await page.evaluate(() => {
    const g = document.querySelector("build-menu").game;
    const me = g.myPlayer();
    return {
      radars: me.units("Radar").map((u) => [u.tile(), u.radarAim()]),
      sams: me.units("SAM Launcher").map((u) => u.tile()),
    };
  });
  console.log("state", JSON.stringify(state));
  // Hold a SAM ghost so the network shows.
  await page.keyboard.press("Digit6");
  await page.waitForTimeout(1500);
  await page.keyboard.press("Digit2");
  await page.waitForTimeout(1500);
  const th = await page.evaluate(() => {
    const t = document.querySelector("build-menu").transformHandler;
    return !!t;
  });
  await page.mouse.move(640, 360);
  await page.waitForTimeout(9000);
  await page.screenshot({ path: `${out}/network-ghost.png` });
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(9000);
  await page.screenshot({ path: `${out}/network-ghost-far.png` });
  console.log("th", th);
} finally {
  console.log("errors", JSON.stringify(errors, null, 1));
  await browser.close();
}
