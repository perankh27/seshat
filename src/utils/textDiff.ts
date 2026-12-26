export interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
}

export interface LineDiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
}

/**
 * Computes a clean line-by-line diff between `oldText` and `newText` using LCS
 * (with automatic prefix/suffix trimming so even large journals diff in < 2ms).
 */
export function computeLineDiff(oldText: string, newText: string): LineDiffResult {
  const oldLines = oldText.length === 0 ? [] : oldText.split(/\r?\n/);
  const newLines = newText.length === 0 ? [] : newText.split(/\r?\n/);

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start++;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) {
    out.push({ type: "same", text: oldLines[i] });
  }

  const a = oldLines.slice(start, oldEnd);
  const b = newLines.slice(start, newEnd);
  let added = 0;
  let removed = 0;

  // Guard against extreme matrix sizes on huge docs
  if (a.length * b.length > 250_000) {
    for (const line of a) {
      out.push({ type: "del", text: line });
      removed++;
    }
    for (const line of b) {
      out.push({ type: "add", text: line });
      added++;
    }
  } else {
    const m = a.length;
    const n = b.length;
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i];
      const nextRow = dp[i + 1];
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          row[j] = nextRow[j + 1] + 1;
        } else {
          row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push({ type: "same", text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: "del", text: a[i] });
        removed++;
        i++;
      } else {
        out.push({ type: "add", text: b[j] });
        added++;
        j++;
      }
    }
    while (i < m) {
      out.push({ type: "del", text: a[i++] });
      removed++;
    }
    while (j < n) {
      out.push({ type: "add", text: b[j++] });
      added++;
    }
  }

  for (let i = oldEnd; i < oldLines.length; i++) {
    out.push({ type: "same", text: oldLines[i] });
  }

  return { lines: out, added, removed };
}
