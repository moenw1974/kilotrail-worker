// Builds the phone screens into www/ (and into the server's public/worker for the browser version).
// APP_VERSION comes from GitHub when a release is built; UPDATE_FEED can point somewhere else for testing.
import { build } from "esbuild";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const version = process.env.APP_VERSION || JSON.parse(readFileSync("package.json", "utf8")).version;
const feed = process.env.UPDATE_FEED || "https://github.com/moenw1974/kilotrail-worker/releases/latest/download/version.json";

rmSync("www", { recursive: true, force: true });
cpSync("static", "www", { recursive: true });
cpSync("node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2", "www/fonts/bricolage.woff2");
cpSync("node_modules/@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2", "www/fonts/source-serif.woff2");
await build({
  entryPoints: ["src/main.js"], bundle: true, format: "esm", target: "es2022", outfile: "www/app.js",
  minify: true, define: { __APP_VERSION__: JSON.stringify(version), __FEED__: JSON.stringify(feed) },
});
writeFileSync("www/version.txt", version);
if (existsSync("../app/public")) {
  rmSync("../app/public/worker", { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  cpSync("www", "../app/public/worker", { recursive: true });
}
console.log(`Built ${version}`);
