export function TraceMateBrand({ heading = false }: { heading?: boolean }) {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {heading ? <h1>TraceMate</h1> : <strong>TraceMate</strong>}
    </div>
  );
}
