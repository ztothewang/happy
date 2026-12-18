import { useEffect, useMemo, useRef, useState } from "react";
import { fileUrl } from "./pane";

/** Spreadsheets Happy shows as tables (desktop pane and phone file view). */
export const isSheetPath = (p: string) => /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv)$/i.test(p);

const MAX_ROWS = 2000;
const MAX_COLS = 60;

type Sheet = { name: string; rows: string[][]; totalRows: number; totalCols: number };

/** One CSV/TSV field, quoted only when it has to be. */
const field = (v: string, sep: string) => (v.includes(sep) || /["\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v);
const toDelimited = (rows: string[][], sep: string, eol: string) => rows.map((r) => (r.every((c) => c === "") ? "" : r.map((c) => field(c, sep)).join(sep))).join(eol) + eol;

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Excel / CSV as a scrollable grid with sheet tabs (SheetJS, loaded on first use). */
/** CSV/TSV cells can be edited in place when `onSave` is given: double-click (or Enter, or just type) on a cell;
 *  Enter / Tab move on, Esc cancels; ⌘S writes the file back. */
export function SheetView({ path, v, onSave }: { path: string; v?: number; onSave?(text: string): Promise<void> }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState(0);
  const isCsv = /\.(csv|tsv)$/i.test(path);
  const sep = /\.tsv$/i.test(path) ? "\t" : ",";
  const eol = useRef("\n");
  // Editing: the whole file's rows (not just the shown ones), the selected cell, and the cell being typed in.
  const [data, setData] = useState<string[][] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [edit, setEdit] = useState<{ r: number; c: number; text: string } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const editable = isCsv && !!onSave;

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
      const out: Sheet[] = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        const all = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: "", blankrows: csv });
        if (csv) setData(all.map((r) => r.map((c) => String(c ?? ""))));
        const totalCols = all.reduce((m, r) => Math.max(m, r.length), 0);
        return { name, totalRows: all.length, totalCols, rows: all.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((c) => String(c ?? ""))) };
      });
      if (!cancelled) (setSheets(out), setDirty(false), setEdit(null));
    })().catch((e) => !cancelled && setErr(String((e as Error).message ?? e)));
    return () => {
      cancelled = true;
    };
  }, [path, v]);

  const sheet = sheets?.[tab];
  const cols = useMemo(() => Math.min(sheet?.totalCols ?? 0, MAX_COLS), [sheet]);
  const shownRows = editable && data ? data.slice(0, MAX_ROWS) : sheet?.rows ?? [];

  const commit = (move?: [number, number]) => {
    if (edit && data) {
      const old = data[edit.r]?.[edit.c] ?? "";
      if (edit.text !== old) {
        const next = data.map((r) => r.slice());
        while (next.length <= edit.r) next.push([]);
        const row = next[edit.r];
        while (row.length <= edit.c) row.push("");
        row[edit.c] = edit.text;
        setData(next);
        setDirty(true);
      }
    }
    setEdit(null);
    if (move && sel) setSel([Math.max(0, Math.min(shownRows.length - 1, sel[0] + move[0])), Math.max(0, Math.min(cols - 1, sel[1] + move[1]))]);
    grid.current?.focus();
  };
  const save = async () => {
    if (!data || !onSave || busy) return;
    setBusy(true);
    try {
      await onSave(toDelimited(data, sep, eol.current));
      setDirty(false);
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!dirty) return;
    const key = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === "s") (e.preventDefault(), void save());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const onGridKey = (e: React.KeyboardEvent) => {
    if (!editable || edit || !sel) return;
    const [r, c] = sel;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Tab: [0, e.shiftKey ? -1 : 1] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dr, dc] = moves[e.key];
      return setSel([Math.max(0, Math.min(shownRows.length - 1, r + dr)), Math.max(0, Math.min(cols - 1, c + dc))]);
    }
    if (e.key === "Enter" || e.key === "F2") return e.preventDefault(), setEdit({ r, c, text: data?.[r]?.[c] ?? "" });
    if (e.key === "Backspace" || e.key === "Delete") return e.preventDefault(), setEdit({ r, c, text: "" });
    // Typing a character starts editing the cell with it (like a spreadsheet).
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) return e.preventDefault(), setEdit({ r, c, text: e.key });
  };

  if (err) return <div className="muted pad small">Couldn't read this spreadsheet ({err}).</div>;
  if (!sheets) return <div className="muted pad center mono small">loading…</div>;
  return (
    <div className="sheet">
      {sheets.length > 1 && (
        <div className="sheet-tabs">
          {sheets.map((s, i) => (
            <button key={s.name} className={i === tab ? "on" : ""} onClick={() => setTab(i)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {editable && dirty && (
        <div className="sheet-edit-bar">
          <span className="ce-dirty">● unsaved</span>
          <button className="kb" disabled={busy} onClick={() => void save()}>
            {busy ? "saving…" : "save ⌘S"}
          </button>
        </div>
      )}
      {sheet && (
        <>
          <div className="sheet-grid" ref={grid} tabIndex={editable ? 0 : undefined} onKeyDown={onGridKey}>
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
                {shownRows.map((r, ri) => (
                  <tr key={ri}>
                    <th>{ri + 1}</th>
                    {Array.from({ length: cols }, (_, ci) => {
                      const on = editable && sel?.[0] === ri && sel?.[1] === ci;
                      if (edit && edit.r === ri && edit.c === ci)
                        return (
                          <td key={ci} className="cell-edit">
                            <input
                              autoFocus
                              value={edit.text}
                              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                              onBlur={() => commit()}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") (e.preventDefault(), commit([e.shiftKey ? -1 : 1, 0]));
                                else if (e.key === "Tab") (e.preventDefault(), commit([0, e.shiftKey ? -1 : 1]));
                                else if (e.key === "Escape") (e.preventDefault(), setEdit(null), grid.current?.focus());
                              }}
                            />
                          </td>
                        );
                      return (
                        <td
                          key={ci}
                          className={on ? "cell-on" : undefined}
                          title={r[ci] && r[ci].length > 40 ? r[ci] : undefined}
                          onMouseDown={editable ? () => setSel([ri, ci]) : undefined}
                          onDoubleClick={editable ? () => (setSel([ri, ci]), setEdit({ r: ri, c: ci, text: r[ci] ?? "" })) : undefined}
                        >
                          {r[ci] ?? ""}
                        </td>
                      );
                    })}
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
