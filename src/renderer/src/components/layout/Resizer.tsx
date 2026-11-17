import { useRef } from "react";

interface ResizerProps {
  onResize: (dx: number) => void;
  ariaLabel: string;
}

/** Vertical drag handle between two panels. */
export function Resizer({ onResize, ariaLabel }: ResizerProps) {
  const lastX = useRef(0);

  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault();
        lastX.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - lastX.current;
        if (dx !== 0) {
          lastX.current = e.clientX;
          onResize(dx);
        }
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("is-resizing");
      }}
      onLostPointerCapture={() => document.body.classList.remove("is-resizing")}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onResize(-16);
        if (e.key === "ArrowRight") onResize(16);
      }}
    />
  );
}
