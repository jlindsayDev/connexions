import { type CSSResult, unsafeCSS } from "lit";
import sharedCss from "./shared.css?inline";

/**
 * Converts a Vite `?inline` CSS string into a Lit Constructable Stylesheet
 * shared across all Shadow DOM instances with zero runtime duplication.
 */
export const cssSheet = (rawCss: string): CSSResult => unsafeCSS(rawCss);

export const sharedStyles: CSSResult = cssSheet(sharedCss);
