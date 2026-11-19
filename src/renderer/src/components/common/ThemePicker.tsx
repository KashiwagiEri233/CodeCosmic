import { Check } from "lucide-react";
import { useRef } from "react";
import { UI_ICON_PROPS } from "../../lib/icons";
import { THEME_OPTIONS, type ThemeId } from "../../lib/theme";

export interface ThemePickerProps {
  selected: ThemeId;
  onSelect: (id: ThemeId) => void;
  labelledBy?: string;
  ariaLabel?: string;
  autoFocusSelected?: boolean;
  className?: string;
}

export function ThemePicker({
  selected,
  onSelect,
  labelledBy,
  ariaLabel,
  autoFocusSelected = false,
  className,
}: ThemePickerProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (idx + 1) % THEME_OPTIONS.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (idx - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = THEME_OPTIONS.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const nextOption = THEME_OPTIONS[nextIdx]!;
    onSelect(nextOption.id);
    buttonRefs.current[nextIdx]?.focus();
  };

  return (
    <div
      className={className ? `theme-grid ${className}` : "theme-grid"}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel ?? "界面配色"}
    >
      {THEME_OPTIONS.map((option, idx) => {
        const isSelected = selected === option.id;
        return (
          <button
            key={option.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            tabIndex={isSelected ? 0 : -1}
            autoFocus={autoFocusSelected && isSelected}
            data-theme={option.id}
            className={`theme-card${isSelected ? " is-selected" : ""}`}
            onClick={() => onSelect(option.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            <span className="theme-preview" aria-hidden="true">
              <span className="theme-preview-side">
                <i />
                <i />
                <i />
              </span>
              <span className="theme-preview-main">
                <i />
                <i />
                <i />
              </span>
            </span>
            <span className="theme-card-name">
              {option.label}
              {isSelected ? <Check {...UI_ICON_PROPS} /> : null}
            </span>
            <span className="theme-card-desc">{option.description}</span>
          </button>
        );
      })}
    </div>
  );
}
