// Compile the same Preact entry and styles as the daemon. No second mobile app tree.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
const output = process.argv[2];
if (!output) throw Error("Output path required");
const {outputFiles} = await build({
  entryPoints:["src/ui/main.tsx"], bundle:true, format:"iife", write:false,
  outfile:"app.js", minify:true, target:"safari17", jsx:"automatic", jsxImportSource:"preact",
  define:{"process.env.NODE_ENV":'"production"'}
});
const css = outputFiles.find(f=>f.path.endsWith(".css")).text;
const js = outputFiles.find(f=>f.path.endsWith(".js")).text.replaceAll("/brand.webp","data:image/webp;base64,"+readFileSync("src/ui/brand.webp").toString("base64"));
const html = readFileSync("src/ui/index.html","utf8")
 .replace('<script src="/boot.js"></script>', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-glassbot\'; style-src \'unsafe-inline\'; img-src data: blob:; media-src blob:; base-uri \'none\'; form-action \'none\'">')
 .replace('<link rel="icon" href="/favicon.svg" type="image/svg+xml">',"")
 .replace('<link rel="stylesheet" href="__CSS__">',()=>"<style>"+css+"</style>")
 .replace('<script type="module" src="__JS__"></script>',()=>'<script nonce="glassbot">'+js.replace(/<\/script/gi,"<\\/script")+"</script>");
writeFileSync(output,html);
