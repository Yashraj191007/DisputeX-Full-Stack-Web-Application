import { z } from 'zod';
import { BACKEND_CONSTANTS } from '../utils/constants';

export const uploadEvidenceSchema = z.object({
  params: z.object({
    id: z.string().uuid({ message: 'Dispute ID must be a valid UUID' }),
  }),
});

type UploadedFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

/**
 * Inspects actual file magic bytes to determine the real content type.
 * Supports JPEG, PNG, WebP, and PDF.
 */
export function detectFileMimeFromBytes(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" at 0..3 and "WEBP" at 8..11
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PDF: "%PDF-"
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  return null;
}

/** Validates file presence, size, declared MIME type, and actual magic-byte signature. */
export const validateEvidenceFile = (file: UploadedFile | undefined): string | null => {
  if (!file || !file.buffer || file.buffer.length === 0) {
    return 'No file was uploaded.';
  }
  if (!BACKEND_CONSTANTS.ALLOWED_MIME_TYPES.includes(file.mimetype as any)) {
    return `Invalid file type. Allowed types: ${BACKEND_CONSTANTS.ALLOWED_MIME_TYPES.join(', ')}`;
  }
  if (file.size > BACKEND_CONSTANTS.MAX_FILE_SIZE_BYTES) {
    return `File too large. Maximum size is ${BACKEND_CONSTANTS.MAX_FILE_SIZE_BYTES / 1024 / 1024}MB.`;
  }

  const detectedMime = detectFileMimeFromBytes(file.buffer);
  if (!detectedMime) {
    return 'Invalid or unsupported file content signature. Only genuine JPEG, PNG, WebP, and PDF files are allowed.';
  }
  if (detectedMime !== file.mimetype) {
    return `File content signature (${detectedMime}) does not match declared MIME type (${file.mimetype}).`;
  }

  return null;
};
