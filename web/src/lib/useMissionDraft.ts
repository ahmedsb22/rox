/**
 * Mission editing model.
 *
 * The draft is validated locally on every keystroke (so problems appear
 * immediately), autosaved with a debounce (so a crash never loses work), and
 * reconciled with server-normalized missions without clobbering a live edit.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { validateMission } from "@shared/mission.js";
import { store } from "./store";
import type { HomePoint, Mission, Verdict, Waypoint } from "./types";

const AUTOSAVE_MS = 800;

function newWaypoint(
  mission: Mission,
  lat: number,
  lon: number,
  altRel?: number,
): Waypoint {
  return {
    id: `wp-${Math.random().toString(36).slice(2, 10)}`,
    seq: mission.waypoints.length,
    lat,
    lon,
    altRel: altRel ?? mission.defaults.altRel,
    speed: mission.defaults.speed,
    hold: 0,
    action: "WAYPOINT",
  };
}

export interface MissionDraftApi {
  draft: Mission | null;
  verdict: Verdict | null;
  dirty: boolean;
  savedAt: number | null;
  update: (next: Mission) => void;
  addWaypoint: (lat: number, lon: number, altRel?: number) => void;
  removeWaypoint: (id: string) => void;
  patchWaypoint: (id: string, patch: Partial<Waypoint>) => void;
  clearWaypoints: () => void;
}

export function useMissionDraft(
  remote: Mission | null,
  home: HomePoint | null,
): MissionDraftApi {
  const [draft, setDraft] = useState<Mission | null>(remote);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const dirtyRef = useRef(false);
  const draftRef = useRef<Mission | null>(remote);
  const remoteMeta = useRef<{ id: string | null; version: number }>({
    id: null,
    version: -1,
  });

  draftRef.current = draft;

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setDirty(true);
  }, []);

  useEffect(() => {
    if (!remote) return;
    if (
      remoteMeta.current.id === remote.id &&
      remoteMeta.current.version === remote.version
    ) {
      return;
    }
    remoteMeta.current = { id: remote.id, version: remote.version };
    if (!dirtyRef.current) {
      setDraft(remote);
      draftRef.current = remote;
    }
  }, [remote]);

  // Debounced autosave; cleared and restarted on every edit.
  useEffect(() => {
    if (!draft || !dirty) return;
    const timer = window.setTimeout(() => {
      store.saveMission(draft);
      dirtyRef.current = false;
      setDirty(false);
      setSavedAt(Date.now());
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, dirty]);

  // Flush the last edit when the dashboard unmounts.
  useEffect(() => {
    return () => {
      if (dirtyRef.current && draftRef.current) {
        store.saveMission(draftRef.current);
      }
    };
  }, []);

  const verdict = useMemo(() => {
    if (!draft) return null;
    return validateMission(draft, {
      home: draft.home ?? home,
    }) as Verdict;
  }, [draft, home]);

  const update = useCallback(
    (next: Mission) => {
      setDraft(next);
      markDirty();
    },
    [markDirty],
  );

  const addWaypoint = useCallback(
    (lat: number, lon: number, altRel?: number) => {
      setDraft((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          waypoints: [...previous.waypoints, newWaypoint(previous, lat, lon, altRel)],
        };
      });
      markDirty();
    },
    [markDirty],
  );

  const removeWaypoint = useCallback(
    (id: string) => {
      setDraft((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          waypoints: previous.waypoints
            .filter((waypoint) => waypoint.id !== id)
            .map((waypoint, index) => ({ ...waypoint, seq: index })),
        };
      });
      markDirty();
    },
    [markDirty],
  );

  const patchWaypoint = useCallback(
    (id: string, patch: Partial<Waypoint>) => {
      setDraft((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          waypoints: previous.waypoints.map((waypoint) =>
            waypoint.id === id ? { ...waypoint, ...patch } : waypoint,
          ),
        };
      });
      markDirty();
    },
    [markDirty],
  );

  const clearWaypoints = useCallback(() => {
    setDraft((previous) =>
      previous ? { ...previous, waypoints: [] } : previous,
    );
    markDirty();
  }, [markDirty]);

  return {
    draft,
    verdict,
    dirty,
    savedAt,
    update,
    addWaypoint,
    removeWaypoint,
    patchWaypoint,
    clearWaypoints,
  };
}
