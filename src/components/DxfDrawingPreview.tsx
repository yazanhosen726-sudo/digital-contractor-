import type { CadInspection } from "@/lib/drawings";

export function DxfDrawingPreview({ cad }: { cad: CadInspection }) {
  const bounds = cad.bounds;
  if (!bounds) return <p className="text-sm text-muted-foreground">No supported line or polyline geometry is available to preview.</p>;
  const padding = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1) * 0.05;
  const minX = bounds.minX - padding;
  const minY = -bounds.maxY - padding;
  const width = Math.max(bounds.maxX - bounds.minX, 1) + padding * 2;
  const height = Math.max(bounds.maxY - bounds.minY, 1) + padding * 2;
  return (
    <div className="rounded-md border bg-muted/20 p-2">
      <svg className="max-h-96 w-full text-foreground" role="img" aria-label="DXF line and polyline geometry preview" viewBox={`${minX} ${minY} ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
        <g transform="scale(1,-1)" fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke">
          {cad.entities.map(entity => {
            const points = entity.points.map(item => `${item.x},${item.y}`).join(" ");
            const title = `${entity.layer} · ${entity.type}${entity.closed ? " · closed" : ""}`;
            if (entity.type === "LINE" && entity.points.length >= 2) return <line key={entity.id} x1={entity.points[0]?.x} y1={entity.points[0]?.y} x2={entity.points[1]?.x} y2={entity.points[1]?.y} vectorEffect="non-scaling-stroke"><title>{title}</title></line>;
            if (entity.closed) return <polygon key={entity.id} points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke"><title>{title}</title></polygon>;
            return <polyline key={entity.id} points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke"><title>{title}</title></polyline>;
          })}
        </g>
      </svg>
      <p className="mt-2 text-xs text-muted-foreground">Preview only · coordinates are not calibrated construction measurements.</p>
    </div>
  );
}
