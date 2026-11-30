/**
 * Price labels with a scannable SKU barcode (Code 128), drawn the same way as
 * receipts: one image exactly 384 px wide (58 mm thermal paper at 203 dpi),
 * so the SunPrint app prints it 1:1. Several labels are stacked in one image
 * with a dashed cut line between them.
 */
import JsBarcode from "jsbarcode";
import { RECEIPT_WIDTH_PX, prefersShareSheet, printArea, setPrintPageStyle } from "./receipt";
import type { StockItem } from "./types";

const WIDTH = RECEIPT_WIDTH_PX;
const PAD = 12;
const CONTENT = WIDTH - PAD * 2;
const LABEL_HEIGHT = 215;
const CUT_GAP = 24;
const SANS = 'Helvetica, Arial, "Noto Sans", sans-serif';
const MONO = 'Menlo, "Courier New", ui-monospace, monospace';

export interface LabelRequest {
  item: StockItem;
  copies: number;
}

function money(value: number): string {
  return `$${(Number.isFinite(value) ? value : 0).toFixed(2)}`;
}

function variantText(item: StockItem): string {
  return [item.size === "Default" || item.size === "One size" ? "" : item.size, item.color]
    .filter(Boolean)
    .join(" · ");
}

/** Cut text to fit `max` px, adding "…" when shortened. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/**
 * Barcode bars on their own canvas: the widest bars (3, 2 or 1 px) that
 * still fit with their quiet zones. 1 px still scans at 203 dpi.
 */
function barcodeCanvas(sku: string): HTMLCanvasElement {
  for (const width of [3, 2, 1]) {
    const canvas = document.createElement("canvas");
    JsBarcode(canvas, sku, {
      format: "CODE128",
      width,
      height: 80,
      margin: 0,
      displayValue: false,
      background: "#ffffff",
      lineColor: "#000000",
    });
    // Scanners need a blank "quiet zone" of 10 bar widths on each side.
    if (canvas.width + 20 * width <= WIDTH || width === 1) return canvas;
  }
  throw new Error("Could not draw the barcode");
}

function drawLabel(ctx: CanvasRenderingContext2D, item: StockItem, top: number) {
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";

  // Name (bold) and size / colour.
  ctx.textAlign = "left";
  ctx.font = `bold 28px ${SANS}`;
  ctx.fillText(fit(ctx, item.name, CONTENT), PAD, top + 8);
  ctx.font = `bold 24px ${SANS}`;
  const variant = variantText(item);
  if (variant) ctx.fillText(fit(ctx, variant, CONTENT - 150), PAD, top + 44);

  // Price, right-aligned on the variant line.
  ctx.textAlign = "right";
  ctx.font = `bold 40px ${SANS}`;
  ctx.fillText(money(item.price), WIDTH - PAD, top + 38);

  // Barcode, centred.
  const bars = barcodeCanvas(item.sku);
  const barsTop = top + 92;
  ctx.drawImage(bars, Math.round((WIDTH - bars.width) / 2), barsTop);

  // SKU in readable text under the bars.
  ctx.textAlign = "center";
  ctx.font = `bold 24px ${MONO}`;
  ctx.fillText(fit(ctx, item.sku, CONTENT), WIDTH / 2, barsTop + bars.height + 8);
}

/** All labels stacked in one 384 px wide image. */
export function labelsCanvas(requests: LabelRequest[]): HTMLCanvasElement {
  if (typeof document === "undefined") throw new Error("Labels are drawn in the browser");
  const items = requests.flatMap(({ item, copies }) =>
    Array.from({ length: Math.max(Math.floor(copies), 0) }, () => item),
  );
  if (!items.length) throw new Error("Choose at least one label");
  if (items.length > 200) throw new Error("Print at most 200 labels at a time");

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = items.length * LABEL_HEIGHT + (items.length - 1) * CUT_GAP;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create the label image");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  items.forEach((item, index) => {
    const top = index * (LABEL_HEIGHT + CUT_GAP);
    drawLabel(ctx, item, top);
    if (index < items.length - 1) {
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(0, top + LABEL_HEIGHT + CUT_GAP / 2);
      ctx.lineTo(WIDTH, top + LABEL_HEIGHT + CUT_GAP / 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  });
  return canvas;
}

export function labelsDataUrl(requests: LabelRequest[]): string {
  return labelsCanvas(requests).toDataURL("image/png");
}

/** PNG file built synchronously so the share sheet opens inside the tap (Safari). */
function labelsFile(requests: LabelRequest[]): File {
  const dataUrl = labelsDataUrl(requests);
  const binary = atob(dataUrl.split(",")[1] ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], `labels-${Date.now()}.png`, { type: "image/png" });
}

function printLabels(requests: LabelRequest[]) {
  const canvas = labelsCanvas(requests);
  const area = printArea("receipt-image");
  area.innerHTML = `<img alt="Price labels" src="${canvas.toDataURL("image/png")}" />`;
  const heightMm = Math.ceil((canvas.height / WIDTH) * 58) + 4;
  setPrintPageStyle(`@page { size: 58mm ${heightMm}mm; margin: 0; }`);
  window.print();
}

/**
 * Phones: share the image to the SunPrint app. Computers: browser print
 * dialog on 58 mm paper.
 */
export async function printOrShareLabels(
  requests: LabelRequest[],
): Promise<"printed" | "shared" | "cancelled"> {
  if (prefersShareSheet()) {
    const file = labelsFile(requests);
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return "shared";
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
        throw error;
      }
    }
  }
  printLabels(requests);
  return "printed";
}
