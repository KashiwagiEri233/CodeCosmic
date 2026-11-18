export type ViewState = {
  fitScale: number;
  height: number;
  scale: number;
  width: number;
  x: number;
  y: number;
};

export const ZOOM_STEP = 1.22;

interface ActiveDomSerializationPatch {
  depth: number;
  elementPrototype: typeof Element.prototype;
}

let activeDomSerializationPatch: ActiveDomSerializationPatch | null = null;

function serializeDomElement(this: Element) {
  return {
    tagName: this.tagName,
    id: this.id || undefined,
    className: typeof this.className === "string" ? this.className : undefined,
  };
}

function installDomSerializationPatch() {
  if (typeof window === "undefined") return () => {};
  const elementPrototype = window.Element?.prototype;
  if (!elementPrototype) return () => {};

  if (activeDomSerializationPatch?.elementPrototype === elementPrototype) {
    activeDomSerializationPatch.depth += 1;
    return () => {
      if (!activeDomSerializationPatch) return;
      activeDomSerializationPatch.depth -= 1;
      if (activeDomSerializationPatch.depth === 0) {
        delete (
          activeDomSerializationPatch.elementPrototype as typeof Element.prototype & {
            toJSON?: typeof serializeDomElement;
          }
        ).toJSON;
        activeDomSerializationPatch = null;
      }
    };
  }

  if ("toJSON" in elementPrototype) return () => {};

  Object.defineProperty(elementPrototype, "toJSON", {
    configurable: true,
    value: serializeDomElement,
  });
  activeDomSerializationPatch = { depth: 1, elementPrototype };

  return () => {
    if (!activeDomSerializationPatch) return;
    activeDomSerializationPatch.depth -= 1;
    if (activeDomSerializationPatch.depth === 0) {
      delete (
        activeDomSerializationPatch.elementPrototype as typeof Element.prototype & {
          toJSON?: typeof serializeDomElement;
        }
      ).toJSON;
      activeDomSerializationPatch = null;
    }
  };
}

export async function withDomNodesSerializingSafely<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const restoreDomSerialization = installDomSerializationPatch();
  try {
    return await operation();
  } finally {
    restoreDomSerialization();
  }
}

export function createHiddenRenderTarget(width: number): HTMLDivElement {
  const renderTarget = document.createElement("div");
  renderTarget.setAttribute("aria-hidden", "true");
  renderTarget.style.position = "absolute";
  renderTarget.style.visibility = "hidden";
  renderTarget.style.pointerEvents = "none";
  renderTarget.style.overflow = "hidden";
  renderTarget.style.left = "0";
  renderTarget.style.top = "0";
  renderTarget.style.zIndex = "-1";
  renderTarget.style.width = `${Math.max(width, 1)}px`;
  document.body.append(renderTarget);
  return renderTarget;
}

export function getSvgDimensions(svgElement: SVGSVGElement): {
  width: number;
  height: number;
} {
  const viewBox = svgElement.viewBox.baseVal;
  if (viewBox && viewBox.width > 0 && viewBox.height > 0) {
    return { width: viewBox.width, height: viewBox.height };
  }
  const attrW = Number.parseFloat(svgElement.getAttribute("width") ?? "");
  const attrH = Number.parseFloat(svgElement.getAttribute("height") ?? "");
  if (Number.isFinite(attrW) && Number.isFinite(attrH) && attrW > 0 && attrH > 0) {
    return { width: attrW, height: attrH };
  }
  const box = svgElement.getBoundingClientRect();
  return {
    width: Math.max(box.width, 320),
    height: Math.max(box.height, 240),
  };
}

export function clampViewState(params: {
  containerWidth: number;
  containerHeight: number;
  contentWidth: number;
  contentHeight: number;
  nextScale: number;
  nextX: number;
  nextY: number;
}) {
  const { containerWidth, containerHeight, contentWidth, contentHeight, nextScale, nextX, nextY } =
    params;
  const scaledWidth = contentWidth * nextScale;
  const scaledHeight = contentHeight * nextScale;
  const horizontalGutter = Math.max(48, Math.min(200, containerWidth * 0.25));
  const verticalGutter = Math.max(48, Math.min(200, containerHeight * 0.25));

  const x =
    scaledWidth <= containerWidth
      ? (containerWidth - scaledWidth) / 2
      : Math.max(
          containerWidth - scaledWidth - horizontalGutter,
          Math.min(horizontalGutter, nextX),
        );

  const y =
    scaledHeight <= containerHeight
      ? (containerHeight - scaledHeight) / 2
      : Math.max(
          containerHeight - scaledHeight - verticalGutter,
          Math.min(verticalGutter, nextY),
        );

  return { x, y };
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.download = filename;
  anchor.href = url;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function exportDiagramSvg(svgElement: SVGSVGElement, filename: string): void {
  const { width, height } = getSvgDimensions(svgElement);
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  for (const property of ["width", "height", "max-width", "transform"]) {
    clone.style.removeProperty(property);
  }
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.ceil(width)));
  clone.setAttribute("height", String(Math.ceil(height)));
  const serialized = new XMLSerializer().serializeToString(clone);
  downloadBlob(new Blob([serialized], { type: "image/svg+xml;charset=utf-8" }), filename);
}

export async function exportDiagramPng(
  svgElement: SVGSVGElement,
  filename: string,
  backgroundColor = "#fbfaf6",
): Promise<void> {
  const { width, height } = getSvgDimensions(svgElement);
  const scale = Math.min(3, 12000 / Math.max(width, 1), 12000 / Math.max(height, 1));
  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  for (const property of ["width", "height", "max-width", "transform"]) {
    clone.style.removeProperty(property);
  }
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.ceil(width * scale)));
  clone.setAttribute("height", String(Math.ceil(height * scale)));
  const svgString = new XMLSerializer().serializeToString(clone);
  const svgUrl = URL.createObjectURL(
    new Blob([svgString], { type: "image/svg+xml;charset=utf-8" }),
  );

  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("无法导出 PNG 图像。"));
      img.src = svgUrl;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建绘图画布。");
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(image, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG 编码失败。"))), "image/png");
    });
    downloadBlob(blob, filename);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
