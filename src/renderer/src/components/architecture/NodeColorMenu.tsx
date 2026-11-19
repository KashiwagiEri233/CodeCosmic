import { Check, RotateCcw, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { NODE_COLOR_OPTIONS } from "./node-colors";

export interface NodeColorMenuProps {
  /** Name of the block the palette applies to. */
  label: string;
  /** Viewport coordinates of the right-click. */
  position: { x: number; y: number };
  /** Currently applied palette id, if any. */
  value: string | null;
  onPick: (colorId: string | null) => void;
  onClose: () => void;
}

const MENU_WIDTH = 236;
const MENU_HEIGHT = 192;
const VIEWPORT_GAP = 8;

/** Right-click palette for a single architecture block: 16 fixed colours plus a reset. */
export function NodeColorMenu({ label, position, value, onPick, onClose }: NodeColorMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof globalThis.Node && menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const left = Math.max(
    VIEWPORT_GAP,
    Math.min(position.x, viewportWidth - MENU_WIDTH - VIEWPORT_GAP),
  );
  const top = Math.max(
    VIEWPORT_GAP,
    Math.min(position.y, viewportHeight - MENU_HEIGHT - VIEWPORT_GAP),
  );

  return (
    <div
      ref={menuRef}
      className="node-color-menu"
      style={{ left, top, width: MENU_WIDTH }}
      role="menu"
      aria-label="模块配色"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="node-color-menu-header">
        <span className="node-color-menu-title">模块配色</span>
        <button
          type="button"
          className="icon-button is-tiny"
          aria-label="关闭配色面板"
          title="关闭"
          onClick={onClose}
        >
          <X {...UI_ICON_PROPS} />
        </button>
      </div>
      <div className="node-color-menu-subtitle" title={label}>
        {label}
      </div>
      <div className="node-color-grid" role="group" aria-label="固定配色">
        {NODE_COLOR_OPTIONS.map((option) => {
          const active = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              aria-label={option.label}
              title={option.label}
              className={`node-color-swatch${active ? " is-active" : ""}`}
              style={{ background: option.fill, borderColor: option.stroke, color: option.ink }}
              onClick={() => onPick(option.id)}
            >
              {active ? <Check size={12} strokeWidth={2.4} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      <div className="node-color-menu-footer">
        <button
          type="button"
          className="node-color-reset"
          disabled={!value}
          onClick={() => onPick(null)}
        >
          <RotateCcw size={12} strokeWidth={2} aria-hidden="true" /> 恢复默认颜色
        </button>
      </div>
    </div>
  );
}
