export function sourceAlias(path: string) {
  const name =
    path
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, "")
      .replace(/[^A-Za-z0-9_]/g, "_") || "data";
  return /^[A-Za-z_]/.test(name) ? name : `data_${name}`;
}
