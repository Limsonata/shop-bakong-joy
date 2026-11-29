/**
 * Receipt helpers for the back office: thermal-style sale receipts and the
 * end-of-day (Z) cash report.
 *
 * Sale receipts are drawn onto a canvas exactly 384 px wide, the printable
 * width of a 58 mm thermal printer (203 dpi). The printer app then prints the
 * image 1:1, so nothing gets scaled down. The same image is used for the
 * on-screen preview, the share sheet (to send it to the SunPrint app) and the
 * browser print fallback.
 */
import { currentShopSettings, formatRiel } from "../shopSettings";
import type { Sale } from "./types";

const SHOP_NAME = "BillieGrace Closet";
const RECEIPT_FOOTER = "Thanks for shopping with us! Exchanges within 7 days with this receipt.";
const PRINT_AREA_ID = "receipt-print-area";

function money(value: number): string {
  return `$${(Number.isFinite(value) ? value : 0).toFixed(2)}`;
}

/** Riel equivalent for a total line, or "" when the shop has KHR switched off. */
function riel(value: number): string {
  const rate = currentShopSettings().khrRate;
  return rate > 0 ? formatRiel(value, rate) : "";
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function printArea(className: string): HTMLElement {
  if (typeof window === "undefined") throw new Error("Printing is only available in the browser");
  let area = document.getElementById(PRINT_AREA_ID);
  if (!area) {
    area = document.createElement("div");
    area.id = PRINT_AREA_ID;
    document.body.appendChild(area);
  }
  area.className = className;
  return area;
}

function setPrintPageStyle(css: string): void {
  let pageStyle = document.getElementById("receipt-page-size") as HTMLStyleElement | null;
  if (!pageStyle) {
    pageStyle = document.createElement("style");
    pageStyle.id = "receipt-page-size";
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = css;
}

/**
 * Print from a hidden element inside the current page instead of a pop-up.
 * `@media print` in styles.css removes the app from layout and shows only
 * this element. Chrome ignores `@page { size: 80mm auto }`, so the exact paper
 * height is measured here and written as two explicit lengths.
 */
function printHtml(html: string): void {
  const area = printArea("receipt-paper");
  area.innerHTML = html;

  const measure = document.createElement("div");
  measure.className = "receipt-paper";
  measure.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden";
  measure.innerHTML = html;
  document.body.appendChild(measure);
  const heightMm = Math.max(
    40,
    Math.ceil((measure.getBoundingClientRect().height * 25.4) / 96) + 2,
  );
  measure.remove();

  setPrintPageStyle(`@page { size: 80mm ${heightMm}mm; margin: 0; }`);
  window.print();
}

/** Optional till details that are not stored on the sale itself. */
export interface ReceiptExtras {
  /** Cash the customer handed over, when more than the amount paid. */
  cashGiven?: number;
}

/** Calendar date of the sale. `soldAt` has no time, so it is read as a local date. */
function receiptDate(sale: Sale): Date {
  const [year, month, day] = sale.soldAt.split("-").map(Number);
  return year && month && day ? new Date(year, month - 1, day) : new Date(sale.createdAt);
}

/** Time the sale was entered, when that happened on the sale date; otherwise "". */
function receiptTime(sale: Sale): string {
  const date = receiptDate(sale);
  const created = new Date(sale.createdAt);
  const sameDay =
    !Number.isNaN(created.getTime()) &&
    created.getFullYear() === date.getFullYear() &&
    created.getMonth() === date.getMonth() &&
    created.getDate() === date.getDate();
  return sameDay ? created.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
}

function receiptDateLine(sale: Sale): string {
  const time = receiptTime(sale);
  return `${receiptDate(sale).toLocaleDateString()}${time ? ` ${time}` : ""}`;
}

function changeDue(sale: Sale, extras: ReceiptExtras): number {
  return extras.cashGiven && extras.cashGiven > sale.paid ? extras.cashGiven - sale.paid : 0;
}

// ─── 384 px receipt image ────────────────────────────────────────────────

/** Printable width of a 58 mm thermal printer at 203 dpi. */
export const RECEIPT_WIDTH_PX = 384;
const PAD = 14;
const RIGHT = RECEIPT_WIDTH_PX - PAD;
const CONTENT = RECEIPT_WIDTH_PX - PAD * 2;

const MONO = 'Menlo, "Courier New", ui-monospace, monospace';
const SERIF = 'Georgia, "Times New Roman", serif';
/** Thermal heads print thin strokes faintly, so all text is bold and pure black. */
const FONT = {
  body: `bold 20px ${MONO}`,
  small: `bold 17px ${MONO}`,
  head: `bold 18px ${MONO}`,
  brand: `bold 47px ${SERIF}`,
  monogram: `bold 33px ${SERIF}`,
  totalLabel: `bold 35px ${SERIF}`,
  totalValue: `bold 31px ${MONO}`,
};

/** Code 39 patterns: 9 elements (bar, space, bar...), 1 = wide. */
const CODE39: Record<string, string> = {
  "0": "000110100", "1": "100100001", "2": "001100001", "3": "101100000",
  "4": "000110001", "5": "100110000", "6": "001110000", "7": "000100101",
  "8": "100100100", "9": "001100100", A: "100001001", B: "001001001",
  C: "101001000", D: "000011001", E: "100011000", F: "001011000",
  G: "000001101", H: "100001100", I: "001001100", J: "000011100",
  K: "100000011", L: "001000011", M: "101000010", N: "000010011",
  O: "100010010", P: "001010010", Q: "000000111", R: "100000110",
  S: "001000110", T: "000010110", U: "110000001", V: "011000001",
  W: "111000000", X: "010010001", Y: "110010000", Z: "011010000",
  "-": "010000101", ".": "110000100", " ": "011000100", "*": "010010100",
}; // prettier-ignore

/** Code 39 bar widths in modules, or null when the text can't be encoded. */
function code39Modules(text: string): number[] | null {
  const value = text.toUpperCase();
  if (!value || [...value].some((ch) => ch === "*" || !CODE39[ch])) return null;
  const widths: number[] = [];
  for (const ch of `*${value}*`) {
    for (const bit of CODE39[ch]) widths.push(bit === "1" ? 3 : 1);
    widths.push(1); // gap between characters (a space)
  }
  widths.pop();
  return widths;
}

/** Split text into lines that fit `maxWidth` with the current canvas font. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    // A single word wider than the column: break it by characters.
    while (ctx.measureText(line).width > maxWidth && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/**
 * Lay out (and, when `draw` is true, paint) the receipt. Returns the height
 * used, so the same function sizes the canvas and then draws on it.
 */
function layoutReceipt(
  ctx: CanvasRenderingContext2D,
  sale: Sale,
  extras: ReceiptExtras,
  draw: boolean,
): number {
  let y = 18;
  ctx.fillStyle = "#000";
  ctx.textBaseline = "alphabetic";

  const text = (value: string, x: number, align: CanvasTextAlign, font: string) => {
    ctx.font = font;
    ctx.textAlign = align;
    if (draw) ctx.fillText(value, x, y);
  };
  const center = (value: string, font: string, lineHeight: number) => {
    y += lineHeight;
    text(value, RECEIPT_WIDTH_PX / 2, "center", font);
  };
  const row = (left: string, right: string, font = FONT.body, lineHeight = 26) => {
    y += lineHeight;
    text(left, PAD, "left", font);
    text(right, RIGHT, "right", font);
  };
  const dashed = (gapBefore = 14, gapAfter = 4) => {
    y += gapBefore;
    if (draw) {
      for (let x = PAD; x < RIGHT; x += 10) ctx.fillRect(x, y, 6, 2);
    }
    y += gapAfter;
  };

  // Monogram + brand
  const r = 34;
  if (draw) {
    ctx.beginPath();
    ctx.arc(RECEIPT_WIDTH_PX / 2, y + r, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = FONT.monogram;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("BG", RECEIPT_WIDTH_PX / 2, y + r + 2);
    ctx.fillStyle = "#000";
    ctx.textBaseline = "alphabetic";
  }
  y += r * 2;
  center("BillieGrace", FONT.brand, 52);
  center("C L O S E T", FONT.head, 26);
  center("SALES RECEIPT", FONT.small, 24);

  if (sale.status === "cancelled") {
    y += 14;
    if (draw) ctx.fillRect(PAD, y, CONTENT, 34);
    y += 24;
    ctx.fillStyle = "#fff";
    text("CANCELLED · REFUNDED", RECEIPT_WIDTH_PX / 2, "center", FONT.body);
    ctx.fillStyle = "#000";
    y += 10;
  }

  // Receipt details
  y += 12;
  const time = receiptTime(sale);
  row(
    `NO: ${sale.code}`,
    receiptDate(sale).toLocaleDateString("en-GB").toUpperCase(),
    FONT.small,
    24,
  );
  row(sale.channel.toUpperCase(), time.toUpperCase(), FONT.small, 22);
  if (sale.customerName) {
    ctx.font = FONT.small;
    for (const line of wrap(ctx, `CUSTOMER: ${sale.customerName}`, CONTENT))
      row(line, "", FONT.small, 22);
  }
  if (sale.deliveryMethod && sale.deliveryMethod !== "Pickup") {
    ctx.font = FONT.small;
    const delivery = [sale.deliveryMethod, sale.city].filter(Boolean).join(", ");
    for (const line of wrap(ctx, `DELIVERY: ${delivery}`, CONTENT)) row(line, "", FONT.small, 22);
  }

  // Item table
  dashed();
  const qtyX = PAD;
  const itemX = PAD + 46;
  y += 22;
  text("QTY", qtyX, "left", FONT.head);
  text("ITEM", itemX, "left", FONT.head);
  text("AMOUNT", RIGHT, "right", FONT.head);
  dashed(12, 2);

  for (const item of sale.items) {
    const amount = money(item.qty * item.unitPrice);
    ctx.font = FONT.body;
    const amountWidth = ctx.measureText(amount).width;
    const nameLines = wrap(ctx, item.name.toUpperCase(), RIGHT - itemX - amountWidth - 10);
    y += 30;
    text(String(item.qty), qtyX, "left", FONT.body);
    text(nameLines[0], itemX, "left", FONT.body);
    text(amount, RIGHT, "right", FONT.body);
    for (const line of nameLines.slice(1)) {
      y += 24;
      text(line, itemX, "left", FONT.body);
    }
    const details = [
      item.size,
      item.color,
      item.qty > 1 ? `${item.qty} x ${money(item.unitPrice)}` : "",
      item.returnedQty ? `${item.returnedQty} RETURNED` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    if (details) {
      ctx.font = FONT.small;
      for (const line of wrap(ctx, details.toUpperCase(), RIGHT - itemX)) {
        y += 22;
        text(line, itemX, "left", FONT.small);
      }
    }
  }
  dashed(16, 4);

  // Totals
  if (sale.discount > 0 || sale.deliveryFee > 0) {
    row("SUBTOTAL", money(sale.subtotal), FONT.small, 24);
    if (sale.discount > 0) row("DISCOUNT", `-${money(sale.discount)}`, FONT.small, 24);
    if (sale.deliveryFee > 0) row("DELIVERY", money(sale.deliveryFee), FONT.small, 24);
    y += 6;
  }
  y += 40;
  text("Total", PAD, "left", FONT.totalLabel);
  text(money(sale.total), RIGHT, "right", FONT.totalValue);
  const totalKhr = riel(sale.total);
  if (totalKhr) row("", totalKhr, FONT.body, 26);

  y += 6;
  const change = changeDue(sale, extras);
  const balance = Math.max(sale.total - sale.paid, 0);
  row(`PAID (${sale.paymentMethod.toUpperCase()})`, money(sale.paid), FONT.small, 24);
  if (change > 0) {
    row("CASH", money(extras.cashGiven ?? 0), FONT.small, 24);
    row("CHANGE", money(change), FONT.body, 26);
    const changeKhr = riel(change);
    if (changeKhr) row("", changeKhr, FONT.small, 22);
  }
  if (balance > 0) {
    row("BALANCE DUE", money(balance), FONT.body, 28);
    const balanceKhr = riel(balance);
    if (balanceKhr) row("", balanceKhr, FONT.small, 22);
  }
  const rate = currentShopSettings().khrRate;
  if (rate > 0) row("RATE", `$1 = ៛${rate.toLocaleString("en-US")}`, FONT.small, 24);
  dashed(16, 6);

  // Footer
  ctx.font = FONT.body;
  for (const line of wrap(ctx, RECEIPT_FOOTER.toUpperCase(), CONTENT - 10)) {
    center(line, FONT.body, 26);
  }

  // Barcode of the receipt number
  const modules = code39Modules(sale.code);
  if (modules) {
    const total = modules.reduce((sum, w) => sum + w, 0);
    const unit = Math.floor(CONTENT / total);
    if (unit >= 1) {
      y += 22;
      const barHeight = 64;
      let x = Math.round((RECEIPT_WIDTH_PX - total * unit) / 2);
      if (draw) {
        modules.forEach((w, index) => {
          if (index % 2 === 0) ctx.fillRect(x, y, w * unit, barHeight);
          x += w * unit;
        });
      }
      y += barHeight;
      center(sale.code, FONT.small, 22);
    }
  }

  return y + 36;
}

/** Draw the sale receipt on a 384 px wide canvas (black on white). */
export function saleReceiptCanvas(sale: Sale, extras: ReceiptExtras = {}): HTMLCanvasElement {
  if (typeof document === "undefined") throw new Error("Receipts are drawn in the browser");
  const canvas = document.createElement("canvas");
  canvas.width = RECEIPT_WIDTH_PX;
  canvas.height = 10;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create the receipt image");
  const height = Math.ceil(layoutReceipt(ctx, sale, extras, false));

  canvas.height = height; // resizing clears the canvas and its state
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  layoutReceipt(ctx, sale, extras, true);
  return canvas;
}

/** PNG data URL of the receipt, for the on-screen preview. */
export function saleReceiptDataUrl(sale: Sale, extras: ReceiptExtras = {}): string {
  return saleReceiptCanvas(sale, extras).toDataURL("image/png");
}

/**
 * Build the PNG file synchronously (data URL → bytes), so `navigator.share`
 * still runs inside the tap that triggered it; Safari rejects shares that
 * start after an async gap.
 */
function saleReceiptFile(sale: Sale, extras: ReceiptExtras): File {
  const dataUrl = saleReceiptDataUrl(sale, extras);
  const binary = atob(dataUrl.split(",")[1] ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], `receipt-${sale.code}.png`, { type: "image/png" });
}

/** Thermal receipt for a sale via the browser print dialog (58 mm paper). */
export function printSaleReceipt(sale: Sale, extras: ReceiptExtras = {}): void {
  const canvas = saleReceiptCanvas(sale, extras);
  const area = printArea("receipt-image");
  area.innerHTML = `<img alt="${esc(`Receipt ${sale.code}`)}" src="${canvas.toDataURL("image/png")}" />`;
  // 384 px at 203 dpi = 48 mm printed width, centred on 58 mm paper.
  const heightMm = Math.ceil((canvas.height / RECEIPT_WIDTH_PX) * 48) + 4;
  setPrintPageStyle(`@page { size: 58mm ${heightMm}mm; margin: 0; }`);
  window.print();
}

/** Plain-text receipt for Telegram / Messenger / SMS. */
export function saleReceiptText(sale: Sale, extras: ReceiptExtras = {}): string {
  const change = changeDue(sale, extras);
  const balance = Math.max(sale.total - sale.paid, 0);
  const withRiel = (value: number) => {
    const khr = riel(value);
    return khr ? `${money(value)} (${khr})` : money(value);
  };
  const lines = [
    SHOP_NAME,
    `Receipt ${sale.code} · ${receiptDateLine(sale)}`,
    sale.status === "cancelled" ? "*** CANCELLED — REFUNDED ***" : "",
    "",
    ...sale.items.map((item) => {
      const variant = [item.size, item.color].filter(Boolean).join(" ");
      return `${item.qty} × ${item.name}${variant ? ` (${variant})` : ""} — ${money(item.qty * item.unitPrice)}`;
    }),
    "",
    sale.discount > 0 ? `Discount: −${money(sale.discount)}` : "",
    sale.deliveryFee > 0 ? `Delivery: ${money(sale.deliveryFee)}` : "",
    `Total: ${withRiel(sale.total)}`,
    `Paid (${sale.paymentMethod}): ${withRiel(sale.paid)}`,
    change > 0 ? `Change: ${withRiel(change)}` : "",
    balance > 0 ? `Balance due: ${withRiel(balance)}` : "",
    "",
    RECEIPT_FOOTER,
  ];
  return lines
    .filter((line, index, all) => line !== "" || (all[index - 1] ?? "") !== "")
    .join("\n")
    .trim();
}

/**
 * Open the phone's share sheet with the 384 px receipt image, so it goes
 * straight into the SunPrint app (or Save Image / Telegram). Falls back to
 * sharing or copying the text.
 */
export async function shareSaleReceipt(
  sale: Sale,
  extras: ReceiptExtras = {},
): Promise<"shared" | "copied" | "cancelled"> {
  if (typeof navigator === "undefined") throw new Error("Sharing is only available in the browser");
  let file: File | null = null;
  try {
    file = saleReceiptFile(sale, extras);
  } catch {
    // Image generation is best-effort; fall through to text sharing.
  }
  if (file && typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
    try {
      // Files only: adding a title/text makes some apps receive two items.
      await navigator.share({ files: [file] });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  const text = saleReceiptText(sale, extras);
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: `${SHOP_NAME} receipt ${sale.code}`, text });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return "copied";
  }
  throw new Error("This browser cannot share or copy the receipt");
}

/** Add-to-Home-Screen apps run standalone, where window.print() does nothing. */
export function isStandaloneWebApp(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    window.matchMedia?.("(display-mode: minimal-ui)").matches === true ||
    window.matchMedia?.("(display-mode: fullscreen)").matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * Phones and tablets: the Bluetooth printer is only reachable through its
 * own app, so open the share sheet with the receipt image. Computers: use
 * the browser print dialog.
 */
function prefersShareSheet(): boolean {
  if (typeof window === "undefined" || typeof navigator.share !== "function") return false;
  return isStandaloneWebApp() || window.matchMedia?.("(pointer: coarse)").matches === true;
}

export async function printOrShareSaleReceipt(
  sale: Sale,
  extras: ReceiptExtras = {},
): Promise<"printed" | "shared" | "copied" | "cancelled"> {
  if (prefersShareSheet()) return shareSaleReceipt(sale, extras);
  printSaleReceipt(sale, extras);
  return "printed";
}

export interface EndOfDayReport {
  date: string;
  /** Confirmed sales that happened on the date. */
  salesCount: number;
  billed: number;
  /** Collected amounts grouped by payment method (sales + balance payments). */
  collectedByMethod: Array<{ method: string; amount: number }>;
  refunds: number;
  openingFloat: number;
  cashIn: number;
  cashOut: number;
  expectedCash: number;
  countedCash: number | null;
}

/** End-of-day (Z) report with the cash drawer reconciliation. */
export function printEndOfDayReport(report: EndOfDayReport): void {
  const difference =
    report.countedCash === null
      ? null
      : Math.round((report.countedCash - report.expectedCash) * 100) / 100;

  const methods = report.collectedByMethod
    .map(
      ({ method, amount }) => `<tr><td>${esc(method)}</td><td class="r">${money(amount)}</td></tr>`,
    )
    .join("");

  printHtml(`
    <h1>${esc(SHOP_NAME)}</h1>
    <p class="center muted">End-of-day report</p>
    <p class="center muted">${esc(report.date)} · printed ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
    <hr />
    <table>
      <tr><td>Sales</td><td class="r">${report.salesCount}</td></tr>
      <tr><td>Billed</td><td class="r">${money(report.billed)}</td></tr>
      ${report.refunds > 0 ? `<tr><td>Refunds</td><td class="r">−${money(report.refunds)}</td></tr>` : ""}
    </table>
    <hr />
    <p class="muted">Collected by method</p>
    <table>${methods}</table>
    <hr />
    <table>
      <tr><td>Opening float</td><td class="r">${money(report.openingFloat)}</td></tr>
      <tr><td>Cash in</td><td class="r">+${money(report.cashIn)}</td></tr>
      <tr><td>Cash out</td><td class="r">−${money(report.cashOut)}</td></tr>
      <tr><td class="total">Expected in drawer</td><td class="r total">${money(report.expectedCash)}</td></tr>
      ${report.countedCash !== null ? `<tr><td>Counted</td><td class="r">${money(report.countedCash)}</td></tr>` : ""}
      ${difference !== null ? `<tr><td class="total">${difference === 0 ? "Difference" : difference > 0 ? "Over" : "Short"}</td><td class="r total">${money(Math.abs(difference))}${difference === 0 ? " — exact" : ""}</td></tr>` : ""}
    </table>
    <hr />
    <p class="center muted">Sign: ______________________</p>
  `);
}
