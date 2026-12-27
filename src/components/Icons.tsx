import React from 'react';

export const BrandMark: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    aria-hidden="true"
    style={{ flexShrink: 0 }}
  >
    <rect width="36" height="36" rx="9" fill="var(--accent)" />
    <rect
      x="9"
      y="9.5"
      width="18"
      height="14"
      rx="3"
      fill="#FFFFFF"
      fillOpacity="0.28"
      transform="rotate(-7 18 16.5)"
    />
    <rect x="8.5" y="11" width="19" height="15" rx="3" fill="#FFFFFF" />
    <rect x="12" y="15.5" width="9" height="2" rx="1" fill="var(--accent)" />
    <rect x="12" y="19.5" width="12" height="1.7" rx="0.85" fill="#93C5FD" />
  </svg>
);
