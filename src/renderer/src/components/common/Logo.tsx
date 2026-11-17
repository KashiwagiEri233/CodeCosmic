export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="cc-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4F7BFF" />
          <stop offset="1" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="url(#cc-logo)" />
      <circle cx="11" cy="11" r="3" fill="#fff" />
      <circle cx="22" cy="12" r="2.4" fill="#fff" opacity="0.9" />
      <circle cx="15" cy="22" r="2.8" fill="#fff" opacity="0.95" />
      <path d="M11 11 L22 12 M11 11 L15 22 M22 12 L15 22" stroke="#fff" strokeWidth="1.4" opacity="0.75" />
    </svg>
  );
}
