#!/usr/bin/env node
/* ==========================================================
   Offline build: bundles index.html + styles.css + all <script src> files
   into ONE self-contained HTML file you can copy to a phone and open
   without internet.

   Usage:   node build.js
   Output:  dist/find-the-imposter.html

   Re-run after every change to the source files.
   ========================================================== */

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const OUT_DIR = path.join(ROOT, "dist");
const OUT_FILE = path.join(OUT_DIR, "find-the-imposter.html");

function readLocal(ref){
  const file = path.join(ROOT, ref);
  if(!fs.existsSync(file)) throw new Error(`Referenced file not found: ${ref}`);
  return fs.readFileSync(file, "utf8");
}

let html = readLocal("index.html");
let inlined = 0;

// Replacements use a function so "$" in the code is never treated as a
// special replacement pattern. Closing tags inside the code are escaped so
// they can't end the inline block early.
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, ref) => {
  inlined++;
  return `<style>\n${readLocal(ref).replace(/<\/style/gi, "<\\/style")}\n</style>`;
});
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, ref) => {
  inlined++;
  return `<script>\n${readLocal(ref).replace(/<\/script/gi, "<\\/script")}\n</script>`;
});

// Fail loudly if anything still points at an external file.
const leftover = html.match(/<(?:script|link)\b[^>]*\b(?:src|href)=/i);
if(leftover) throw new Error(`Not inlined: ${leftover[0]}…`);

fs.mkdirSync(OUT_DIR, {recursive:true});
fs.writeFileSync(OUT_FILE, html);
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(0);
console.log(`Inlined ${inlined} files -> ${path.relative(ROOT, OUT_FILE)} (${kb} KB)`);
