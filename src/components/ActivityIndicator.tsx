const SPOKES = 8
const PERIOD_MS = 800

/**
 * Apple-style activity indicator (D-140): eight spokes whose opacity travels clockwise. Only opacity animates,
 * so it keeps running under reduced motion, where a rotating ring would be switched off.
 */
export function ActivityIndicator({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className ? `activity-indicator ${className}` : 'activity-indicator'}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      focusable="false"
    >
      {Array.from({ length: SPOKES }, (_, i) => (
        <line
          key={i}
          className="activity-spoke"
          x1="10"
          y1="2.25"
          x2="10"
          y2="5.75"
          transform={`rotate(${(360 / SPOKES) * i} 10 10)`}
          style={{ animationDelay: `${(PERIOD_MS / SPOKES) * i - PERIOD_MS}ms` }}
        />
      ))}
    </svg>
  )
}
