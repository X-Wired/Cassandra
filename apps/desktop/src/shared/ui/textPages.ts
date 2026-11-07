type Fits = (text: string) => boolean;

// Page boundaries preserve the source verbatim and never split a UTF-16 pair
// or CRLF. The editor measures wrapping; these helpers do not parse SQL.
function boundary(text: string, offset: number, forward = false) {
  const before = text.charCodeAt(offset - 1),
    after = text.charCodeAt(offset);
  if (
    (before >= 0xd800 &&
      before <= 0xdbff &&
      after >= 0xdc00 &&
      after <= 0xdfff) ||
    (before === 13 && after === 10)
  )
    return offset + (forward ? 1 : -1);
  return offset;
}

export function queryPageEnd(text: string, start: number, fits: Fits) {
  let low = start,
    high = Math.min(text.length, start + 16384);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(text.slice(start, mid))) low = mid;
    else high = mid - 1;
  }
  return Math.min(
    text.length,
    Math.max(
      boundary(text, Math.min(start + 1, text.length), true),
      boundary(text, low),
    ),
  );
}

export function queryPageStart(text: string, end: number, fits: Fits) {
  let low = Math.max(0, end - 16384),
    high = end;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(text.slice(mid, end))) high = mid;
    else low = mid + 1;
  }
  return Math.min(
    Math.max(0, boundary(text, end - 1)),
    boundary(text, low, true),
  );
}

export function fallbackQueryFits(text: string) {
  return (
    text
      .split(/\r?\n/)
      .reduce(
        (rows, line) => rows + Math.max(1, Math.ceil(line.length / 80)),
        0,
      ) <= 6
  );
}
