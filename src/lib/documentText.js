/**
 * Pulls plain text out of an uploaded job description (PDF, Word .docx or .txt).
 * Only the text is kept; the file itself is never stored.
 */
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';

import { AppError } from '../utils/AppError.js';

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Which kind of document this is, from its first bytes (falls back to the name for text files). */
function kindOf({ buffer, originalname = '' }) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // .docx files are zip archives ("PK\x03\x04").
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && /\.docx$/i.test(originalname)) return 'docx';
  if (/\.(txt|md)$/i.test(originalname)) return 'text';
  return null;
}

/** Collapses runs of blank lines and trailing spaces left behind by extraction. */
function tidy(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function documentToText(file) {
  const kind = kindOf(file);
  if (!kind) {
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a PDF, Word (.docx) or text file');
  }

  let text;
  try {
    if (kind === 'pdf') {
      const pdf = await getDocumentProxy(new Uint8Array(file.buffer));
      ({ text } = await extractText(pdf, { mergePages: true }));
    } else if (kind === 'docx') {
      ({ value: text } = await mammoth.extractRawText({ buffer: file.buffer }));
    } else {
      text = file.buffer.toString('utf8');
    }
  } catch {
    throw new AppError(
      422,
      'UNREADABLE_FILE',
      'The file could not be read. Check it opens, or paste the text instead',
    );
  }

  text = tidy(text ?? '');
  if (!text) {
    // Scanned PDFs are images with no text layer.
    throw new AppError(
      422,
      'NO_TEXT_FOUND',
      'No text was found in the file. If it is a scan, paste the text instead',
    );
  }
  return text;
}
