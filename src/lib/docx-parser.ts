import JSZip from 'jszip';

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16);
          return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : whole;
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10);
          return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : whole;
        }
        return whole;
      }
    }
  });
}

/** 从 word/document.xml 里按顺序抽出正文（含表格） */
function docxXmlToText(xml: string): string {
  const token =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br(?:\s[^>]*)?\/>|<w:tab(?:\s[^>]*)?\/>|<\/w:p>|<\/w:tc>/g;
  let output = '';
  let match: RegExpExecArray | null = token.exec(xml);

  while (match !== null) {
    const [whole, text] = match;
    if (text !== undefined) {
      output += decodeXmlEntities(text);
    } else if (whole.startsWith('</w:p') || whole.startsWith('<w:br')) {
      output += '\n';
    } else if (whole.startsWith('<w:tab')) {
      output += ' ';
    } else if (whole.startsWith('</w:tc')) {
      output += '\t';
    }
    match = token.exec(xml);
  }

  return output;
}

export function tidyText(input: string): string {
  return input
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function parseDocxArrayBuffer(data: ArrayBuffer | Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data);
  const entry = zip.file('word/document.xml');
  if (!entry) {
    throw new Error('这个文件不是有效的 .docx 文档');
  }
  const xml = await entry.async('string');
  return tidyText(docxXmlToText(xml));
}
