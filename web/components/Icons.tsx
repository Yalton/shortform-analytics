import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function SvgIcon({ size = 16, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export function OverviewIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="2" y="2.5" width="5" height="5" rx="1" />
      <rect x="9" y="2.5" width="5" height="3.5" rx="1" />
      <rect x="9" y="8" width="5" height="5.5" rx="1" />
      <rect x="2" y="9.5" width="5" height="4" rx="1" />
    </SvgIcon>
  );
}

export function LeaderboardIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h7" />
    </SvgIcon>
  );
}

export function SyncIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M13 8a5 5 0 0 1-8.7 3.35M3 8a5 5 0 0 1 8.7-3.35" />
      <path d="M11.7 2.5v2.3H9.4M4.3 13.5v-2.3h2.3" />
    </SvgIcon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M6 3.5L10.5 8 6 12.5" />
    </SvgIcon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M3.5 6L8 10.5 12.5 6" />
    </SvgIcon>
  );
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M3.5 10L8 5.5 12.5 10" />
    </SvgIcon>
  );
}

export function SortIcon({ direction, ...props }: IconProps & { direction: "asc" | "desc" | "none" }) {
  if (direction === "asc") {
    return (
      <SvgIcon {...props}>
        <path d="M8 12.5V3.5M4.5 7L8 3.5 11.5 7" />
      </SvgIcon>
    );
  }
  if (direction === "desc") {
    return (
      <SvgIcon {...props}>
        <path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" />
      </SvgIcon>
    );
  }
  return (
    <SvgIcon {...props}>
      <path d="M5.5 6L8 3.5 10.5 6M5.5 10L8 12.5 10.5 10" />
    </SvgIcon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </SvgIcon>
  );
}

export function ExternalLinkIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1H7" />
    </SvgIcon>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M10.5 5.5V3.7a1.2 1.2 0 0 0-1.2-1.2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" />
    </SvgIcon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M3.2 8.4L6.4 11.5 12.8 4.8" />
    </SvgIcon>
  );
}

export function AlertIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M8 2.4L14 13H2L8 2.4z" />
      <path d="M8 6.4v3.1M8 11.4h.01" />
    </SvgIcon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M8 3v10M3 8h10" />
    </SvgIcon>
  );
}

export function MenuIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    </SvgIcon>
  );
}

export function SetupIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M2.5 4.5H6M9 4.5h4.5M2.5 8h7M12.5 8h1M2.5 11.5h2M7.5 11.5h6" />
      <circle cx="7.5" cy="4.5" r="1.5" />
      <circle cx="11" cy="8" r="1.5" />
      <circle cx="6" cy="11.5" r="1.5" />
    </SvgIcon>
  );
}

export function LogoutIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M6.5 2.5H3.8a1.3 1.3 0 0 0-1.3 1.3v8.4a1.3 1.3 0 0 0 1.3 1.3h2.7M10 11l3-3-3-3M13 8H6" />
    </SvgIcon>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M8 2.5v7.5M5 7.5L8 10.5 11 7.5M2.5 12.5h11" />
    </SvgIcon>
  );
}

export function PlayThumbIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="5.5,4 12,8 5.5,12" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" />
    </SvgIcon>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M13 9.7A5.2 5.2 0 0 1 6.3 3a5.2 5.2 0 1 0 6.7 6.7z" />
    </SvgIcon>
  );
}
