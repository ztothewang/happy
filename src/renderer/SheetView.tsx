import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Redo2, Undo2, WrapText, X } from "lucide-react";
import { fileUrl } from "./pane";
import { useMenu, type MenuItem } from "./Menu";

/** Spreadsheets Happy shows as tables (desktop pane and phone file view). */
export const isSheetPath = (p: string) => /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv)$/i.test(p);

const MAX_ROWS = 2000;
const MAX_COLS = 60;
const DEFAULT_W = 120;
const MIN_W = 36;

type Sheet = { name: string; rows: string[][]; totalRows: number; totalCols: number };
type Cell = [number, number];

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const isNum = (v: string) => /^\s*[-+]?[$€£]?\s*[\d,]*\.?\d+(e[-+]?\d+)?\s*%?\s*$/i.test(v);

/** One CSV/TSV field, quoted only when it has to be. */
const field = (v: string, sep: string) => (v.includes(sep) || /["\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v);
const toDelimited = (rows: string[][], sep: string, eol: string) =>
  rows.map((r) => (r.every((c) => c === "") ? "" : r.map((c) => field(c, sep)).join(sep))).join(eol) + eol;
/** Parse pasted text (tab-separated from Excel/Numbers/Sheets, quotes allowed) into rows. */
function parseTsv(text: string): string[][] {
  const out: string[][] = [[]];
  let cur = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') (cur += '"', i++);
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"' && cur === "") q = true;
    else if (ch === "\t") (out[out.length - 1].push(cur), (cur = ""));
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      out[out.length - 1].push(cur);
      cur = "";
      out.push([]);
    } else cur += ch;
  }
  out[out.length - 1].push(cur);
  if (out.length > 1 && out[out.length - 1].length === 1 && out[out.length - 1][0] === "") out.pop();
  return out;
}

/** Per-file view settings (column widths, wrap, header row), remembered across opens. */
type ViewPrefs = { widths: Record<number, number>; wrap: boolean; header: boolean };
const prefsKey = (path: string) => `happy.sheet.${path}`;
function usePrefs(path: string) {
  const load = (): ViewPrefs => {
    try {
      return { widths: {}, wrap: false, header: true, ...JSON.parse(localStorage.getItem(prefsKey(path)) ?? "{}") };
    } catch {
      return { widths: {}, wrap: false, header: true };
    }
  };
  const [prefs, setPrefs] = useState<ViewPrefs>(load);
  useEffect(() => setPrefs(load()), [path]);
  const update = useCallback(
    (p: Partial<ViewPrefs>) =>
      setPrefs((c) => {
        const n = { ...c, ...p };
        try {
          localStorage.setItem(prefsKey(path), JSON.stringify(n));
        } catch {}
        return n;
      }),
    [path],
  );
  return [prefs, update] as const;
}

/** Excel / CSV as a scrollable grid with sheet tabs (SheetJS, loaded on first use).
 *  `editing` (CSV/TSV with `onSave`) opens a full-window editor that works like Numbers/Excel and saves as you go. */
export function SheetView({ path, v, editing, onSave, onClose }: { path: string; v?: number; editing?: boolean; onSave?(text: string): Promise<void>; onClose?(): void }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [full, setFull] = useState<string[][] | null>(null);
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState(0);
  const eol = useRef("\n");
  const [prefs, setPrefs] = usePrefs(path);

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
      let all0: string[][] | null = null;
      const out: Sheet[] = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        const all = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: "", blankrows: csv });
        if (csv) all0 = all.map((r) => r.map((c) => String(c ?? "")));
        const totalCols = all.reduce((m, r) => Math.max(m, r.length), 0);
        return { name, totalRows: all.length, totalCols, rows: all.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((c) => String(c ?? ""))) };
      });
      if (cancelled) return;
      setSheets(out);
      setFull(all0);
    })().catch((e) => !cancelled && setErr(String((e as Error).message ?? e)));
    return () => {
      cancelled = true;
    };
  }, [path, v]);

  const sheet = sheets?.[tab];
  const canEdit = !!editing && !!onSave && !!full && /\.(csv|tsv)$/i.test(path);

  if (err) return <div className="muted pad small">Couldn't read this spreadsheet ({err}).</div>;
  if (!sheets || !sheet) return <div className="muted pad center mono small">loading…</div>;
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
      <div className="sheet-view-bar">
        <button className={`sheet-tool ${prefs.wrap ? "on" : ""}`} title="Wrap long text in cells" onClick={() => setPrefs({ wrap: !prefs.wrap })}>
          <WrapText size={13} /> wrap
        </button>
        <button className={`sheet-tool ${prefs.header ? "on" : ""}`} title="Keep the first row pinned as a header" onClick={() => setPrefs({ header: !prefs.header })}>
          header row
        </button>
      </div>
      <Grid key={`${path}:${tab}`} rows={sheet.rows} prefs={prefs} setPrefs={setPrefs} />
      {(sheet.totalRows > MAX_ROWS || sheet.totalCols > MAX_COLS) && (
        <div className="muted small sheet-more">
          showing {Math.min(sheet.totalRows, MAX_ROWS).toLocaleString()} of {sheet.totalRows.toLocaleString()} rows
          {sheet.totalCols > MAX_COLS ? ` · ${MAX_COLS} of ${sheet.totalCols} columns` : ""}
        </div>
      )}
      {canEdit && full && (
        <SheetEditor path={path} initial={full} sep={/\.tsv$/i.test(path) ? "\t" : ","} eol={eol.current} onSave={onSave!} onClose={() => onClose?.()} prefs={prefs} setPrefs={setPrefs} />
      )}
    </div>
  );
}

