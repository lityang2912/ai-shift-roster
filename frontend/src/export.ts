// PNG export utility: renders a DOM node to a downloadable PNG via
// html2canvas (Yicheng's bundled copy). Exported rosters are sanitized
// beforehand (no private reasons / owner-only warnings) by their callers.

import html2canvas from "html2canvas-pro";

export async function exportNodeToPng(node: HTMLElement, filename: string): Promise<void> {
  const canvas = await html2canvas(node, {
    backgroundColor: "#f1f5f9",
    scale: 2,
    logging: false,
  });
  const link = document.createElement("a");
  link.download = filename;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

export function whatsappShareUrl(text: string): string {
  // Opens WhatsApp share with prefilled text; nothing is sent automatically.
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
