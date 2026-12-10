import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);
const source = new URL("ui/public/aphendo.svg", root);
// Keep the checked-in, approved Sophie SVG as the source for every desktop icon format.
const output = mkdtempSync(join(tmpdir(), "aphendo-icons-"));
try {
  execFileSync(process.execPath, [require.resolve("@tauri-apps/cli/tauri.js"), "icon", fileURLToPath(source), "--output", output], { cwd: root, stdio: "inherit" });
  for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico", "icon.icns"]) {
    copyFileSync(join(output, name), new URL(`src-tauri/icons/${name}`, root));
  }
} finally {
  rmSync(output, { recursive: true, force: true });
}
