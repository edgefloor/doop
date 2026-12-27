/** Small silver objects for the library, distinct from the outline controls in Tools. */
export function ResourceIcon({ kind }: { kind: 'templates' | 'brands' | 'learn' | 'community' }) {
  return (
    <svg aria-hidden className="shrink-0 text-brand" width="23" height="23" viewBox="0 0 24 24" fill="currentColor">
      {kind === 'templates' && (
        <>
          <rect x="3" y="4" width="14" height="16" rx="2.5" opacity=".47" transform="rotate(-13 10 12)" />
          <g transform="rotate(8 14 12)">
            <rect x="6.5" y="3" width="15" height="18" rx="2.5" stroke="var(--graphite)" />
            <path fill="var(--graphite)" d="M9 6h10v4H9zM9 11.5h3.5V18H9zM14 11.5h5V18h-5z" opacity=".78" />
          </g>
        </>
      )}
      {kind === 'brands' && (
        <>
          <rect x="3" y="14" width="19" height="7" rx="2" opacity=".38" />
          <rect x="3" y="14" width="19" height="7" rx="2" opacity=".68" transform="rotate(-41 6.5 17.5)" />
          <rect x="3" y="2" width="7" height="19" rx="2" stroke="var(--graphite)" />
          <path stroke="var(--graphite)" d="M3 7h7M3 12h7" />
          <circle cx="6.5" cy="17.5" r="1.25" fill="var(--graphite)" />
        </>
      )}
      {kind === 'learn' && (
        <>
          <path opacity=".6" d="M1 6q6-1 10.4 2v13Q7 18 1 19z" />
          <path d="M12.6 8Q17 5 23 6v13q-6-1-10.4 2z" />
          <path d="M4 3q4 0 7.4 3.5Q8 4.7 4 4.6z" />
          <path opacity=".6" d="M20 3q-4 0-7.4 3.5Q16 4.7 20 4.6z" />
        </>
      )}
      {kind === 'community' && (
        <g transform="rotate(25 12 12)">
          <circle cx="12" cy="12" r="10" opacity=".8" />
          <g stroke="var(--graphite)" strokeWidth="1.2" fill="none">
            <ellipse cx="12" cy="12" rx="4.6" ry="10.5" />
            <path d="M1 12h22M3 6q9 3 18 0M3 18q9-3 18 0" />
          </g>
        </g>
      )}
    </svg>
  )
}
