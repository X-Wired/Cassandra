import { expect, it } from "vitest";
import { queryPageEnd, queryPageStart } from "../../shared/ui/textPages";

it("pages forward and backward without losing Unicode or CRLF source text", () => {
  const source =
    "SELECT '😀' AS name;\r\nSELECT '文' AS description;\r\n".repeat(6);
  const fits = (value: string) => value.length <= 11;
  const forward: string[] = [];
  let start = 0;
  while (start < source.length) {
    const end = queryPageEnd(source, start, fits);
    expect(end).toBeGreaterThan(start);
    forward.push(source.slice(start, end));
    start = end;
  }
  const backward: string[] = [];
  let end = source.length;
  while (end > 0) {
    const next = queryPageStart(source, end, fits);
    expect(next).toBeLessThan(end);
    backward.unshift(source.slice(next, end));
    end = next;
  }
  for (const chunks of [forward, backward]) {
    expect(chunks.join("")).toBe(source);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(11);
      expect(/^[\uDC00-\uDFFF\n]/.test(chunk)).toBe(false);
      expect(/[\uD800-\uDBFF\r]$/.test(chunk)).toBe(false);
    }
  }
});
