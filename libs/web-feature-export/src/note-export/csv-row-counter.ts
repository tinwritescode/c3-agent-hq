/**
 * Counts RFC 4180 CSV data rows incrementally across arbitrary UTF-8 stream chunks in O(1) memory.
 *
 * The first non-empty record is treated as the header row and excluded from the count. Embedded
 * newlines inside quoted fields (including escaped `""` quotes split across chunk boundaries) do
 * not increment the count because toggling `inQuotes` on every `"` preserves exact quote parity
 * before every `\n`.
 */
export class CsvRowCounter {
  private inQuotes = false;
  private seenHeader = false;
  private hasContentOnRecord = false;
  private dataRows = 0;

  push(chunk: string): number {
    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];
      if (ch === '"') {
        this.inQuotes = !this.inQuotes;
        this.hasContentOnRecord = true;
      } else if (ch === '\n' && !this.inQuotes) {
        this.completeRecord();
      } else if (ch !== '\r' && ch !== '\n') {
        this.hasContentOnRecord = true;
      }
    }
    return this.dataRows;
  }

  finish(): number {
    this.completeRecord();
    return this.dataRows;
  }

  count(): number {
    return this.dataRows;
  }

  private completeRecord(): void {
    if (!this.hasContentOnRecord) {
      return;
    }
    if (!this.seenHeader) {
      this.seenHeader = true;
    } else {
      this.dataRows += 1;
    }
    this.hasContentOnRecord = false;
  }
}
