interface SparklineProps {
  label: string;
  value: string;
  values: number[];
  color: string;
}

export function Sparkline({ label, value, values, color }: SparklineProps) {
  const data = values.filter((item) => Number.isFinite(item)).slice(-90);
  const width = 100;
  const height = 28;
  const min = data.length ? Math.min(...data) : 0;
  const max = data.length ? Math.max(...data) : 1;
  const range = max - min || 1;
  const gradientId = `spark-${label.replace(/[^a-zA-Z0-9]/g, "")}`;

  const points = data
    .map((sample, index) => {
      const x = (index / Math.max(1, data.length - 1)) * width;
      const y = height - 2 - ((sample - min) / range) * (height - 4);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  const last = data.length ? data[data.length - 1] : null;

  return (
    <div className="spark">
      <div className="spark-head">
        <span>{label}</span>
        <strong style={{ color }}>{value}</strong>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="spark-svg"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.3" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {data.length > 1 ? (
          <>
            <polygon
              points={`0,${height} ${points} ${width},${height}`}
              fill={`url(#${gradientId})`}
            />
            <polyline
              points={points}
              fill="none"
              stroke={color}
              strokeWidth="1.3"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : null}
      </svg>
      <div className="spark-scale">
        <span>{Number.isFinite(min) ? min.toFixed(0) : "—"}</span>
        <span>{last !== null && Number.isFinite(last) ? "now" : ""}</span>
        <span>{Number.isFinite(max) ? max.toFixed(0) : "—"}</span>
      </div>
    </div>
  );
}
