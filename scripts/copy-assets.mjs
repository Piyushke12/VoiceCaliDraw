// Copies runtime assets that must be served from our own origin (no CDNs):
//  - Excalidraw fonts  -> public/fonts      (window.EXCALIDRAW_ASSET_PATH = "/")
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const pub = join(root, "public");

const fontsSrc = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
if (existsSync(fontsSrc)) {
  cpSync(fontsSrc, join(pub, "fonts"), { recursive: true });
  console.log("copied Excalidraw fonts -> public/fonts");
}

