import { launch, gotoHome, openSoloModal } from "./.claude/skills/run-openfront/driver.mjs";
import { startSoloGame, gameState } from "./.claude/skills/run-openfront/game.mjs";
const out = "/tmp/claude-1000/s/910148394168/scratchpad/shots";
const { browser, page } = await launch({ rafIntervalMs: 3000 });
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 300)); });
await gotoHome(page);
await openSoloModal(page);
await startSoloGame(page, { bots: 20, map: "World (Small)" });
console.log(JSON.stringify(await gameState(page)));
await page.waitForTimeout(4000);
await page.screenshot({ path: `${out}/g1-start.png` });
const N = 512;
async function look(x, y, scale, name) {
  await page.evaluate(([x, y, s]) => {
    const t = document.querySelector("build-menu").transformHandler;
    t.clearTarget?.();
    t.scale = s;
    const c = t.centerTile();
    t.offsetX += x - c.x;
    t.offsetY += y - c.y;
    t.changed = true;
  }, [x, y, scale]);
  await page.waitForTimeout(6500);
  await page.screenshot({ path: `${out}/${name}.png` });
}
const minZ = await page.evaluate(() => document.querySelector("build-menu").transformHandler.scale);
console.log("scale", minZ);
await look(1.5 * N, 1.5 * N, 0.3, "g2-africa-far");
await look(1.5 * N, 0.75 * N, 0.3, "g3-north");
await look(1.4 * N, 0.95 * N, 1.5, "g4-europe-close");
await look(3.5 * N, 1.75 * N, 0.3, "g5-pacific");
await browser.close();
