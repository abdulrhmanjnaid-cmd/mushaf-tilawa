import { defineConfig, type Plugin } from "vite";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// يكتب قائمة كل ملفات التطبيق داخل sw.js ليخزّنها كلها مسبقاً (عمل كامل دون إنترنت)
function precachePlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "precache-manifest",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const files = walk(outDir)
        .map((f) => relative(outDir, f).split("\\").join("/"))
        .filter((f) => f !== "sw.js" && !f.endsWith(".map") && !f.startsWith("assets/ort-"))
        .sort();
      const hash = createHash("sha1");
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest("hex").slice(0, 10);
      const swPath = join(outDir, "sw.js");
      const sw = readFileSync(swPath, "utf8")
        .replace("const PRECACHE = [];", `const PRECACHE = ${JSON.stringify(files.map((f) => "./" + f))};`)
        .replace('const VERSION = "dev";', `const VERSION = "${version}";`);
      writeFileSync(swPath, sw);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [precachePlugin()],
  build: {
    target: "esnext",
    outDir: "dist",
  },
  optimizeDeps: {
    exclude: ["onnxruntime-web"],
  },
});
