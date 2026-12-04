import { mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const [html, worker, manifest, social] = await Promise.all(
  ["Rift-Lab.html", "worker/index.mjs", ".openai/hosting.json", "worker/social.mjs"]
    .map((path) => readFile(new URL(path, root), "utf8")),
);
const iconNames = ["icon-192.png", "icon-512.png"];
const icons = Object.fromEntries(await Promise.all(iconNames.map(async (name) => {
  const bytes = await readFile(new URL("worker/" + name, root));
  return ["/" + name, bytes.toString("base64")];
})));
const appHtml = html.replace("</head>", [
  '<link rel="manifest" href="/app.webmanifest">',
  '<link rel="apple-touch-icon" href="/icon-192.png">',
  "</head>",
].join("\n"));
const entry = "const APP_HTML = " + JSON.stringify(appHtml) + ";\n" +
  "const APP_STYLES = " + JSON.stringify(html.match(/<style>([\s\S]*?)<\/style>/)[1]) + ";\n" +
  "const APP_ICONS = " + JSON.stringify(icons) + ";\n" + social + "\n" + worker;

await Promise.all(["dist/server/", "dist/.openai/"]
  .map((path) => mkdir(new URL(path, root), { recursive: true })));
await Promise.all([
  writeFile(new URL("dist/server/index.js", root), entry),
  writeFile(new URL("dist/.openai/hosting.json", root), manifest),
]);
