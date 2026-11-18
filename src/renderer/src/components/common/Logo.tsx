export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="7" fill="#1c1a17" />
      <path d="M10 11 L22 13 M10 11 L15 23 M22 13 L15 23" stroke="#f6f3ea" strokeWidth="1.5" strokeLinecap="square" fill="none" opacity="0.7" />
      <circle cx="10" cy="11" r="3" fill="#f6f3ea" />
      <circle cx="22" cy="13" r="2.4" fill="#f6f3ea" />
      <circle cx="15" cy="23" r="3.2" fill="#e0a53a" />
    </svg>
  );
}
