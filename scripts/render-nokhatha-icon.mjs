// Renders packaging/nokhatha/icon.svg, Nokhatha's 824x824 full-square art, to
// packaging/nokhatha/icon.icns (macOS only). The rounded body and the 100px
// margin are baked in here, as scripts/render-app-icon.mjs bakes them into the
// official icon, and Apple's sips and iconutil make the icns, for the reason
// in scripts/render-app-icns.mjs.
// To change the icon, replace icon.svg with other art of that size, then run:
//   pnpm exec electron scripts/render-nokhatha-icon.mjs
// `--png <file>` also keeps the 1024px picture it made the icns from.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "packaging", "nokhatha");
const work = mkdtempSync(join(tmpdir(), "nokhatha-icon-"));
app.setPath("userData", join(work, "profile"));

async function render() {
  const art = readFileSync(join(folder, "icon.svg"), "utf8");
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 1024,
    transparent: true,
    backgroundColor: "#00000000",
    webPreferences: { offscreen: true },
  });
  const shaped = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" style="display:block" viewBox="0 0 1024 1024">
    <defs><clipPath id="mac-body"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath></defs>
    <g clip-path="url(#mac-body)">${art.replace(/<svg /, '<svg x="100" y="100" width="824" height="824" ')}</g>
  </svg>`;
  const html = `<!doctype html><html style="overflow:hidden;background:transparent"><body style="margin:0;overflow:hidden;background:transparent">${shaped}</body></html>`;
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const { width, height } = image.getSize();
  if (width !== 1024 || height !== 1024) throw new Error(`rendered ${width}x${height}, not 1024x1024`);

  const png = join(work, "icon.png");
  writeFileSync(png, image.toPNG());

  const iconset = join(work, "icon.iconset");
  mkdirSync(iconset);
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${points}x${points}${scale === 2 ? "@2x" : ""}.png`;
      const pixels = String(points * scale);
      execFileSync("sips", ["-z", pixels, pixels, png, "--out", join(iconset, name)], { stdio: "ignore" });
    }
  }
  const icns = join(folder, "icon.icns");
  execFileSync("iconutil", ["--convert", "icns", "--output", icns, iconset]);
  console.log(`wrote ${icns}`);
  const kept = process.argv.indexOf("--png");
  if (kept !== -1 && process.argv[kept + 1]) copyFileSync(png, process.argv[kept + 1]);
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    await render();
  } catch (error) {
    console.error(error);
    code = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  app.exit(code);
});
