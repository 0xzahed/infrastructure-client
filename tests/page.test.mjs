// Opens the built site in headless Chrome and checks that it shows something.
// Run "npm run build" first. Set CHROME to use another browser.
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const run = promisify(execFile);
const chrome = process.env.CHROME ?? "google-chrome";
const profile = mkdtempSync(join(tmpdir(), "page-test-"));
const html = readFileSync("dist/index.html", "utf8");
const basePath = html.match(/(?:src|href)="([^":]*\/)assets\//)?.[1] ?? "/";

let server;
let url;

before(async () => {
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  url = new URL(basePath, `http://127.0.0.1:${port}`).href;
  server = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { stdio: "ignore" },
  );
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The site did not start");
});

after(() => {
  server?.kill();
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Chrome may still be closing. The folder is in the temporary directory.
  }
});

test("every script and style file loads", async () => {
  const files = [...html.matchAll(/(?:src|href)="([^":]*\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(files.length > 0);
  for (const file of files) {
    const response = await fetch(new URL(file, url));
    assert.equal(response.status, 200, file);
    assert.doesNotMatch(response.headers.get("content-type") ?? "", /html/, file);
  }
});

test("the home page shows its content", async () => {
  const { stdout } = await run(
    chrome,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      `--user-data-dir=${profile}`,
      // No outside servers, so a slow one cannot hold up the test.
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      "--virtual-time-budget=8000",
      "--dump-dom",
      url,
    ],
    { maxBuffer: 50 * 1024 * 1024, timeout: 60_000 },
  );
  const text = stdout
    .replace(/[\s\S]*<body[^>]*>/, "")
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  assert.ok(text.length > 40, `The page is almost empty: "${text}"`);
});
