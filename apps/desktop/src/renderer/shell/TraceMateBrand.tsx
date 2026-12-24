/** The account screens show the wordmark alone (FE-08). */
export function TraceMateBrand({ mark = true }: { mark?: boolean }) {
  return (
    <div className="brand">
      {mark && (
        <span className="brand-mark" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      <strong translate="no">TraceMate</strong>
    </div>
  );
}
