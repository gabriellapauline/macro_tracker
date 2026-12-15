import { getDocumentProxy } from "unpdf";
import type { TextItem } from "../src/known-sources/types.ts";

/**
 * Every non-blank piece of text in a PDF with its position. The PDF is untrusted: this only reads text
 * (unpdf's bundled pdf.js, which runs no scripts), and the parsers check what they get.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<TextItem[]> {
  const pdf = await getDocumentProxy(bytes);
  const items: TextItem[] = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    const content = await (await pdf.getPage(page)).getTextContent();
    for (const item of content.items) {
      if (!("str" in item) || item.str.trim() === "") continue;
      items.push({ page, x: Math.round(item.transform[4]), y: Math.round(item.transform[5]), str: item.str.trim() });
    }
  }
  return items;
}
