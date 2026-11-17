import { useEffect, useRef } from "react";
import { useApp } from "../../store/app";

export function ConfirmDialog() {
  const request = useApp((s) => s.confirmRequest);
  const resolve = useApp((s) => s.resolveConfirm);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (request && !dialog.open) dialog.showModal();
    if (!request && dialog.open) dialog.close();
  }, [request]);

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog"
      aria-labelledby="confirm-title"
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        if (useApp.getState().confirmRequest) resolve("cancel");
      }}
    >
      {request && (
        <form method="dialog" onSubmit={(e) => e.preventDefault()}>
          <h2 id="confirm-title" className="dialog-title">
            {request.title}
          </h2>
          <p className="dialog-message">{request.message}</p>
          <div className="dialog-actions">
            {request.buttons.map((b) => (
              <button
                key={b.id}
                type="button"
                autoFocus={b.variant === "primary"}
                className={`button ${b.variant === "primary" ? "is-primary" : b.variant === "danger" ? "is-danger-ghost" : ""}`}
                onClick={() => resolve(b.id)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </form>
      )}
    </dialog>
  );
}