/** The full-window editor: a modal over the app with its own toolbar. Saves 400ms after each change and on close. */
function SheetEditor(props: {
  path: string;
  initial: string[][];
  sep: string;
  eol: string;
  onSave(text: string): Promise<void>;
  onClose(): void;
  prefs: ViewPrefs;
  setPrefs(p: Partial<ViewPrefs>): void;
}) {
  const [data, setData] = useState(props.initial);
  const undo = useRef<string[][][]>([]);
  const redo = useRef<string[][][]>([]);
  const [status, setStatus] = useState<"saved" | "pending" | "saving" | "error">("saved");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(data);
  const name = props.path.split("/").pop();

  // The browser pane is a native view drawn over the page: it swaps itself for a snapshot while this is open.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("happy:overlay", { detail: true }));
    return () => void window.dispatchEvent(new CustomEvent("happy:overlay", { detail: false }));
  }, []);

  const write = async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setStatus("saving");
    try {
      await props.onSave(toDelimited(latest.current, props.sep, props.eol));
      setStatus((s) => (s === "saving" ? "saved" : s));
    } catch {
      setStatus("error");
    }
  };
  useEffect(
    () => () => {
      if (timer.current) void write();
    },
    [],
  );
  const commit = (next: string[][], record = true) => {
    if (record) {
      undo.current.push(latest.current);
      if (undo.current.length > 200) undo.current.shift();
      redo.current = [];
    }
    latest.current = next;
    setData(next);
    setStatus("pending");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void write(), 400);
  };
  const doUndo = () => {
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(latest.current);
    commit(prev, false);
  };
  const doRedo = () => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(latest.current);
    commit(next, false);
  };
  const close = () => {
    if (timer.current) void write();
    props.onClose();
  };

  return createPortal(
    <div className="sheet-modal" onKeyDown={(e) => e.key === "Escape" && e.target === e.currentTarget && close()}>
      <div className="sheet-modal-box">
        <div className="sheet-modal-bar">
          <b className="sheet-modal-name">{name}</b>
          <button className="sheet-tool" title="Undo (⌘Z)" disabled={!undo.current.length} onClick={doUndo}>
            <Undo2 size={14} />
          </button>
          <button className="sheet-tool" title="Redo (⇧⌘Z)" disabled={!redo.current.length} onClick={doRedo}>
            <Redo2 size={14} />
          </button>
          <span className="sheet-sep" />
          <button className={`sheet-tool ${props.prefs.wrap ? "on" : ""}`} title="Wrap long text in cells" onClick={() => props.setPrefs({ wrap: !props.prefs.wrap })}>
            <WrapText size={13} /> wrap
          </button>
          <button className={`sheet-tool ${props.prefs.header ? "on" : ""}`} title="Keep the first row pinned as a header" onClick={() => props.setPrefs({ header: !props.prefs.header })}>
            header row
          </button>
          <span className={`sheet-save ${status === "error" ? "bad" : "muted"}`}>{status === "saved" ? "saved" : status === "error" ? "couldn't save" : "saving…"}</span>
          <button className="kb sheet-done" onClick={close}>
            Done
          </button>
          <button className="sheet-tool" title="Close (saves)" onClick={close}>
            <X size={15} />
          </button>
        </div>
        <Grid rows={data} prefs={props.prefs} setPrefs={props.setPrefs} edit={{ commit, undo: doUndo, redo: doRedo, close }} formulaBar />
        <div className="sheet-modal-foot muted small">
          Type to replace · Enter or double-click to edit · Alt+Enter new line · ⌘C/⌘V copy and paste ranges · ⌘Z undo · right-click a row or column header to insert or delete · drag a column edge to resize, double-click it to fit
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The grid itself: read-only (select, copy, resize, wrap) or, with `edit`, a full editor. */
function Grid({
  rows,
  prefs,
  setPrefs,
  edit,
  formulaBar,
}: {
  rows: string[][];
  prefs: ViewPrefs;
  setPrefs(p: Partial<ViewPrefs>): void;
  edit?: { commit(next: string[][]): void; undo(): void; redo(): void; close(): void };
  formulaBar?: boolean;
}) {
  const menu = useMenu();
  const shown = rows.slice(0, MAX_ROWS);
  const nCols = Math.min(MAX_COLS, Math.max(edit ? 1 : 0, rows.reduce((m, r) => Math.max(m, r.length), 0)));
  const nRows = shown.length;
  const [anchor, setAnchor] = useState<Cell | null>(edit ? [0, 0] : null);
  const [focus, setFocus] = useState<Cell | null>(edit ? [0, 0] : null);
  const [editing, setEditing] = useState<{ r: number; c: number; text: string; fromBar?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const width = (c: number) => prefs.widths[c] ?? DEFAULT_W;
  const get = (r: number, c: number) => rows[r]?.[c] ?? "";

  const range = useMemo(() => {
    if (!anchor || !focus) return null;
    return { r0: Math.min(anchor[0], focus[0]), r1: Math.max(anchor[0], focus[0]), c0: Math.min(anchor[1], focus[1]), c1: Math.max(anchor[1], focus[1]) };
  }, [anchor, focus]);
  const inRange = (r: number, c: number) => !!range && r >= range.r0 && r <= range.r1 && c >= range.c0 && c <= range.c1;

  const clampCell = (r: number, c: number): Cell => [Math.max(0, Math.min(Math.max(nRows - 1, 0), r)), Math.max(0, Math.min(Math.max(nCols - 1, 0), c))];
  const select = (cell: Cell, extend = false) => {
    setFocus(cell);
    if (!extend) setAnchor(cell);
  };
  // Keep the focused cell in view.
  useLayoutEffect(() => {
    if (!focus) return;
    box.current?.querySelector(`[data-cell="${focus[0]}:${focus[1]}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [focus]);

  /** A copy of the data with every row padded out, so edits can land anywhere. */
  const grown = (minRows: number, minCols: number) => {
    const w = Math.max(minCols, rows.reduce((m, r) => Math.max(m, r.length), 0));
    const out = rows.map((r) => [...r, ...Array(Math.max(0, w - r.length)).fill("")]);
    while (out.length < minRows) out.push(Array(w).fill(""));
    return out;
  };
  const setCells = (r0: number, c0: number, block: string[][]) => {
    if (!edit) return;
    const next = grown(r0 + block.length, c0 + Math.max(...block.map((b) => b.length)));
    block.forEach((row, i) => row.forEach((v, j) => (next[r0 + i][c0 + j] = v)));
    edit.commit(next);
  };
  const clearRange = () => {
    if (!edit || !range) return;
    const next = grown(0, 0);
    for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) if (next[r] && c < next[r].length) next[r][c] = "";
    edit.commit(next);
  };
  const finish = (move?: Cell) => {
    if (editing) {
      if (editing.text !== get(editing.r, editing.c)) setCells(editing.r, editing.c, [[editing.text]]);
      setEditing(null);
    }
    if (move && focus) {
      const [r, c] = [focus[0] + move[0], focus[1] + move[1]];
      // Enter on the last row adds one, like Numbers.
      if (edit && r >= nRows && move[0] > 0) {
        edit.commit(grown(r + 1, 0));
        select([r, c]);
      } else select(clampCell(r, c));
    }
    box.current?.focus();
  };

  // Rows / columns: insert and delete.
  const insertRows = (at: number, n = 1) => {
    const next = grown(0, 0);
    const w = next[0]?.length ?? 1;
    next.splice(at, 0, ...Array.from({ length: n }, () => Array(w).fill("")));
    edit?.commit(next);
  };
  const deleteRows = (r0: number, r1: number) => {
    const next = grown(0, 0);
    next.splice(r0, r1 - r0 + 1);
    edit?.commit(next.length ? next : [[""]]);
    select(clampCell(r0, focus?.[1] ?? 0));
  };
  const insertCols = (at: number, n = 1) => edit?.commit(grown(0, at).map((r) => [...r.slice(0, at), ...Array(n).fill(""), ...r.slice(at)]));
  const deleteCols = (c0: number, c1: number) => {
    edit?.commit(grown(0, 0).map((r) => [...r.slice(0, c0), ...r.slice(c1 + 1)]));
    const w = { ...prefs.widths };
    for (let c = c0; c < MAX_COLS; c++) {
      const from = w[c + (c1 - c0 + 1)];
      if (from === undefined) delete w[c];
      else w[c] = from;
    }
    setPrefs({ widths: w });
  };

  const copyText = () => {
    if (!range) return "";
    const lines: string[] = [];
    for (let r = range.r0; r <= range.r1; r++) {
      const cells: string[] = [];
      for (let c = range.c0; c <= range.c1; c++) {
        const v = get(r, c);
        cells.push(/[\t\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      }
      lines.push(cells.join("\t"));
    }
    return lines.join("\n");
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (editing || !focus) return;
    const mod = e.metaKey || e.ctrlKey;
    if (edit && mod && e.key.toLowerCase() === "z") return e.preventDefault(), e.shiftKey ? edit.redo() : edit.undo();
    if (edit && mod && e.key.toLowerCase() === "y") return e.preventDefault(), edit.redo();
    if (mod && e.key.toLowerCase() === "a") return e.preventDefault(), setAnchor([0, 0]), setFocus([Math.max(nRows - 1, 0), Math.max(nCols - 1, 0)]);
    const [r, c] = focus;
    const jump = mod ? 10000 : 1;
    const moves: Record<string, Cell> = { ArrowUp: [-jump, 0], ArrowDown: [jump, 0], ArrowLeft: [0, -jump], ArrowRight: [0, jump] };
    if (moves[e.key]) {
      e.preventDefault();
      return select(clampCell(r + moves[e.key][0], c + moves[e.key][1]), e.shiftKey);
    }
    if (e.key === "Tab") return e.preventDefault(), select(clampCell(r, c + (e.shiftKey ? -1 : 1)));
    if (e.key === "Escape" && edit) return e.preventDefault(), edit.close();
    if (!edit) return;
    if (e.key === "Enter" && !mod) return e.preventDefault(), e.shiftKey ? select(clampCell(r - 1, c)) : setEditing({ r, c, text: get(r, c) });
    if (e.key === "F2") return e.preventDefault(), setEditing({ r, c, text: get(r, c) });
    if (e.key === "Backspace" || e.key === "Delete") return e.preventDefault(), clearRange();
    // Typing a character replaces the cell, like a spreadsheet.
    if (e.key.length === 1 && !mod) return e.preventDefault(), setEditing({ r, c, text: e.key });
  };

  // Column resizing: drag the right edge of a column header; double-click it to fit the contents.
  const startResize = (e: React.MouseEvent, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = width(c);
    const move = (ev: MouseEvent) => setPrefs({ widths: { ...prefs.widths, [c]: Math.max(MIN_W, Math.round(w0 + ev.clientX - x0)) } });
    const up = () => (window.removeEventListener("mousemove", move), window.removeEventListener("mouseup", up), document.body.classList.remove("col-resizing"));
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    document.body.classList.add("col-resizing");
  };
  const autoFit = (c: number) => {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = getComputedStyle(box.current ?? document.body).font || "12px sans-serif";
    let w = ctx.measureText(colName(c)).width;
    for (let r = 0; r < Math.min(rows.length, 1000); r++) for (const line of get(r, c).split("\n")) w = Math.max(w, ctx.measureText(line).width);
    setPrefs({ widths: { ...prefs.widths, [c]: Math.min(600, Math.max(MIN_W, Math.ceil(w) + 20)) } });
  };

  const rowMenu = (e: React.MouseEvent, r: number) => {
    if (!edit) return;
    const [r0, r1] = range && r >= range.r0 && r <= range.r1 && range.c0 === 0 && range.c1 === nCols - 1 ? [range.r0, range.r1] : [r, r];
    if (r0 === r1) (setAnchor([r, 0]), setFocus([r, Math.max(nCols - 1, 0)]));
    const n = r1 - r0 + 1;
    const items: MenuItem[] = [
      { label: `Insert ${n === 1 ? "row" : `${n} rows`} above`, onSelect: () => insertRows(r0, n) },
      { label: `Insert ${n === 1 ? "row" : `${n} rows`} below`, onSelect: () => insertRows(r1 + 1, n) },
      { type: "separator" },
      { label: n === 1 ? "Delete row" : `Delete ${n} rows`, danger: true, onSelect: () => deleteRows(r0, r1) },
    ];
    menu.atMouse(e, items);
  };
  const colMenu = (e: React.MouseEvent, c: number) => {
    const [c0, c1] = range && c >= range.c0 && c <= range.c1 && range.r0 === 0 && range.r1 === nRows - 1 ? [range.c0, range.c1] : [c, c];
    if (c0 === c1) (setAnchor([0, c]), setFocus([Math.max(nRows - 1, 0), c]));
    const n = c1 - c0 + 1;
    const items: MenuItem[] = [{ label: "Fit width to contents", onSelect: () => autoFit(c) }];
    if (edit)
      items.push(
        { type: "separator" },
        { label: `Insert ${n === 1 ? "column" : `${n} columns`} left`, onSelect: () => insertCols(c0, n) },
        { label: `Insert ${n === 1 ? "column" : `${n} columns`} right`, onSelect: () => insertCols(c1 + 1, n) },
        { type: "separator" },
        { label: n === 1 ? "Delete column" : `Delete ${n} columns`, danger: true, onSelect: () => deleteCols(c0, c1) },
      );
    menu.atMouse(e, items);
  };
  const cellMenu = (e: React.MouseEvent, r: number, c: number) => {
    if (!inRange(r, c)) select([r, c]);
    const items: MenuItem[] = [{ label: "Copy", hint: "⌘C", onSelect: () => void navigator.clipboard.writeText(copyText()) }];
    if (edit)
      items.push(
        { label: "Paste", hint: "⌘V", onSelect: () => void navigator.clipboard.readText().then((t) => focus && setCells(...(range ? ([range.r0, range.c0] as Cell) : focus), parseTsv(t))) },
        { label: "Clear", hint: "⌫", onSelect: clearRange },
        { type: "separator" },
        { label: "Insert row above", onSelect: () => insertRows(r) },
        { label: "Insert row below", onSelect: () => insertRows(r + 1) },
        { label: "Insert column left", onSelect: () => insertCols(c) },
        { label: "Insert column right", onSelect: () => insertCols(c + 1) },
        { type: "separator" },
        { label: "Delete row", danger: true, onSelect: () => deleteRows(r, r) },
        { label: "Delete column", danger: true, onSelect: () => deleteCols(c, c) },
      );
    menu.atMouse(e, items);
  };

  const total = Array.from({ length: nCols }, (_, c) => width(c)).reduce((a, b) => a + b, 44);
  const focusVal = focus ? get(focus[0], focus[1]) : "";

  return (
    <>
      {formulaBar && (
        <div className="sheet-fx">
          <span className="sheet-fx-ref">{focus ? `${colName(focus[1])}${focus[0] + 1}` : ""}</span>
          <input
            className="sheet-fx-in"
            value={editing ? editing.text : focusVal}
            disabled={!edit || !focus}
            onFocus={() => focus && !editing && setEditing({ r: focus[0], c: focus[1], text: focusVal, fromBar: true })}
            onChange={(e) => focus && setEditing({ r: focus[0], c: focus[1], text: e.target.value, fromBar: true })}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.preventDefault(), finish([1, 0]));
              else if (e.key === "Escape") (e.preventDefault(), setEditing(null), box.current?.focus());
            }}
            onBlur={() => editing?.fromBar && finish()}
          />
        </div>
      )}
      <div
        className={`sheet-grid ${prefs.wrap ? "wrap" : ""} ${prefs.header ? "hdr" : ""} ${edit ? "editable" : ""}`}
        ref={box}
        tabIndex={0}
        onKeyDown={onKey}
        onCopy={(e) => {
          if (editing || !range) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", copyText());
        }}
        onCut={(e) => {
          if (editing || !range || !edit) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", copyText());
          clearRange();
        }}
        onPaste={(e) => {
          if (editing || !edit || !focus) return;
          e.preventDefault();
          const block = parseTsv(e.clipboardData.getData("text/plain"));
          // One value pasted over a selection fills it, like Excel.
          if (range && block.length === 1 && block[0].length === 1 && (range.r1 > range.r0 || range.c1 > range.c0))
            setCells(range.r0, range.c0, Array.from({ length: range.r1 - range.r0 + 1 }, () => Array(range.c1 - range.c0 + 1).fill(block[0][0])));
          else setCells(range ? range.r0 : focus[0], range ? range.c0 : focus[1], block);
        }}
      >
        <table style={{ width: total }}>
          <colgroup>
            <col style={{ width: 44 }} />
            {Array.from({ length: nCols }, (_, c) => (
              <col key={c} style={{ width: width(c) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="corner" onClick={() => (setAnchor([0, 0]), setFocus([Math.max(nRows - 1, 0), Math.max(nCols - 1, 0)]))} />
              {Array.from({ length: nCols }, (_, c) => (
                <th
                  key={c}
                  className={range && c >= range.c0 && c <= range.c1 ? "hl" : ""}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    if (e.shiftKey && anchor) setFocus([Math.max(nRows - 1, 0), c]);
                    else (setAnchor([0, c]), setFocus([Math.max(nRows - 1, 0), c]));
                  }}
                  onContextMenu={(e) => colMenu(e, c)}
                >
                  {colName(c)}
                  <span className="col-grip" onMouseDown={(e) => startResize(e, c)} onDoubleClick={() => autoFit(c)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, r) => (
              <tr key={r} className={r === 0 ? "first" : undefined}>
                <th
                  className={range && r >= range.r0 && r <= range.r1 ? "hl" : ""}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    if (e.shiftKey && anchor) setFocus([r, Math.max(nCols - 1, 0)]);
                    else (setAnchor([r, 0]), setFocus([r, Math.max(nCols - 1, 0)]));
                  }}
                  onContextMenu={(e) => rowMenu(e, r)}
                >
                  {r + 1}
                </th>
                {Array.from({ length: nCols }, (_, c) => {
                  const v = row[c] ?? "";
                  const on = focus?.[0] === r && focus?.[1] === c;
                  const isEditing = editing && editing.r === r && editing.c === c && !editing.fromBar;
                  return (
                    <td
                      key={c}
                      data-cell={`${r}:${c}`}
                      className={`${on ? "cell-focus" : ""} ${inRange(r, c) && !on ? "cell-sel" : ""} ${isNum(v) ? "num" : ""} ${isEditing ? "cell-editing" : ""}`}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || isEditing) return;
                        if (editing) finish();
                        dragging.current = true;
                        select([r, c], e.shiftKey);
                        const up = () => ((dragging.current = false), window.removeEventListener("mouseup", up));
                        window.addEventListener("mouseup", up);
                      }}
                      onMouseEnter={() => dragging.current && setFocus([r, c])}
                      onDoubleClick={() => edit && setEditing({ r, c, text: v })}
                      onContextMenu={(e) => cellMenu(e, r, c)}
                      title={!prefs.wrap && v.length > 40 ? v : undefined}
                    >
                      {isEditing ? (
                        <CellInput
                          text={editing.text}
                          onChange={(text) => setEditing({ ...editing, text })}
                          onDone={(move) => finish(move)}
                          onCancel={() => (setEditing(null), box.current?.focus())}
                        />
                      ) : (
                        v
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {edit && (
          <div className="sheet-add">
            <button className="link-btn" onClick={() => insertRows(rows.length)}>
              + row
            </button>
            <button className="link-btn" onClick={() => insertCols(nCols)}>
              + column
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/** The text box over a cell while you type in it. Grows with the text; Alt+Enter adds a line. */
function CellInput({ text, onChange, onDone, onCancel }: { text: string; onChange(t: string): void; onDone(move?: Cell): void; onCancel(): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      className="cell-input"
      value={text}
      rows={1}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onDone()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && e.altKey) {
          e.preventDefault();
          const el = e.currentTarget;
          const s = el.selectionStart;
          onChange(text.slice(0, s) + "\n" + text.slice(el.selectionEnd));
          requestAnimationFrame(() => el.setSelectionRange(s + 1, s + 1));
        } else if (e.key === "Enter") (e.preventDefault(), onDone([e.shiftKey ? -1 : 1, 0]));
        else if (e.key === "Tab") (e.preventDefault(), onDone([0, e.shiftKey ? -1 : 1]));
        else if (e.key === "Escape") (e.preventDefault(), onCancel());
      }}
    />
  );
}
