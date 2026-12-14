// Builds the widget fixture (widgets.jsx) into test/fixtures/apply/widgets/build/,
// installing the libraries first if they are not here yet. Test-only: the
// output is not committed; a test calls ensureWidgets() before loading it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../fixtures/apply/widgets/build");

export async function ensureWidgets() {
  const target = path.join(out, "widgets.js");
  const source = path.join(here, "widgets.jsx");
  if (fs.existsSync(target) && fs.statSync(target).mtimeMs >= fs.statSync(source).mtimeMs) return out;
  if (!fs.existsSync(path.join(here, "node_modules", "esbuild"))) {
    execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: here, stdio: "inherit" });
  }
  const { build } = await import(path.join(here, "node_modules", "esbuild", "lib", "main.js"));
  fs.mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [source],
    bundle: true,
    outfile: target,
    format: "iife",
    jsx: "automatic",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning"
  });
  for (const [from, to] of [
    ["intl-tel-input/build/css/intlTelInput.css", "intlTelInput.css"],
    ["select2/dist/css/select2.min.css", "select2.min.css"]
  ]) {
    fs.copyFileSync(path.join(here, "node_modules", from), path.join(out, to));
  }
  const flags = path.join(here, "node_modules", "intl-tel-input", "build", "img");
  if (fs.existsSync(flags)) fs.cpSync(flags, path.join(out, "img"), { recursive: true });
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await ensureWidgets());
}
