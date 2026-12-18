import { useEffect, useMemo, useRef, useState } from "react";
import { fileUrl } from "./pane";

/** Spreadsheets Happy shows as tables (desktop pane and phone file view). */
export const isSheetPath = (p: string) => /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv)$/i.test(p);

const MAX_ROWS = 2000;
const MAX_COLS = 60;

type Sheet = { name: string; rows: string[][]; totalRows: number; totalCols: number };

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** One CSV/TSV field, quoted only when it has to be. */
const field = (v: string, sep: string) => (v.includes(sep) || /["\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v);
const toDelimited = (rows: string[][], sep: string, eol: string) =>
  rows.map((r) => (r.every((c) => c === "") ? "" : r.map((c) => field(c, sep)).join(sep))).join(eol) + eol;

/** Excel / CSV as a scrollable grid with sheet tabs (SheetJS, loaded on first use).
 *  `editing` (CSV/TSV only, with `onSave`): every cell is a text box, and the file saves itself as you type. */
export function SheetView({ path, v, editing, onSave }: { path: string; v?: number; editing?: boolean; onSave?(text: string): Promise<void> }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState(0);
  const sep = /\.tsv$/i.test(path) ? "\t" : ",";
  const eol = useRef("\n");
  const edit = !!editing && !!onSave && /\.(csv|tsv)$/i.test(path);
  // The whole file's rows while editing (not just the shown ones), and the save state.
  const [data, setData] = useState<string[][] | null>(null);
  const [status, setStatus] = useState<"saved" | "pending" | "saving" | "error">("saved");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<string[][] | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setSheets(null);
    setErr(undefined);
    setTab(0);
    void (async () => {
      const XLSX = await import("xlsx");
      const res = await fetch(fileUrl(path, v));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const csv = /\.(csv|tsv)$/i.test(path);
      const text = csv ? (await res.text()).replace(/^\uFEFF/, "") : "";
      if (csv) eol.current = text.includes("\r\n") ? "\r\n" : "\n";
      const wb = csv
        ? XLSX.read(text, { type: "string", FS: /\.tsv$/i.test(path) ? "\t" : undefined, raw: true })
        : XLSX.read(await res.arrayBuffer(), { type: "array", cellDates: true, dense: true });
      let full: string[][] | null = null;
      const out: Sheet[] = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        const all = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: "", blankrows: csv });
        if (csv) full = all.map((r) => r.map((c) => String(c ?? "")));
        const totalCols = all.reduce((m, r) => Math.max(m, r.length), 0);
        return { name, totalRows: all.length, totalCols, rows: all.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((c) => String(c ?? ""))) };
      });
      if (cancelled) return;
      setSheets(out);
      setData(full);
      latest.current = full;
    })().catch((e) => !cancelled && setErr(String((e as Error).message ?? e)));
    return () => {
      cancelled = true;
    };
  }, [path, v]);

  const write = async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (!latest.current || !onSave) return;
    setStatus("saving");
    try {
      await onSave(toDelimited(latest.current, sep, eol.current));
      setStatus((s) => (s === "saving" ? "saved" : s));
    } catch {
      setStatus("error");
    }
  };
  // Leaving edit mode (or the file) saves anything still waiting.
  useEffect(
    () => () => {
      if (timer.current) void write();
    },
    [edit, path],
  );

  const change = (next: string[][]) => {
    setData(next);
    latest.current = next;
    setStatus("pending");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void write(), 500);
  };
  const setCell = (r: number, c: number, text: string) => {
    if (!data) return;
    const next = data.map((row) => row.slice());
    while (next.length <= r) next.push([]);
    while (next[r].length <= c) next[r].push("");
    next[r][c] = text;
    change(next);
  };
  const width = data ? data.reduce((m, r) => Math.max(m, r.length), 0) : 0;
  const addRow = () => data && (change([...data, Array(Math.max(width, 1)).fill("")]), setTimeout(() => focusCell(data.length, 0), 0));
  const addCol = () => data && (change(data.map((r) => [...r, ...Array(Math.max(0, width - r.length)).fill(""), ""])), setTimeout(() => focusCell(0, width), 0));
  const focusCell = (r: number, c: number) => grid.current?.querySelector<HTMLInputElement>(`input[data-cell="${r}:${c}"]`)?.focus();

  const sheet = sheets?.[tab];
  const cols = useMemo(() => Math.min(edit ? width : (sheet?.totalCols ?? 0), MAX_COLS), [sheet, edit, width]);
  const rows = edit && data ? data.slice(0, MAX_ROWS) : (sheet?.rows ?? []);

  if (err) return <div className="muted pad small">Couldn't read this spreadsheet ({err}).</div>;
  if (!sheets) return <div className="muted pad center mono small">loading…</div>;
  return (
    <div className={`sheet ${edit ? "sheet-editing" : ""}`}>
      {sheets.length > 1 && (
        <div className="sheet-tabs">
          {sheets.map((s, i) => (
            <button key={s.name} className={i === tab ? "on" : ""} onClick={() => setTab(i)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {edit && (
        <div className="sheet-edit-bar">
          <button className="link-btn" onClick={addRow}>
            + row
          </button>
          <button className="link-btn" onClick={addCol}>
            + column
          </button>
          <span className={`sheet-save ${status === "error" ? "bad" : "muted"}`}>
            {status === "saved" ? "saved" : status === "error" ? "couldn't save" : "saving…"}
          </span>
        </div>
      )}
      {sheet && (
        <>
          <div className="sheet-grid" ref={grid}>
            <table>
              <thead>
                <tr>
                  <th />
                  {Array.from({ length: cols }, (_, i) => (
                    <th key={i}>{colName(i)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    <th>{ri + 1}</th>
                    {Array.from({ length: cols }, (_, ci) =>
                      edit ? (
                        <td key={ci} className="cell-in">
                          <input
                            data-cell={`${ri}:${ci}`}
                            value={r[ci] ?? ""}
                            spellCheck={false}
                            onChange={(e) => setCell(ri, ci, e.target.value)}
                            onKeyDown={(e) => {
                              // Enter / arrows up-down move between rows like a spreadsheet; Tab moves right on its own.
                              const down = e.key === "Enter" || e.key === "ArrowDown";
                              const up = (e.key === "Enter" && e.shiftKey) || e.key === "ArrowUp";
                              if (up || down) {
                                e.preventDefault();
                                const to = ri + (up ? -1 : 1);
                                if (to >= rows.length && e.key === "Enter") addRow();
                                else focusCell(to, ci);
                              }
                            }}
                          />
                        </td>
                      ) : (
                        <td key={ci} title={r[ci] && r[ci].length > 40 ? r[ci] : undefined}>
                          {r[ci] ?? ""}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(sheet.totalRows > MAX_ROWS || sheet.totalCols > MAX_COLS) && (
            <div className="muted small sheet-more">
              showing {Math.min(sheet.totalRows, MAX_ROWS).toLocaleString()} of {sheet.totalRows.toLocaleString()} rows
              {sheet.totalCols > MAX_COLS ? ` · ${MAX_COLS} of ${sheet.totalCols} columns` : ""}
            </div>
          )}
        </>
      )}
    </div>
  );
}
