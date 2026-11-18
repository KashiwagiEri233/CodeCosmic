import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from "lucide-react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { useApp } from "../../store/app";

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  error: AlertCircle,
};

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);

  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div key={t.id} className={`toast is-${t.kind}`}>
            <Icon {...UI_ICON_PROPS} className="toast-icon" />
            <div className="toast-body">
              <div className="toast-title">{t.title}</div>
              {t.detail && <div className="toast-detail">{t.detail}</div>}
              {t.action && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    t.action?.run();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button type="button" className="icon-button is-small" aria-label="关闭通知" onClick={() => dismiss(t.id)}>
              <X {...UI_ICON_PROPS} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
