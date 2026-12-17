import './mat-loading.css'

/** Widths of the placeholder rows, so the skeleton reads like a real list instead of identical bars. */
const ROWS = [72, 54, 81, 46, 63, 58, 77, 50]

/**
 * The material list's one loading state, shown from the moment the tab opens: while its code downloads, while access
 * is checked and while the rows load. Toolbar, a section header and rows in the list's own layout, under a single
 * light sweep, so the page never goes blank and never swaps between different placeholders.
 */
export function MatLoading({ label = 'Loading the material list…', compact = false }: { label?: string; compact?: boolean }) {
  return <div className="mat-load" data-compact={compact || undefined}>
    <span className="sr-only" role="status">{label}</span>
    <div className="mat-load-body" aria-hidden="true">
      <div className="mat-load-toolbar">
        <i className="mat-load-bone" data-w="search"/>
        <i className="mat-load-bone" data-w="chip"/>
        <i className="mat-load-bone" data-w="chip"/>
        <i className="mat-load-bone" data-w="chip"/>
      </div>
      <div className="mat-load-card">
        <div className="mat-load-head"><i className="mat-load-bone" data-w="title"/><i className="mat-load-bone" data-w="count"/></div>
        {ROWS.map((w, i) => <div key={i} className="mat-load-row">
          <i className="mat-load-bone" data-w="code"/>
          <i className="mat-load-bone mat-load-text" style={{ width: `${w}%` }}/>
          <i className="mat-load-bone" data-w="pill"/>
          <i className="mat-load-bone" data-w="pill"/>
        </div>)}
      </div>
    </div>
  </div>
}
