import { launch, gotoHome, openSoloModal } from "./driver.mjs";
import {
  startSoloGame,
  spawn,
  waitForSpawnPhaseEnd,
  clickWorld,
  gameState,
} from "./game.mjs";
const out = "/tmp/claude-1000/s/910148394168/scratchpad";
const { browser, page } = await launch({ rafIntervalMs: 3000 });
try {
  await gotoHome(page);
  await openSoloModal(page);
  await startSoloGame(page, {
    bots: 5,
    instantBuild: true,
    infiniteGold: true,
  });
  const tile = await spawn(page);
  await waitForSpawnPhaseEnd(page);
  await page.waitForTimeout(4000);
  await page.keyboard.press("Digit6");
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${out}/radar-bar.png` });
  await page.keyboard.press("Digit3");
  await page.waitForTimeout(1000);
  await clickWorld(page, tile.x + 1, tile.y + 1);
  await page.waitForTimeout(8000);
  const radars = await page.evaluate(() => {
    const g = document.querySelector("build-menu").game;
    return g.myPlayer().units("Radar").length;
  });
  console.log(
    "radars",
    radars,
    JSON.stringify(await gameState(page)).slice(0, 200),
  );
  await page.keyboard.press("Digit6");
  await page.waitForTimeout(1500);
  await page.keyboard.press("Digit2");
  await page.waitForTimeout(1000);
  await clickWorld(page, tile.x - 2, tile.y + 2);
  await page.waitForTimeout(16000);
  const sams = await page.evaluate(() => {
    const g = document.querySelector("build-menu").game;
    return g
      .myPlayer()
      .units("SAM Launcher")
      .map((u) => u.radarLinks());
  });
  console.log("sam links", JSON.stringify(sams));
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(7000);
  await page.screenshot({ path: `${out}/radar-built.png` });
} finally {
  await browser.close();
}
