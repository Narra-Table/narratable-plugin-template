import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const config = pkg.narratablePlugin ?? {};
const args = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`--${name} 需要一个值`);
  }
  return value;
}

const MAX_WINDOW_FILE_BYTES = 1 << 20; // 1 MiB (registry.go single-file limit)

const entry = option("entry") ?? config.entry ?? "src/index.ts";
const outdir = option("outdir") ?? config.outdir ?? "dist";
const outfile = path.join(outdir, "plugin.js");
const windowOutDir = path.join(outdir, "window");

const doormakerEntry = path.resolve(__dirname, "../packages/doormaker/src/index.ts");
const doormakerNodeModules = path.resolve(__dirname, "../packages/doormaker/node_modules");

rmSync(outdir, { recursive: true, force: true });
mkdirSync(windowOutDir, { recursive: true });

await esbuild.build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  format: "iife",
  globalName: "plugin",
  platform: "neutral",
  target: "es2015",
  minify: false,
  charset: "utf8",
});

const windowEntries = [
  { src: "window-src/sheet.tsx", out: path.join(windowOutDir, "sheet.js") },
  { src: "window-src/character-editor.tsx", out: path.join(windowOutDir, "character-editor.js") },
];

const windowSizes = [];
for (const win of windowEntries) {
  await esbuild.build({
    entryPoints: [win.src],
    outfile: win.out,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2020",
    minify: true,
    charset: "utf8",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    alias: {
      doormaker: doormakerEntry,
    },
    nodePaths: [doormakerNodeModules],
  });

  const size = statSync(win.out).size;
  if (size >= MAX_WINDOW_FILE_BYTES) {
    throw new Error(
      `Window bundle ${win.out} exceeds 1 MiB limit (${size} bytes >= ${MAX_WINDOW_FILE_BYTES} bytes)`,
    );
  }
  windowSizes.push({ out: win.out, size });
}

cpSync("manifest.json", path.join(outdir, "manifest.json"));

const pluginBytes = statSync(outfile).size;
const summaryParts = [
  `${outfile} (${pluginBytes} bytes)`,
  ...windowSizes.map((w) => `${w.out} (${w.size} bytes)`),
  "manifest.json",
];
console.log(`Built ${summaryParts.join(" + ")}`);
