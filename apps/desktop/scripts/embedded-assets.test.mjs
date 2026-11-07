import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import {
  decodeAsset,
  repairCache,
  verifyEmbeddedAssets,
} from "./embedded-assets.mjs";

test("rejects empty and truncated compressed assets", () => {
  assert.throws(
    () => decodeAsset(Buffer.alloc(0), "style.css"),
    /Empty embedded asset/,
  );
  const compressed = brotliCompressSync(
    Buffer.from("body { background: #111318; }"),
  );
  assert.throws(
    () => decodeAsset(compressed.subarray(0, 4), "style.css"),
    /Invalid compressed/,
  );
});

test("repairs interrupted cache writes while preserving valid assets and other crates", async () => {
  const root = await mkdtemp(join(tmpdir(), "cassandra-assets-"));
  try {
    const cache = join(
      root,
      "build",
      "cassandra-desktop-fixture",
      "out",
      "tauri-codegen-assets",
    );
    const other = join(
      root,
      "build",
      "other-crate",
      "out",
      "tauri-codegen-assets",
    );
    await mkdir(cache, { recursive: true });
    await mkdir(other, { recursive: true });
    const bad = join(cache, `${"a".repeat(64)}.css`);
    const good = join(cache, `${"b".repeat(64)}.js`);
    const unrelated = join(other, `${"a".repeat(64)}.css`);
    const bytes = brotliCompressSync(Buffer.from("console.log('ok')"));
    await writeFile(bad, "");
    await writeFile(good, bytes);
    await writeFile(unrelated, "");
    assert.equal(await repairCache([root]), 1);
    await assert.rejects(readFile(bad), { code: "ENOENT" });
    assert.deepEqual(await readFile(good), bytes);
    assert.equal((await readFile(unrelated)).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks current CSS against Cargo dependencies and the linked executable", async () => {
  const root = await mkdtemp(join(tmpdir(), "cassandra assets-"));
  try {
    const dist = join(root, "dist");
    const cache = join(root, "tauri-codegen-assets");
    await mkdir(join(dist, "assets"), { recursive: true });
    await mkdir(cache);
    const css = Buffer.from("body { background: #111318; }");
    const compressed = brotliCompressSync(css);
    const source = join(dist, "assets", "index.css");
    const embedded = join(cache, "styles.css");
    const dependencies = join(root, "app.d");
    const executable = join(root, "app.exe");
    await writeFile(source, css);
    await writeFile(embedded, compressed);
    const escape = (path) => path.replaceAll(" ", "\\ ").replaceAll("#", "\\#");
    await writeFile(dependencies, `app: ${escape(source)} ${escape(embedded)}`);
    await writeFile(
      executable,
      Buffer.concat([Buffer.from("executable"), compressed]),
    );
    assert.equal(await verifyEmbeddedAssets(dist, dependencies, executable), 1);
    await writeFile(source, "body { background: white; }");
    await assert.rejects(
      verifyEmbeddedAssets(dist, dependencies, executable),
      /not correctly embedded/,
    );
    await writeFile(source, css);
    await writeFile(executable, "executable without styles");
    await assert.rejects(
      verifyEmbeddedAssets(dist, dependencies, executable),
      /Asset missing from executable/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
