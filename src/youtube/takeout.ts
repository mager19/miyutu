export type TakeoutChannel = { channelId: string; url: string; title: string };

// Character-level RFC-4180-style parser: quotes are only special at field start, so
// commas, escaped "" quotes and even newlines inside quoted fields stay in the field.
function parseCsvRecords(csv: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (inQuotes) {
      if (char === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      inQuotes = true;
    } else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && csv[i + 1] === "\n") i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

export function parseTakeoutCsv(csv: string): TakeoutChannel[] {
  const records = parseCsvRecords(csv.replace(/^\uFEFF/, ""));
  const rows: TakeoutChannel[] = [];
  let start = 0;
  const first = records[0]?.[0];
  if (first !== undefined && first.trim().toLowerCase() === "channel id") {
    start = 1; // header: Channel Id,Channel Url,Channel Title
  }
  for (let i = start; i < records.length; i++) {
    const record = records[i];
    if (record === undefined || record.every((f) => f.trim() === "")) continue; // blank line
    const channelId = (record[0] ?? "").trim();
    if (!channelId.startsWith("UC")) continue; // also drops malformed rows like the header
    rows.push({
      channelId,
      url: (record[1] ?? "").trim(),
      title: (record[2] ?? "").trim(),
    });
  }
  return rows;
}
