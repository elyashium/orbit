import { useEffect, useRef } from "react";

/**
 * Background: an ASCII equaliser. Columns of characters rise and fall like audio bars (from the
 * bottom, and mirrored, quieter, from the top), with large slow pink and orange regions drifting
 * through them, a printed-halftone feel made of type. Flat colours on cream, no gradients.
 * Throttled to ~24 fps, paused when the tab is hidden, a single still frame for reduced motion.
 */

const PINK = "#f07fe8";
const ORANGE = "#f3784c";
const INK = "#1a1a1a";
const RAMP = " .·:-=+*%#@";

// Cheap smooth value noise (no dependencies).
function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function AsciiField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const CELL_W = 11, CELL_H = 16;
    let cols = 0, rows = 0, dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      cols = Math.ceil(window.innerWidth / CELL_W);
      rows = Math.ceil(window.innerHeight / CELL_H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `600 13px "IBM Plex Mono", ui-monospace, Consolas, monospace`;
      ctx.textBaseline = "top";
    };
    resize();
    window.addEventListener("resize", resize);

    let raf = 0, last = 0, t = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden || now - last < 1000 / 24) return;
      const dt = last ? (now - last) / 1000 : 0;
      last = now;
      t += dt;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (let x = 0; x < cols; x++) {
        // Bar height: a few travelling waves plus noise, like a spectrum analyser.
        const k = x / cols;
        const level =
          0.34 +
          0.16 * Math.sin(k * 9 + t * 1.3) +
          0.1 * Math.sin(k * 23 - t * 2.1) +
          0.22 * (noise(x * 0.18, t * 0.9) - 0.5) +
          0.12 * Math.max(0, Math.sin(t * 0.7 + k * 4)); // occasional swell
        const bottom = Math.max(0, Math.min(0.95, level)) * rows;
        const top = Math.max(0, Math.min(0.5, level * 0.55 - 0.08)) * rows;

        for (let y = 0; y < rows; y++) {
          const fromBottom = rows - y;
          let d = 0;
          if (fromBottom <= bottom) d = 1 - (fromBottom / Math.max(1, bottom)) * 0.75; // denser near the floor
          else if (y < top) d = 0.55 - (y / Math.max(1, top)) * 0.4;
          if (d <= 0) continue;
          // Dither the edge so bars dissolve into the paper, like halftone dots.
          const grain = hash(x, y + Math.floor(t * 6));
          if (grain > d + 0.15) continue;
          const ch = RAMP[Math.min(RAMP.length - 1, Math.floor(d * (RAMP.length - 1) + grain * 2))];
          // Big slow regions decide pink vs orange; a rare ink character adds depth.
          const region = noise(x * 0.045 + t * 0.05, y * 0.07 - t * 0.03);
          ctx.fillStyle = grain < 0.012 ? INK : region > 0.5 ? ORANGE : PINK;
          ctx.fillText(ch, x * CELL_W, y * CELL_H);
        }
      }
      if (reduced) cancelAnimationFrame(raf); // one still frame
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="ascii-field" aria-hidden="true" />;
}
