import type { SVGProps } from "react";

/** Small inline icon set (lucide-style strokes) so the UI doesn't depend on emoji rendering. */
type P = SVGProps<SVGSVGElement> & { size?: number };

const base = (size = 16, rest: SVGProps<SVGSVGElement>) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  className: "icon " + (rest.className ?? ""),
});

function make(paths: React.ReactNode, filled = false) {
  return function Icon({ size, ...rest }: P) {
    const b = base(size, rest);
    return (
      <svg {...rest} {...b} {...(filled ? { fill: "currentColor", stroke: "none" } : {})}>
        {paths}
      </svg>
    );
  };
}

export const IconArrowLeft = make(<path d="M19 12H5M12 19l-7-7 7-7" />);
export const IconUndo = make(<><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>);
export const IconRedo = make(<><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></>);
export const IconPlay = make(<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z" />, true);
export const IconPause = make(<><rect x="6" y="4" width="4.5" height="16" rx="1.2" /><rect x="13.5" y="4" width="4.5" height="16" rx="1.2" /></>, true);
export const IconSkipBack = make(<><path d="M19 20 9 12l10-8v16Z" /><path d="M5 19V5" /></>);
export const IconZoom = make(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5M11 8v6M8 11h6" /></>);
export const IconScissors = make(<><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" /></>);
export const IconSilence = make(<><path d="M11 5 6 9H2v6h4l5 4V5Z" /><path d="m22 9-6 6M16 9l6 6" /></>);
export const IconLayout = make(<><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M3 9h18M9 21V9" /></>);
export const IconType = make(<><path d="M4 7V5h16v2M9 19h6M12 5v14" /></>);
export const IconComment = make(<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 20l1.1-4.4A8.4 8.4 0 0 1 3 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5Z" />);
export const IconSparkle = make(<path d="M12 2.5c.4 4.6 2.9 7.1 7.5 7.5-4.6.4-7.1 2.9-7.5 7.5-.4-4.6-2.9-7.1-7.5-7.5 4.6-.4 7.1-2.9 7.5-7.5ZM19 15.5c.2 2 1.2 3 3 3.2-1.8.2-2.8 1.2-3 3.3-.2-2.1-1.2-3.1-3-3.3 1.8-.2 2.8-1.2 3-3.2Z" />, true);
export const IconExport = make(<><path d="M12 15V3M7 8l5-5 5 5" /><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" /></>);
export const IconDownload = make(<><path d="M12 3v12M7 10l5 5 5-5" /><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" /></>);
export const IconClipboard = make(<><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /></>);
export const IconCheck = make(<path d="M20 6 9 17l-5-5" />);
export const IconCheckCircle = make(<><circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>);
export const IconCircle = make(<circle cx="12" cy="12" r="9" />);
export const IconX = make(<path d="M18 6 6 18M6 6l12 12" />);
export const IconTrash = make(<><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /></>);
export const IconPlus = make(<path d="M12 5v14M5 12h14" />);
export const IconLock = make(<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const IconRestore = make(<><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>);
export const IconFlag = make(<><path d="M4 22V4" /><path d="M4 4h13l-2 4 2 4H4" /></>);
export const IconTarget = make(<><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>);
export const IconChevronDown = make(<path d="m6 9 6 6 6-6" />);
export const IconChevronRight = make(<path d="m9 6 6 6-6 6" />);
export const IconSend = make(<><path d="M22 2 11 13" /><path d="m22 2-7 20-4-9-9-4 20-7Z" /></>);
export const IconFilm = make(<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4M3 12h18" /></>);
export const IconMinus = make(<path d="M5 12h14" />);
export const IconCrop = make(<><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" /></>);
export const IconMove = make(<><path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20" /></>);
export const IconMarkIn = make(<><path d="M8 4v16" /><path d="M8 4h5M8 20h5" /><path d="m14 12 5-4v8Z" /></>);
export const IconVideo = make(<><rect x="2" y="6" width="14" height="12" rx="2" /><path d="m16 10 6-3v10l-6-3" /></>);
export const IconSpinner = ({ size = 16 }: { size?: number }) => (
  <svg className="icon spin" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);
