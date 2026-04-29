// ============================================================
// PhotoSync - Image Metadata Extractor & Optional Optimizer
// ============================================================

import sharp from 'sharp';
import type { ImageOptimizeOptions, ImageMetadataResult } from '../../shared/types';
import { DEFAULT_IMAGE_OPTIONS } from '../../shared/constants';

/**
 * ImageOptimizer provides:
 * - EXIF metadata extraction (GPS, camera, date taken, exposure, etc.)
 * - Image dimensions without full processing
 * - Optional optimization/compression (disabled by default for original quality uploads)
 */
export class ImageOptimizer {
  /**
   * Extract full metadata from an image buffer including EXIF data.
   * This is the primary method used when uploading at original quality.
   */
  async extractMetadata(input: Buffer): Promise<ImageMetadataResult> {
    const metadata = await sharp(input).metadata();

    // Parse EXIF data
    const exif = metadata.exif ? this.parseExifBuffer(metadata.exif) : null;

    return {
      width: metadata.width || 0,
      height: metadata.height || 0,
      format: metadata.format || 'unknown',
      dateTaken: exif?.dateTaken || null,
      cameraMake: exif?.cameraMake || null,
      cameraModel: exif?.cameraModel || null,
      gpsLatitude: exif?.gpsLatitude || null,
      gpsLongitude: exif?.gpsLongitude || null,
      focalLength: exif?.focalLength || null,
      exposureTime: exif?.exposureTime || null,
      fNumber: exif?.fNumber || null,
      iso: exif?.iso || null,
    };
  }

  /**
   * Optimize an image buffer (only used when uploadOriginalQuality is false).
   */
  async optimize(
    input: Buffer,
    options: Partial<ImageOptimizeOptions> = {}
  ): Promise<{ buffer: Buffer; width: number; height: number; originalSize: number; optimizedSize: number; format: string }> {
    const opts: ImageOptimizeOptions = { ...DEFAULT_IMAGE_OPTIONS, ...options };
    const originalSize = input.length;

    const metadata = await sharp(input).metadata();
    const inputWidth = metadata.width || 0;
    const inputHeight = metadata.height || 0;
    const inputFormat = metadata.format || 'jpeg';

    const outputFormat = this.resolveFormat(opts.format, inputFormat);

    let pipeline = sharp(input, { failOn: 'none' })
      .rotate(); // auto-rotate based on EXIF orientation

    if (inputWidth > opts.maxWidth || inputHeight > opts.maxHeight) {
      pipeline = pipeline.resize(opts.maxWidth, opts.maxHeight, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    }

    pipeline = this.applyFormat(pipeline, outputFormat, opts.quality);

    const outputBuffer = await pipeline.toBuffer();
    const outputMetadata = await sharp(outputBuffer).metadata();

    return {
      buffer: outputBuffer,
      width: outputMetadata.width || inputWidth,
      height: outputMetadata.height || inputHeight,
      originalSize,
      optimizedSize: outputBuffer.length,
      format: outputFormat,
    };
  }

  /**
   * Get image dimensions without full processing.
   */
  async getDimensions(input: Buffer): Promise<{ width: number; height: number }> {
    const metadata = await sharp(input).metadata();
    return {
      width: metadata.width || 0,
      height: metadata.height || 0,
    };
  }

  /**
   * Parse EXIF data from the raw EXIF buffer provided by Sharp.
   * Sharp provides raw EXIF as a Buffer; we parse the most common fields.
   */
  private parseExifBuffer(exifBuffer: Buffer): {
    dateTaken: string | null;
    cameraMake: string | null;
    cameraModel: string | null;
    gpsLatitude: number | null;
    gpsLongitude: number | null;
    focalLength: string | null;
    exposureTime: string | null;
    fNumber: string | null;
    iso: number | null;
  } {
    try {
      // Use sharp's built-in metadata which includes parsed EXIF tags
      // The exifBuffer is raw TIFF-encoded EXIF; we'll extract via a second approach
      // by reading the full metadata with keepExif
      return this.parseExifFromString(exifBuffer.toString('binary'));
    } catch {
      return {
        dateTaken: null, cameraMake: null, cameraModel: null,
        gpsLatitude: null, gpsLongitude: null,
        focalLength: null, exposureTime: null, fNumber: null, iso: null,
      };
    }
  }

  /**
   * Best-effort EXIF field extraction from the binary EXIF string.
   * For production use, consider adding 'exif-reader' package for reliable parsing.
   */
  private parseExifFromString(exifStr: string): {
    dateTaken: string | null;
    cameraMake: string | null;
    cameraModel: string | null;
    gpsLatitude: number | null;
    gpsLongitude: number | null;
    focalLength: string | null;
    exposureTime: string | null;
    fNumber: string | null;
    iso: number | null;
  } {
    // Extract readable ASCII strings from EXIF for common fields
    const extractString = (data: string, marker: string): string | null => {
      const idx = data.indexOf(marker);
      if (idx === -1) return null;
      // Read null-terminated string after marker
      let result = '';
      for (let i = idx; i < Math.min(idx + 100, data.length); i++) {
        const code = data.charCodeAt(i);
        if (code >= 32 && code < 127) {
          result += data.charAt(i);
        }
      }
      return result.trim() || null;
    };

    // Try to find date pattern (YYYY:MM:DD HH:MM:SS)
    const dateMatch = exifStr.match(/(\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2})/);
    const dateTaken = dateMatch ? dateMatch[1].replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3') : null;

    return {
      dateTaken,
      cameraMake: extractString(exifStr, 'Make') || extractString(exifStr, 'make'),
      cameraModel: extractString(exifStr, 'Model') || extractString(exifStr, 'model'),
      gpsLatitude: null,  // GPS requires proper TIFF IFD parsing
      gpsLongitude: null,
      focalLength: null,
      exposureTime: null,
      fNumber: null,
      iso: null,
    };
  }

  private resolveFormat(
    requested: ImageOptimizeOptions['format'],
    inputFormat: string
  ): string {
    if (requested && requested !== 'original') {
      return requested;
    }

    const unsupported = ['heic', 'heif', 'tiff', 'tif', 'bmp'];
    if (unsupported.includes(inputFormat)) {
      return 'jpeg';
    }

    return inputFormat;
  }

  private applyFormat(
    pipeline: sharp.Sharp,
    format: string,
    quality: number
  ): sharp.Sharp {
    switch (format) {
      case 'jpeg':
      case 'jpg':
        return pipeline.jpeg({ quality, mozjpeg: true });
      case 'png':
        return pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
      case 'webp':
        return pipeline.webp({ quality, effort: 6 });
      case 'avif':
        return pipeline.avif({ quality, effort: 6 });
      default:
        return pipeline.jpeg({ quality, mozjpeg: true });
    }
  }
}
