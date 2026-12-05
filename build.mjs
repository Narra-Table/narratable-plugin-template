import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";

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

const entry = option("entry") ?? config.entry ?? "src/index.ts";
const outdir = option("outdir") ?? config.outdir ?? "dist";
const outfile = path.join(outdir, "plugin.js");

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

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

cpSync("manifest.json", path.join(outdir, "manifest.json"));
cpSync("window", path.join(outdir, "window"), { recursive: true });

const bytes = statSync(outfile).size;
console.log(`Built ${outfile} (${bytes} bytes) + manifest.json + window/`);
