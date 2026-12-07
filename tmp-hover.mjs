import {
  launch,
  gotoHome,
  openSoloModal,
} from "./.claude/skills/run-openfront/driver.mjs";
import {
  startSoloGame,
  gameState,
  spawn,
  waitForSpawnPhaseEnd,
  waitForTick,
  worldToScreen,
} from "./.claude/skills/run-openfront/game.mjs";
const out = "/tmp/claude-1000/s/910148394168/scratchpad/shots";
const { browser, page } = await launch({ rafIntervalMs: 2000 });
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await gotoHome(page);
await openSoloModal(page);
await startSoloGame(page, { bots: 30, map: "World (Small)" });
await spawn(page);
await waitForSpawnPhaseEnd(page);
await waitForTick(page, (await gameState(page)).ticks + 250, 300000);
await page.keyboard.press("KeyP");
const N = 512;
const spot = await page.evaluate((N) => {
  const g = document.querySelector("build-menu").game;
  let best = null;
  // Folded edges: F0..F3 top/bottom (y = N, 2N) and the T/B faces' sides.
  for (const y0 of [N, 2 * N])
    for (let x = 0; x < 4 * N; x += 2) {
      const a = g.ref(x, y0 - 6),
        b = g.ref(x, y0 + 5);
      if (!g.hasOwner(a) || !g.hasOwner(b)) continue;
      const oa = g.owner(a),
        ob = g.owner(b);
      if (oa !== ob) continue;
      const score = oa.numTilesOwned();
      if (!best || score > best.score)
        best = { x, y: y0, score, name: oa.name() };
    }
  return best;
}, N);
console.log("spot", JSON.stringify(spot));
for (const [s, name] of [
  [2, "h-edge-2"],
  [5, "h-edge-5"],
  [1, "h-edge-1"],
]) {
  await page.evaluate(
    ([s, x, y]) => {
      const t = document.querySelector("build-menu").transformHandler;
      t.clearTarget?.();
      t.scale = s;
      const c = t.centerTile();
      t.offsetX += x - c.x;
      t.offsetY += y - c.y;
      t.changed = true;
    },
    [s, spot.x, spot.y],
  );
  await page.waitForTimeout(4500);
  const p = await worldToScreen(page, spot.x + 0.5, spot.y + 3.5);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(5000);
  await page.screenshot({ path: `${out}/${name}.png` });
}
await browser.close();
