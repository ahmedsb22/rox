import { useEffect, useRef, useState } from "react";

export interface ConfirmSpec {
  title: string;
  body: string;
  confirmLabel: string;
  tone: "primary" | "danger";
  typeToConfirm?: string;
  onConfirm: () => void;
}

interface ConfirmDialogProps {
  spec: ConfirmSpec | null;
  onCancel: () => void;
  onConfirm: (spec: ConfirmSpec) => void;
}

export function ConfirmDialog({ spec, onCancel, onConfirm }: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setTyped("");
    if (!spec) return;
    const timer = window.setTimeout(() => {
      if (spec.typeToConfirm) inputRef.current?.focus();
      else confirmRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [spec]);

  useEffect(() => {
    if (!spec) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [spec, onCancel]);

  if (!spec) return null;
  const blocked =
    Boolean(spec.typeToConfirm) &&
    typed.trim().toUpperCase() !== spec.typeToConfirm;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        className="modal confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
      >
        <p className={`eyebrow ${spec.tone === "danger" ? "eyebrow-danger" : ""}`}>
          {spec.tone === "danger" ? "Hazardous action" : "Confirm action"}
        </p>
        <h2 id="confirm-title">{spec.title}</h2>
        <p id="confirm-body" className="modal-body">
          {spec.body}
        </p>
        {spec.typeToConfirm ? (
          <label className="field">
            <span>
              Type <code>{spec.typeToConfirm}</code> to continue
            </span>
            <input
              ref={inputRef}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-label={`Type ${spec.typeToConfirm} to confirm`}
            />
          </label>
        ) : null}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={`btn ${spec.tone === "danger" ? "btn-danger" : "btn-primary"}`}
            disabled={blocked}
            onClick={() => onConfirm(spec)}
          >
            {spec.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
