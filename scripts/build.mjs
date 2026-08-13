import { copyFile, mkdir } from "node:fs/promises";

await mkdir("release/zidi-review", { recursive: true });
await copyFile("src/main.js", "main.js");
await copyFile("src/main.js", "release/zidi-review/main.js");
await copyFile("manifest.json", "release/zidi-review/manifest.json");
await copyFile("styles.css", "release/zidi-review/styles.css");

console.log("Built main.js and release/zidi-review/");
