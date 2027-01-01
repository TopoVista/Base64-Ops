/** Approved Base64 Ops mark; inherit the surrounding theme or monochrome ink. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false" className={className}>
      <path d="M14 20h15M35 20h15M32 26v7" stroke="currentColor" strokeWidth="6" strokeLinecap="square" strokeLinejoin="miter" />
      <g fill="currentColor"><circle cx="11" cy="20" r="6" />
      <rect x="26" y="14" width="12" height="12" />
      <circle cx="53" cy="20" r="6" />
      </g>
      <path d="M32 43v8h15" stroke="currentColor" strokeWidth="6" strokeLinecap="square" strokeLinejoin="miter" />
      <rect x="47" y="46" width="10" height="10" fill="currentColor" />
    </svg>
  );
}
