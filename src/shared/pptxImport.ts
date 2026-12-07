/** Result of a PowerPoint / Google Slides / Canva import as the control window receives it over IPC. */
export interface PptxSlideResult {
  slideNumber: number;
  /** Base64 data URI of the rendered slide (self-contained, survives saves). */
  imageData: string;
  width: number;
  height: number;
  format: 'png';
}

export interface PptxImportResult {
  warnings?: string[];
  success: boolean;
  slides?: PptxSlideResult[];
  error?: string;
  presentationName: string;
}
