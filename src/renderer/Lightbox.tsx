import { Maximize2, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LinkPreview } from "../shared/types";
import { hub } from "./App";
import { usePane } from "./pane";
import { useLinkMenu } from "./linkMenu";

/** Open an image (any URL: hubfile, /hubfile, https, data) full size over the app. */
export const openLightbox = (src: string) => window.dispatchEvent(new CustomEvent("happy:lightbox", { detail: src }));

const MIN = 0.1;
const MAX = 20;
const clamp = (s: number) => Math.min(MAX, Math.max(MIN, s));

/** The image viewer: mounted once at the root (desktop and phone). Zoom with the wheel, a pinch, +/−, or a double-click; drag to pan.
 *  Esc, the ×, or a click on the backdrop closes it. */
export function Lightbox() {
  const [src, setSrc] = useState<string | null>(null);
  // scale 1 = fitted to the window; x/y = how far the image's center sits from the window's center.
  const [v, setV] = useState({ s: 1, x: 0, y: 0 });
  const [natural, setNatural] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);
  const downOnImg = useRef(false);
  const pinch = useRef<{ d: number; mx: number; my: number } | null>(null);

  useEffect(() => {
    const on = (e: Event) => {
      setSrc((e as CustomEvent<string>).detail);
      setV({ s: 1, x: 0, y: 0 });
    };
    window.addEventListener("happy:lightbox", on);
    return () => window.removeEventListener("happy:lightbox", on);
  }, []);
  // The browser pane is a native view drawn over the page: it swaps itself for a snapshot while the viewer is open.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("happy:overlay", { detail: !!src }));
  }, [src]);

  /** Zoom to scale `to` keeping the screen point (px, py) fixed. */
  const zoomAt = (to: number, px?: number, py?: number) =>
    setV((c) => {
      const s = clamp(to);
      const r = box.current?.getBoundingClientRect();
      if (!r || px === undefined || py === undefined) return { s, x: (c.x * s) / c.s, y: (c.y * s) / c.s };
      const dx = px - (r.left + r.width / 2);
      const dy = py - (r.top + r.height / 2);
      const k = s / c.s;
      return s <= 1 ? { s, x: 0, y: 0 } : { s, x: dx - (dx - c.x) * k, y: dy - (dy - c.y) * k };
    });

  useEffect(() => {
    if (!src) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return e.stopPropagation(), setSrc(null);
      if (e.key === "+" || e.key === "=") return e.preventDefault(), zoomAt(v.s * 1.25);
      if (e.key === "-" || e.key === "_") return e.preventDefault(), zoomAt(v.s / 1.25);
      if (e.key === "0") return e.preventDefault(), setV({ s: 1, x: 0, y: 0 });
      if (e.key === "1") return e.preventDefault(), zoomAt(natural);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [src, v.s, natural]);

  // Wheel: a pinch (ctrl+wheel) or a mouse wheel zooms at the cursor; two-finger scroll pans once zoomed in. Non-passive so the page doesn't scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return zoomAt(v.s * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
      // A mouse wheel clicks in big whole steps; a trackpad scrolls in small ones.
      const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      if (mouseWheel) return zoomAt(v.s * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
      if (v.s > 1) setV((c) => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [src, v.s]);

  if (!src) return null;
  const close = () => setSrc(null);
  const pts = () => [...pointers.current.values()];
  return (
    <div
      ref={box}
      className={`lightbox ${v.s > 1 ? "lb-zoomed" : ""}`}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".lb-bar, .lb-x")) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        moved.current = false;
        downOnImg.current = e.target === img.current;
        const p = pts();
        if (p.length === 2) pinch.current = { d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2 };
      }}
      onPointerMove={(e) => {
        const prev = pointers.current.get(e.pointerId);
        if (!prev) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const p = pts();
        if (p.length === 2 && pinch.current) {
          const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
          const mx = (p[0].x + p[1].x) / 2;
          const my = (p[0].y + p[1].y) / 2;
          const k = d / pinch.current.d;
          zoomAt(v.s * k, mx, my);
          pinch.current = { d, mx, my };
          moved.current = true;
          return;
        }
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) moved.current = true;
        if (v.s > 1) setV((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
      }}
      onPointerUp={(e) => {
        pointers.current.delete(e.pointerId);
        if (pointers.current.size < 2) pinch.current = null;
      }}
      onPointerCancel={(e) => {
        pointers.current.delete(e.pointerId);
        pinch.current = null;
      }}
      onClick={(e) => {
        // A click on the backdrop closes; a drag or a click on the image doesn't.
        if (moved.current || downOnImg.current) return;
        close();
      }}
      onDoubleClick={(e) => {
        if (!downOnImg.current) return;
        if (v.s > 1) setV({ s: 1, x: 0, y: 0 });
        else zoomAt(Math.max(2, natural), e.clientX, e.clientY);
      }}
    >
      <img
        ref={img}
        src={src}
        alt=""
        draggable={false}
        style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.s})` }}
        onLoad={(e) => {
          const el = e.currentTarget;
          // How far to zoom for 1 image pixel per screen pixel.
          setNatural(el.clientWidth ? el.naturalWidth / el.clientWidth : 1);
        }}
      />
      <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
        <button title="Zoom out (−)" onClick={() => zoomAt(v.s / 1.25)}>
          <Minus size={14} />
        </button>
        <button className="lb-pct" title="Actual size (1)" onClick={() => zoomAt(natural)}>
          {Math.round((v.s / natural) * 100)}%
        </button>
        <button title="Zoom in (+)" onClick={() => zoomAt(v.s * 1.25)}>
          <Plus size={14} />
        </button>
        <button title="Fit to window (0)" onClick={() => setV({ s: 1, x: 0, y: 0 })}>
          <Maximize2 size={13} />
        </button>
      </div>
      <button className="lb-x" aria-label="Close" onClick={close}>
        <X size={18} />
      </button>
    </div>
  );
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+[^\s<>"'`)\].,;:!?]/g;
export const linksIn = (text?: string) => [...new Set(text?.match(URL_RE) ?? [])].slice(0, 3);

function LinkCard({ url }: { url: string }) {
  const pane = usePane();
  const linkMenu = useLinkMenu();
  const [p, setP] = useState<LinkPreview | null | undefined>(undefined);
  const [imgOk, setImgOk] = useState(true);
  useEffect(() => {
    let alive = true;
    void hub()
      .linkPreview(url)
      .then((v) => alive && setP(v))
      .catch(() => alive && setP(null));
    return () => void (alive = false);
  }, [url]);
  if (!p) return null;
  return (
    <button className="link-card" data-url={url} onClick={() => pane.openLink(url)} onContextMenu={(e) => linkMenu(e, url)}>
      {p.image && imgOk && <img className="lc-img" src={p.image} alt="" loading="lazy" onError={() => setImgOk(false)} />}
      <span className="lc-text">
        <span className="lc-site">
          {p.icon && <img src={p.icon} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />}
          {p.site}
        </span>
        <b>{p.title}</b>
        {p.description && <span className="lc-desc">{p.description}</span>}
      </span>
    </button>
  );
}

/** Preview cards for the links in a message (title, description, image), like Slack/iMessage unfurls. */
export function LinkCards({ text }: { text?: string }) {
  const urls = linksIn(text);
  if (!urls.length) return null;
  return (
    <div className="link-cards">
      {urls.map((u) => (
        <LinkCard key={u} url={u} />
      ))}
    </div>
  );
}
