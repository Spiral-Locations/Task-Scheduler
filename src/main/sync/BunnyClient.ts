// ============================================================
// PhotoSync - Bunny.net Storage Client
// ============================================================

import https from 'https';
import http from 'http';
import { URL } from 'url';
import type { BunnyConfig, BunnyUploadResult, BunnyStorageEntry } from '../../shared/types';
import { BUNNY_STORAGE_BASE_URL } from '../../shared/constants';

/**
 * BunnyClient handles file uploads to Bunny.net Storage via REST API.
 *
 * API Reference: https://docs.bunny.net/reference/storage-api
 *
 * Remote path structure:
 *   /{storageZone}/{userEmail}/{relative/path/to/file.jpg}
 *
 * CDN view URL:
 *   https://{cdnHostname}/{userEmail}/{relative/path/to/file.jpg}
 */
export class BunnyClient {
  private config: BunnyConfig;

  constructor(config: BunnyConfig) {
    this.config = {
      ...config,
      endpoint: config.endpoint || BUNNY_STORAGE_BASE_URL,
    };
  }

  getEndpoint(): string {
    return this.config.endpoint;
  }

  getStorageZone(): string {
    return this.config.storageZone;
  }

  /**
   * Build the public CDN view URL for a remote path.
   * Uses BUNNY_CDN_HOSTNAME if configured, otherwise derives it from
   * the storage zone name using Bunny.net's default pattern: {zone}.b-cdn.net
   *
   * Example: https://myzone.b-cdn.net/user@email.com/Photos/IMG_001.jpg
   */
  getViewUrl(remotePath: string): string | null {
    let hostname = this.config.cdnHostname || `${this.config.storageZone}.b-cdn.net`;
    // Strip protocol prefix if user included it in the hostname config
    hostname = hostname.replace(/^https?:\/\//, '');
    const sanitizedPath = this.sanitizePath(remotePath);
    return `https://${hostname}/${sanitizedPath}`;
  }

  /**
   * Upload a file buffer to Bunny.net Storage.
   *
   * @param buffer     - File content as Buffer (original quality)
   * @param remotePath - Full remote path (e.g., "user@email.com/photos/img.jpg")
   * @param contentType - MIME type of the file
   */
  async upload(
    buffer: Buffer,
    remotePath: string,
    contentType: string
  ): Promise<BunnyUploadResult> {
    const sanitizedPath = this.sanitizePath(remotePath);
    const url = `${this.config.endpoint}/${this.config.storageZone}/${sanitizedPath}`;

    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port,
        path: parsedUrl.pathname,
        method: 'PUT',
        headers: {
          'AccessKey': this.config.apiKey,
          'Content-Type': contentType,
          'Content-Length': buffer.length,
        },
      };

      const req = transport.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          const statusCode = res.statusCode || 0;
          const viewUrl = this.getViewUrl(remotePath);
          if (statusCode >= 200 && statusCode < 300) {
            resolve({
              success: true,
              statusCode,
              remotePath: sanitizedPath,
              viewUrl: viewUrl || undefined,
            });
          } else {
            resolve({
              success: false,
              statusCode,
              remotePath: sanitizedPath,
              message: `Upload failed: HTTP ${statusCode} - ${body}`,
            });
          }
        });
      });

      req.on('error', (err) => {
        reject(new Error(`Bunny upload error: ${err.message}`));
      });

      req.write(buffer);
      req.end();
    });
  }

  /**
   * Check if a file exists on Bunny.net Storage.
   */
  async exists(remotePath: string): Promise<boolean> {
    const sanitizedPath = this.sanitizePath(remotePath);
    const url = `${this.config.endpoint}/${this.config.storageZone}/${sanitizedPath}`;

    return new Promise((resolve) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        path: parsedUrl.pathname,
        method: 'HEAD',
        headers: {
          'AccessKey': this.config.apiKey,
        },
      };

      const req = transport.request(options, (res) => {
        resolve(res.statusCode === 200);
      });

      req.on('error', () => resolve(false));
      req.end();
    });
  }

  /**
   * List files and folders in a Bunny.net Storage directory.
   * Returns an array of entries with name, isDirectory, size, etc.
   */
  async listFiles(remotePath: string = ''): Promise<BunnyStorageEntry[]> {
    const sanitizedPath = remotePath ? this.sanitizePath(remotePath) + '/' : '';
    const url = `${this.config.endpoint}/${this.config.storageZone}/${sanitizedPath}`;

    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port,
        path: parsedUrl.pathname,
        method: 'GET',
        headers: {
          'AccessKey': this.config.apiKey,
          'Accept': 'application/json',
        },
      };

      const req = transport.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          if (res.statusCode === 200) {
            try {
              const items = JSON.parse(body);
              const entries: BunnyStorageEntry[] = items.map((item: any) => ({
                name: item.ObjectName,
                path: item.Path,
                isDirectory: item.IsDirectory,
                size: item.Length,
                lastModified: item.LastChanged,
                guid: item.Guid,
              }));
              resolve(entries);
            } catch {
              reject(new Error('Failed to parse Bunny storage listing'));
            }
          } else {
            reject(new Error(`Bunny list failed: HTTP ${res.statusCode}`));
          }
        });
      });

      req.on('error', (err) => reject(new Error(`Bunny list error: ${err.message}`)));
      req.end();
    });
  }

  /**
   * Delete a file from Bunny.net Storage.
   */
  async deleteFile(remotePath: string): Promise<boolean> {
    const sanitizedPath = this.sanitizePath(remotePath);
    const url = `${this.config.endpoint}/${this.config.storageZone}/${sanitizedPath}`;

    return new Promise((resolve) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port,
        path: parsedUrl.pathname,
        method: 'DELETE',
        headers: {
          'AccessKey': this.config.apiKey,
        },
      };

      const req = transport.request(options, (res) => {
        resolve(res.statusCode === 200 || res.statusCode === 404);
      });

      req.on('error', () => resolve(false));
      req.end();
    });
  }

  /**
   * Sanitize the remote path: normalize separators, encode URI components
   * while preserving forward slashes.
   */
  private sanitizePath(remotePath: string): string {
    return remotePath
      .replace(/\\/g, '/')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
  }
}
