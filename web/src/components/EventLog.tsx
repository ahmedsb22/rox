import { useMemo, useState } from "react";
import type { AppEvent } from "../lib/types";

type Filter = "all" | "warning" | "critical";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "warning", label: "Warnings" },
  { id: "critical", label: "Critical" },
];

function clockOf(ms: number) {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
}

export function EventLog({ events }: { events: AppEvent[] }) {
  const [filter, setFilter] = useState<Filter>("all");

  const shown = useMemo(() => {
    const filtered =
      filter === "all"
        ? events
        : events.filter(
            (event) =>
              event.severity === filter ||
              (filter === "warning" && event.severity === "critical"),
          );
    return filtered.slice(-80).reverse();
  }, [events, filter]);

  const criticalCount = events.filter((event) => event.severity === "critical").length;

  return (
    <section className="panel events-panel" aria-label="Event log">
      <header className="panel-head">
        <h2>
          Event log
          {criticalCount > 0 ? (
            <span className="critical-count" title="Critical events">
              {criticalCount}
            </span>
          ) : null}
        </h2>
        <div className="segmented" role="tablist" aria-label="Filter events">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={filter === item.id ? "is-active" : ""}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      {shown.length === 0 ? (
        <p className="muted pad">
          No events yet. Arms, mode changes, mission progress and safety alerts
          appear here.
        </p>
      ) : (
        <ol className="event-list">
          {shown.map((event) => (
            <li key={event.id} className={`event event-${event.severity}`}>
              <span className="event-dot" aria-hidden="true" />
              <div className="event-body">
                <div className="event-title">
                  <strong>{event.title}</strong>
                  <time dateTime={new Date(event.at).toISOString()}>
                    {clockOf(event.at)}
                  </time>
                </div>
                {event.detail ? <span>{event.detail}</span> : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
