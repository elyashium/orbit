/**
 * Line drawings for the work cards, in a loose hand-drawn ink style: one per channel, plus the
 * plan, history, inspector and brand kit. Stroke only, so they sit on any card colour.
 */
const common = { fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function Illustration({ kind, size = 84 }: { kind: string; size?: number }) {
  const s = { width: size, height: size * 0.8, viewBox: "0 0 120 96", "aria-hidden": true };
  switch (kind) {
    case "linkedin": // a post: avatar, name lines, text, an image, reactions
      return (
        <svg {...s}><g {...common}>
          <rect x="14" y="8" width="92" height="80" rx="6" />
          <circle cx="28" cy="22" r="7" />
          <path d="M40 19h30M40 26h20" />
          <path d="M22 38h74M22 45h66M22 52h48" />
          <rect x="22" y="58" width="76" height="20" rx="3" />
          <path d="M30 74l12-10 9 7 10-9 14 12" />
          <circle cx="86" cy="64" r="3" />
        </g></svg>
      );
    case "x": // a short post in a speech bubble with a character counter
      return (
        <svg {...s}><g {...common}>
          <path d="M16 14h88a6 6 0 0 1 6 6v40a6 6 0 0 1-6 6H48l-16 14v-14H16a6 6 0 0 1-6-6V20a6 6 0 0 1 6-6z" />
          <path d="M24 30h64M24 38h56M24 46h40" />
          <circle cx="92" cy="54" r="6" />
          <path d="M92 50v4l2 2" />
        </g></svg>
      );
    case "email": // an envelope with a letter sliding out
      return (
        <svg {...s}><g {...common}>
          <path d="M30 40V10h60v30" />
          <path d="M38 20h44M38 28h36" />
          <path d="M12 38l48 30 48-30" />
          <rect x="12" y="38" width="96" height="50" rx="5" />
          <path d="M12 88l36-26M108 88L72 62" />
        </g></svg>
      );
    case "blog": // an open book with a pen
      return (
        <svg {...s}><g {...common}>
          <path d="M60 22c-12-8-30-9-46-6v62c16-3 34-2 46 6 12-8 30-9 46-6V16c-16-3-34-2-46 6z" />
          <path d="M60 22v62" />
          <path d="M24 32h26M24 40h24M24 48h26M70 32h26M70 40h20" />
          <path d="M84 50l18-20 6 6-18 20-9 3z" />
        </g></svg>
      );
    case "landing": // a browser window with a hero and a button
      return (
        <svg {...s}><g {...common}>
          <rect x="8" y="10" width="104" height="76" rx="6" />
          <path d="M8 24h104" />
          <circle cx="17" cy="17" r="2" /><circle cx="25" cy="17" r="2" /><circle cx="33" cy="17" r="2" />
          <path d="M20 38h48M20 46h36" />
          <rect x="20" y="56" width="30" height="11" rx="5" />
          <path d="M74 34l12 24 10-14 10 14" />
          <circle cx="86" cy="34" r="4" />
        </g></svg>
      );
    case "brief": // a clipboard with a written page and a pencil
      return (
        <svg {...s}><g {...common}>
          <rect x="24" y="12" width="60" height="76" rx="5" />
          <path d="M42 8h24v10H42z" />
          <path d="M34 32h40M34 41h40M34 50h30M34 59h36M34 68h22" />
          <path d="M104 30L80 74l-6 6 1-9 24-44z" />
          <path d="M96 36l6 3" />
        </g></svg>
      );
    case "plan": // a folded map with a route and a flag
      return (
        <svg {...s}><g {...common}>
          <path d="M10 20l30-10 40 10 30-10v66l-30 10-40-10-30 10z" />
          <path d="M40 10v66M80 20v66" />
          <path d="M22 62c10-12 22 6 32-6s20-14 30-2" strokeDasharray="4 5" />
          <path d="M92 52V30l12 6-12 6" />
        </g></svg>
      );
    case "history": // stacked pages with a clock
      return (
        <svg {...s}><g {...common}>
          <rect x="30" y="10" width="62" height="60" rx="4" />
          <path d="M22 18v60h62" />
          <path d="M14 26v60h62" />
          <circle cx="61" cy="40" r="15" />
          <path d="M61 31v10l7 5" />
        </g></svg>
      );
    case "inspector": // a magnifier over lines of text
      return (
        <svg {...s}><g {...common}>
          <path d="M14 16h56M14 26h48M14 36h40M14 46h30" />
          <circle cx="72" cy="56" r="20" />
          <path d="M86 70l18 16" />
          <path d="M64 52h16M64 60h10" />
        </g></svg>
      );
    case "brand": // a swatch fan
      return (
        <svg {...s}><g {...common}>
          <rect x="18" y="20" width="30" height="62" rx="4" transform="rotate(-18 33 51)" />
          <rect x="45" y="16" width="30" height="66" rx="4" />
          <rect x="72" y="20" width="30" height="62" rx="4" transform="rotate(18 87 51)" />
          <circle cx="60" cy="70" r="4" />
        </g></svg>
      );
    default:
      return <svg {...s}><g {...common}><rect x="20" y="16" width="80" height="64" rx="6" /></g></svg>;
  }
}
