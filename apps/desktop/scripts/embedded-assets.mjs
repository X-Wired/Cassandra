import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { brotliDecompressSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktopDirectory = fileURLToPath(new URL("../", import.meta.url));

async function entries(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function decodeAsset(bytes, path) {
  if (bytes.length === 0) throw new Error(`Empty embedded asset: ${path}`);
  try {
    return brotliDecompressSync(bytes);
  } catch (error) {
    throw new Error(`Invalid compressed embedded asset: ${path}`, {
      cause: error,
    });
  }
}

// Cargo profiles live directly in target/, or under a target triple.
async function profiles(targetDirectory, depth = 0) {
  const result = [];
  for (const entry of await entries(targetDirectory)) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = join(targetDirectory, entry.name);
    if (entry.name === "build") result.push(dirname(directory));
    else if (depth < 2) result.push(...(await profiles(directory, depth + 1)));
  }
  return result;
}

export async function repairCache(profileDirectories) {
  let repaired = 0;
  for (const profile of profileDirectories) {
    for (const entry of await entries(join(profile, "build"))) {
      if (!entry.isDirectory() || !entry.name.startsWith("cassandra-desktop-"))
        continue;
      const directory = join(
        profile,
        "build",
        entry.name,
        "out",
        "tauri-codegen-assets",
      );
      for (const asset of await entries(directory)) {
        if (!asset.isFile() || !/^[a-f0-9]{64}(\.[\w]+)?$/.test(asset.name))
          continue;
        const path = join(directory, asset.name);
        try {
          decodeAsset(await readFile(path), path);
        } catch {
          // Tauri reuses existing cache files, including partial writes left by an
          // interrupted compiler. Remove only invalid files from this app's cache.
          await unlink(path);
          console.log(`Removed invalid Tauri asset cache: ${path}`);
          repaired += 1;
        }
      }
    }
  }
  return repaired;
}

export async function verifyEmbeddedAssets(
  distDirectory,
  dependencyFile,
  executable,
) {
  const dependencies = (await readFile(dependencyFile, "utf8"))
    .split(/(?<!\\)\s+/)
    .map((path) => path.replace(/\\([ #])/g, "$1"));
  const paths = dependencies.filter((path) =>
    /[\\/]tauri-codegen-assets[\\/]/.test(path),
  );
  if (paths.length === 0)
    throw new Error("No embedded assets found in Cargo build dependencies");
  const binary = await readFile(executable);
  const embedded = await Promise.all(
    paths.map(async (path) => {
      const compressed = await readFile(path);
      const bytes = decodeAsset(compressed, path);
      if (!binary.includes(compressed))
        throw new Error(`Asset missing from executable: ${path}`);
      return { path, bytes };
    }),
  );
  const assets = await entries(join(distDirectory, "assets"));
  let checked = 0;
  for (const asset of assets) {
    if (!asset.isFile() || !/\.(css|js)$/.test(asset.name)) continue;
    const path = join(distDirectory, "assets", asset.name);
    const bytes = await readFile(path);
    if (
      bytes.length === 0 ||
      !dependencies.some(
        (dependency) => resolve(dependency) === resolve(path),
      ) ||
      !embedded.some((cached) => cached.bytes.equals(bytes))
    ) {
      throw new Error(`Frontend asset is not correctly embedded: ${path}`);
    }
    checked += 1;
  }
  if (!assets.some((asset) => asset.name.endsWith(".css")))
    throw new Error("Frontend CSS is missing");
  return checked;
}

async function main() {
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--manifest-path",
        join(desktopDirectory, "src-tauri", "Cargo.toml"),
        "--locked",
        "--no-deps",
        "--format-version",
        "1",
      ],
      { encoding: "utf8", cwd: desktopDirectory },
    ),
  );
  const directories = await profiles(metadata.target_directory);
  if (process.argv.includes("--repair")) {
    console.log(
      `Tauri cache checked; repaired ${await repairCache(directories)} asset(s).`,
    );
    return;
  }
  const builds = [];
  for (const directory of directories) {
    const path = join(directory, "cassandra-desktop.d");
    try {
      builds.push({ path, modified: (await stat(path)).mtimeMs });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  builds.sort((a, b) => b.modified - a.modified);
  if (!builds[0]) throw new Error("No desktop build found to verify");
  const executable = join(
    dirname(builds[0].path),
    process.platform === "win32"
      ? "cassandra-desktop.exe"
      : "cassandra-desktop",
  );
  const checked = await verifyEmbeddedAssets(
    join(desktopDirectory, "dist"),
    builds[0].path,
    executable,
  );
  console.log(
    `Verified ${checked} frontend CSS/JS asset(s) inside ${executable}`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
