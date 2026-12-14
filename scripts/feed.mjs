// Makes the two files a release needs: the zipped screens and version.json with their checksum.
//   node scripts/feed.mjs <download base address>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const base = process.argv[2];
if (!base) throw new Error("Give the address the files will be downloaded from.");
const version = readFileSync("www/version.txt", "utf8").trim();
const zip = `kilotrail-${version}.zip`;
rmSync("release", { recursive: true, force: true });
mkdirSync("release");
// Python writes forward-slash paths inside the zip, which the updater needs.
const script = `import os,sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED) as z:
    for base,_,files in os.walk('www'):
        for f in files:
            p=os.path.join(base,f); z.write(p,os.path.relpath(p,'www'))`;
execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", script, `release/${zip}`]);
writeFileSync("release/version.json", JSON.stringify({
  version,
  url: `${base.replace(/\/$/, "")}/${zip}`,
  checksum: createHash("sha256").update(readFileSync(`release/${zip}`)).digest("hex"),
  minNative: readFileSync("min-native.txt", "utf8").trim(),
}));
console.log(`release/${zip} and release/version.json`);
