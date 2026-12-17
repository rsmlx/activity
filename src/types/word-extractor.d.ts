declare module 'word-extractor' {
  export interface WordExtractorGetOptions {
    filterUnicode?: boolean;
  }

  export interface WordExtractorHeaderOptions extends WordExtractorGetOptions {
    includeFooters?: boolean;
  }

  export interface WordExtractorTextboxOptions extends WordExtractorGetOptions {
    includeHeadersAndFooters?: boolean;
    includeBody?: boolean;
  }

  export interface WordDocument {
    getBody(options?: WordExtractorGetOptions): string;
    getFootnotes(options?: WordExtractorGetOptions): string;
    getEndnotes(options?: WordExtractorGetOptions): string;
    getHeaders(options?: WordExtractorHeaderOptions): string;
    getFooters(options?: WordExtractorGetOptions): string;
    getAnnotations(options?: WordExtractorGetOptions): string;
    getTextboxes(options?: WordExtractorTextboxOptions): string;
  }

  export default class WordExtractor {
    extract(source: string | Buffer): Promise<WordDocument>;
  }
}
