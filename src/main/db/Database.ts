// ============================================================
// PhotoSync - PostgreSQL Database
// ============================================================

import { Pool } from 'pg';
import type {
  FileRecord,
  TagRecord,
  SyncedFile,
  ImageTag,
  SimilarityResult,
} from '../../shared/types';

/**
 * Database manages PostgreSQL storage for:
 * - Synced file records with user, directory, CDN URL, EXIF, and AI data
 * - AI-generated image tags with confidence scores
 * - Image captions / descriptions
 * - CLIP embeddings for image similarity search
 *
 * Connects to PostgreSQL database "Photosync".
 */
export class Database {
  private pool: Pool | null = null;

  /**
   * Initialize the database connection pool and create tables if needed.
   */
  async initialize(connectionString?: string): Promise<void> {
    this.pool = new Pool({
      connectionString: connectionString || process.env.DATABASE_URL ||
        `postgresql://${process.env.PG_USER || 'postgres'}:${process.env.PG_PASSWORD || '2649045'}@${process.env.PG_HOST || 'localhost'}:${process.env.PG_PORT || '5432'}/${process.env.PG_DATABASE || 'Photosync'}`,
      // Connection pool settings to prevent connection drops during long AI processing
      max: 10,                      // Max pool size
      idleTimeoutMillis: 60000,     // Close idle clients after 60s
      connectionTimeoutMillis: 10000, // Return error after 10s if no connection available
      keepAlive: true,              // Enable TCP keep-alive
      keepAliveInitialDelayMillis: 10000, // Start keep-alive after 10s idle
    });

    // Handle pool errors (connection drops, etc.)
    this.pool.on('error', (err) => {
      console.error('[Database] Pool error (connection may have been lost):', err.message);
      // The pool will automatically try to reconnect on next query
    });

    // Test connection
    const client = await this.pool.connect();
    try {
      await client.query('SELECT 1');
      console.log('[Database] PostgreSQL connected.');
    } finally {
      client.release();
    }

    // Enable unaccent extension for accent-insensitive search
    try {
      await this.pool.query('CREATE EXTENSION IF NOT EXISTS unaccent');
      // Custom function: unaccent but preserve ñ/Ñ
      // Protect ñ/Ñ with placeholder before unaccent, restore after
      await this.pool.query(`
        CREATE OR REPLACE FUNCTION unaccent_ñ(text) RETURNS text AS $$
          SELECT replace(replace(
            unaccent(replace(replace($1, 'ñ', '\x01'), 'Ñ', '\x02')),
            '\x01', 'ñ'), '\x02', 'Ñ')
        $$ LANGUAGE SQL IMMUTABLE STRICT;
      `);
      console.log('[Database] unaccent extension enabled (ñ preserved).');
    } catch (err: any) {
      console.warn('[Database] Could not enable unaccent extension:', err.message);
    }

    await this.createTables();
  }

  private async createTables(): Promise<void> {
    await this.pool!.query(`
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        local_path TEXT NOT NULL UNIQUE,
        remote_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_size BIGINT NOT NULL,
        file_hash TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        width INTEGER,
        height INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        error_message TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        synced_at TIMESTAMPTZ,
        -- User & directory
        user_email TEXT NOT NULL DEFAULT '',
        local_directory TEXT NOT NULL DEFAULT '',
        -- Bunny CDN view URL
        bunny_view_url TEXT,
        -- AI categories (JSON array of labels)
        ai_categories JSONB,
        ai_categories_es JSONB,
        -- Caption / description
        caption TEXT,
        caption_es TEXT,
        -- EXIF metadata
        date_taken TIMESTAMPTZ,
        camera_make TEXT,
        camera_model TEXT,
        gps_latitude DOUBLE PRECISION,
        gps_longitude DOUBLE PRECISION,
        focal_length TEXT,
        exposure_time TEXT,
        f_number TEXT,
        iso INTEGER,
        is_uploaded BOOLEAN NOT NULL DEFAULT FALSE,
        file_modified_at TIMESTAMPTZ
      );

      CREATE INDEX IF NOT EXISTS idx_files_local_path ON files(local_path);
      CREATE INDEX IF NOT EXISTS idx_files_status ON files(status);
      CREATE INDEX IF NOT EXISTS idx_files_hash ON files(file_hash);
      CREATE INDEX IF NOT EXISTS idx_files_user_email ON files(user_email);
      CREATE INDEX IF NOT EXISTS idx_files_local_directory ON files(local_directory);
      CREATE INDEX IF NOT EXISTS idx_files_date_taken ON files(date_taken);
      CREATE INDEX IF NOT EXISTS idx_files_camera_model ON files(camera_model);
      CREATE INDEX IF NOT EXISTS idx_files_ai_categories ON files USING GIN(ai_categories);

      CREATE TABLE IF NOT EXISTS tags (
        id SERIAL PRIMARY KEY,
        file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        label_es TEXT NOT NULL DEFAULT '',
        confidence DOUBLE PRECISION NOT NULL,
        tagged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_tags_file_id ON tags(file_id);
      CREATE INDEX IF NOT EXISTS idx_tags_label ON tags(label);
      CREATE INDEX IF NOT EXISTS idx_tags_label_es ON tags(label_es);

      CREATE TABLE IF NOT EXISTS captions (
        id SERIAL PRIMARY KEY,
        file_id TEXT NOT NULL UNIQUE REFERENCES files(id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        description_es TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS embeddings (
        id SERIAL PRIMARY KEY,
        file_id TEXT NOT NULL UNIQUE REFERENCES files(id) ON DELETE CASCADE,
        embedding BYTEA NOT NULL,
        model TEXT NOT NULL DEFAULT 'clip-vit-base-patch32',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_embeddings_file_id ON embeddings(file_id);
    `);

    // Add bilingual columns to existing tables (safe to run if columns already exist)
    const alterQueries = [
      'ALTER TABLE files ADD COLUMN IF NOT EXISTS ai_categories_es JSONB',
      'ALTER TABLE files ADD COLUMN IF NOT EXISTS caption_es TEXT',
      'ALTER TABLE tags ADD COLUMN IF NOT EXISTS label_es TEXT NOT NULL DEFAULT \'\'',
      'ALTER TABLE captions ADD COLUMN IF NOT EXISTS description_es TEXT NOT NULL DEFAULT \'\'',
      'CREATE INDEX IF NOT EXISTS idx_tags_label_es ON tags(label_es)',
      'ALTER TABLE files ADD COLUMN IF NOT EXISTS is_uploaded BOOLEAN NOT NULL DEFAULT FALSE',
      'CREATE INDEX IF NOT EXISTS idx_files_is_uploaded ON files(is_uploaded)',
      'ALTER TABLE files ADD COLUMN IF NOT EXISTS file_modified_at TIMESTAMPTZ',
    ];
    for (const q of alterQueries) {
      try {
        await this.pool!.query(q);
        console.log('[Database] Migration OK:', q.substring(0, 60));
      } catch (err: any) {
        // Ignore "already exists" errors, log everything else
        if (!err.message?.includes('already exists')) {
          console.error('[Database] Migration failed:', q, err.message);
        }
      }
    }
  }

  // --- File Operations ---

  /**
   * Insert or update a file record.
   */
  async upsertFile(file: SyncedFile): Promise<void> {
    await this.pool!.query(`
      INSERT INTO files (
        id, local_path, remote_path, file_name, file_size,
        file_hash, mime_type, width, height, status,
        error_message, created_at, synced_at,
        user_email, local_directory, bunny_view_url,
        ai_categories, ai_categories_es, caption, caption_es,
        date_taken, camera_make, camera_model,
        gps_latitude, gps_longitude,
        focal_length, exposure_time, f_number, iso,
        is_uploaded,
        file_modified_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
      ON CONFLICT (local_path) DO UPDATE SET
        remote_path = EXCLUDED.remote_path,
        file_size = EXCLUDED.file_size,
        file_hash = EXCLUDED.file_hash,
        mime_type = EXCLUDED.mime_type,
        width = EXCLUDED.width,
        height = EXCLUDED.height,
        status = EXCLUDED.status,
        error_message = EXCLUDED.error_message,
        synced_at = EXCLUDED.synced_at,
        user_email = EXCLUDED.user_email,
        local_directory = EXCLUDED.local_directory,
        bunny_view_url = EXCLUDED.bunny_view_url,
        ai_categories = EXCLUDED.ai_categories,
        ai_categories_es = EXCLUDED.ai_categories_es,
        caption = EXCLUDED.caption,
        caption_es = EXCLUDED.caption_es,
        date_taken = EXCLUDED.date_taken,
        camera_make = EXCLUDED.camera_make,
        camera_model = EXCLUDED.camera_model,
        gps_latitude = EXCLUDED.gps_latitude,
        gps_longitude = EXCLUDED.gps_longitude,
        focal_length = EXCLUDED.focal_length,
        exposure_time = EXCLUDED.exposure_time,
        f_number = EXCLUDED.f_number,
        iso = EXCLUDED.iso,
        is_uploaded = EXCLUDED.is_uploaded,
        file_modified_at = EXCLUDED.file_modified_at
    `, [
      file.id, file.localPath, file.remotePath, file.fileName,
      file.fileSize, file.fileHash, file.mimeType,
      file.width, file.height, file.status,
      file.errorMessage, file.createdAt, file.syncedAt,
      file.userEmail, file.localDirectory, file.bunnyViewUrl,
      file.aiCategories || null,
      file.aiCategoriesEs || null,
      file.caption, file.captionEs,
      file.dateTaken, file.cameraMake, file.cameraModel,
      file.gpsLatitude, file.gpsLongitude,
      file.focalLength, file.exposureTime, file.fNumber, file.iso,
      file.isUploaded,
      file.fileModifiedAt,
    ]);
  }

  /**
   * Update AI categories and caption for a file.
   */
  async updateAIData(
    fileId: string,
    categories: string[],
    categoriesEs: string[],
    caption: string | null,
    captionEs: string | null
  ): Promise<void> {
    await this.pool!.query(
      'UPDATE files SET ai_categories = $1::jsonb, ai_categories_es = $2::jsonb, caption = $3, caption_es = $4 WHERE id = $5',
      [JSON.stringify(categories), JSON.stringify(categoriesEs), caption, captionEs, fileId]
    );
  }

  /**
   * Get a file record by its local path.
   */
  async getFileByPath(localPath: string): Promise<FileRecord | undefined> {
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE local_path = $1', [localPath]
    );
    return rows[0] ? this.mapFileRow(rows[0]) : undefined;
  }

  /**
   * Get a file record by ID.
   */
  async getFileById(id: string): Promise<FileRecord | undefined> {
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE id = $1', [id]
    );
    return rows[0] ? this.mapFileRow(rows[0]) : undefined;
  }

  /**
   * Get file metadata (width, height, file_size) for a list of remote paths.
   * Returns a map of remote_path -> { width, height, file_size }.
   */
  async getFileMetaByRemotePaths(remotePaths: string[]): Promise<Map<string, { width: number | null; height: number | null; file_size: number; caption_es: string | null; ai_categories_es: string | null }>> {
    if (remotePaths.length === 0) return new Map();
    const placeholders = remotePaths.map((_, i) => `$${i + 1}`).join(', ');
    const { rows } = await this.pool!.query(
      `SELECT remote_path, width, height, file_size, caption_es, ai_categories_es FROM files WHERE remote_path IN (${placeholders})`,
      remotePaths
    );
    const map = new Map<string, { width: number | null; height: number | null; file_size: number; caption_es: string | null; ai_categories_es: string | null }>();
    for (const row of rows) {
      map.set(row.remote_path, {
        width: row.width ? Number(row.width) : null,
        height: row.height ? Number(row.height) : null,
        file_size: Number(row.file_size || 0),
        caption_es: row.caption_es || null,
        ai_categories_es: row.ai_categories_es ? JSON.stringify(row.ai_categories_es) : null,
      });
    }
    return map;
  }

  /**
   * Get files with pagination, filtered by user.
   */
  async getFiles(userEmail: string, page: number = 1, limit: number = 50): Promise<FileRecord[]> {
    const offset = (page - 1) * limit;
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE user_email = $1 ORDER BY synced_at DESC NULLS LAST LIMIT $2 OFFSET $3',
      [userEmail, limit, offset]
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Get count of files by status.
   */
  async getFileCountByStatus(): Promise<Record<string, number>> {
    const { rows } = await this.pool!.query(
      'SELECT status, COUNT(*)::int as count FROM files GROUP BY status'
    );

    const counts: Record<string, number> = {
      pending: 0, uploading: 0, uploaded: 0, error: 0,
    };
    for (const row of rows) {
      counts[row.status] = row.count;
    }
    return counts;
  }

  /**
   * Get files by user email.
   */
  async getFilesByUser(userEmail: string, page: number = 1, limit: number = 50): Promise<FileRecord[]> {
    const offset = (page - 1) * limit;
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE user_email = $1 ORDER BY synced_at DESC NULLS LAST LIMIT $2 OFFSET $3',
      [userEmail, limit, offset]
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Get files by local directory.
   */
  async getFilesByDirectory(directory: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE local_directory = $1 ORDER BY file_name',
      [directory]
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Get all unique directories for a user.
   */
  async getDirectoriesByUser(userEmail: string): Promise<string[]> {
    const { rows } = await this.pool!.query(
      'SELECT DISTINCT local_directory FROM files WHERE user_email = $1 ORDER BY local_directory',
      [userEmail]
    );
    return rows.map((r) => r.local_directory);
  }

  // --- Tag Operations ---

  /**
   * Save AI-generated tags for a file (replaces existing tags).
   */
  async saveTags(fileId: string, tags: ImageTag[]): Promise<void> {
    const client = await this.pool!.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM tags WHERE file_id = $1', [fileId]);
      const now = new Date().toISOString();
      for (const tag of tags) {
        await client.query(
          'INSERT INTO tags (file_id, label, label_es, confidence, tagged_at) VALUES ($1, $2, $3, $4, $5)',
          [fileId, tag.label, tag.labelEs || '', tag.confidence, now]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get tags for a specific file.
   */
  async getTagsForFile(fileId: string): Promise<TagRecord[]> {
    const { rows } = await this.pool!.query(
      'SELECT * FROM tags WHERE file_id = $1 ORDER BY confidence DESC',
      [fileId]
    );
    return rows;
  }

  /**
   * Search files by tag label, filtered by user.
   */
  async searchByTag(userEmail: string, label: string): Promise<FileRecord[]> {
    const wordPattern = `\\m${label}`;
    const { rows } = await this.pool!.query(`
      SELECT DISTINCT f.* FROM files f
      INNER JOIN tags t ON t.file_id = f.id
      WHERE f.user_email = $1
        AND (unaccent_ñ(t.label) ~* unaccent_ñ($2) OR unaccent_ñ(t.label_es) ~* unaccent_ñ($2))
      ORDER BY f.synced_at DESC NULLS LAST
    `, [userEmail, wordPattern]);
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Search files by AI categories (JSONB contains), filtered by user.
   */
  async searchByCategory(userEmail: string, category: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(`
      SELECT * FROM files
      WHERE user_email = $1 AND ai_categories @> $2::jsonb
      ORDER BY synced_at DESC NULLS LAST
    `, [userEmail, JSON.stringify([category])]);
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Full-text search across categories, captions, file names, directories, and tags, filtered by user.
   */
  async searchByText(userEmail: string, query: string): Promise<FileRecord[]> {
    // Word-boundary regex for free text fields (captions, filenames)
    const wordPattern = `\\m${query}`;
    const { rows } = await this.pool!.query(`
      SELECT DISTINCT f.* FROM files f
      LEFT JOIN tags t ON t.file_id = f.id
      WHERE f.user_email = $1
        AND (
           unaccent_ñ(f.caption) ~* unaccent_ñ($2)
           OR unaccent_ñ(f.caption_es) ~* unaccent_ñ($2)
           OR unaccent_ñ(f.file_name) ~* unaccent_ñ($2)
           OR unaccent_ñ(f.local_directory) ~* unaccent_ñ($2)
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(f.ai_categories) AS cat
             WHERE unaccent_ñ(cat) ~* unaccent_ñ($2)
           )
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(f.ai_categories_es) AS cat
             WHERE unaccent_ñ(cat) ~* unaccent_ñ($2)
           )
           OR unaccent_ñ(t.label) ~* unaccent_ñ($2)
           OR unaccent_ñ(t.label_es) ~* unaccent_ñ($2)
        )
      ORDER BY f.synced_at DESC NULLS LAST
      LIMIT 100
    `, [userEmail, wordPattern]);
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Save a caption/description for a file.
   */
  async saveCaption(fileId: string, description: string, descriptionEs: string): Promise<void> {
    await this.pool!.query(`
      INSERT INTO captions (file_id, description, description_es, created_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (file_id) DO UPDATE SET
        description = EXCLUDED.description,
        description_es = EXCLUDED.description_es,
        created_at = NOW()
    `, [fileId, description, descriptionEs]);
  }

  // --- Embedding Operations (for image similarity search) ---

  /**
   * Save a CLIP embedding for a file.
   * The embedding is stored as BYTEA (Float32Array -> Buffer).
   */
  async saveEmbedding(fileId: string, embedding: Float32Array, model: string = 'clip-vit-base-patch32'): Promise<void> {
    const buffer = Buffer.from(embedding.buffer);
    await this.pool!.query(`
      INSERT INTO embeddings (file_id, embedding, model, created_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (file_id) DO UPDATE SET
        embedding = EXCLUDED.embedding,
        model = EXCLUDED.model,
        created_at = NOW()
    `, [fileId, buffer, model]);
  }

  /**
   * Get the embedding for a specific file.
   */
  async getEmbedding(fileId: string): Promise<Float32Array | null> {
    const { rows } = await this.pool!.query(
      'SELECT embedding FROM embeddings WHERE file_id = $1', [fileId]
    );
    if (!rows[0]) return null;
    const buf = rows[0].embedding as Buffer;
    return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  }

  /**
   * Find the most similar images to a query embedding using cosine similarity, filtered by user.
   * Loads all embeddings for the user and computes similarity in application layer.
   * Suitable for collections up to ~100K images.
   */
  async findSimilarImages(
    userEmail: string,
    queryEmbedding: Float32Array,
    _topK: number = 0,
    minSimilarity: number = 0.5
  ): Promise<SimilarityResult[]> {
    const { rows } = await this.pool!.query(
      `SELECT e.file_id, e.embedding FROM embeddings e
       INNER JOIN files f ON f.id = e.file_id
       WHERE f.user_email = $1`,
      [userEmail]
    );

    const similarities: Array<{ fileId: string; similarity: number }> = [];

    for (const row of rows) {
      const buf = row.embedding as Buffer;
      const stored = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
      const sim = cosineSimilarity(queryEmbedding, stored);
      if (sim >= minSimilarity) {
        similarities.push({ fileId: row.file_id, similarity: sim });
      }
    }

    similarities.sort((a, b) => b.similarity - a.similarity);
    const topResults = similarities;

    const results: SimilarityResult[] = [];
    for (const { fileId, similarity } of topResults) {
      const file = await this.getFileById(fileId);
      if (file) {
        results.push({ file, similarity });
      }
    }

    return results;
  }

  /**
   * Check if an embedding exists for a file.
   */
  async hasEmbedding(fileId: string): Promise<boolean> {
    const { rows } = await this.pool!.query(
      'SELECT 1 FROM embeddings WHERE file_id = $1', [fileId]
    );
    return rows.length > 0;
  }

  /**
   * Get statistics about the database.
   */
  async getStats(): Promise<{
    totalFiles: number;
    totalTags: number;
    totalEmbeddings: number;
    totalSize: number;
    uniqueDirectories: number;
    uniqueUsers: number;
  }> {
    const [files, tags, embeddings, dirs, users] = await Promise.all([
      this.pool!.query('SELECT COUNT(*)::int as count, COALESCE(SUM(file_size), 0)::bigint as total_size FROM files'),
      this.pool!.query('SELECT COUNT(*)::int as count FROM tags'),
      this.pool!.query('SELECT COUNT(*)::int as count FROM embeddings'),
      this.pool!.query('SELECT COUNT(DISTINCT local_directory)::int as count FROM files'),
      this.pool!.query('SELECT COUNT(DISTINCT user_email)::int as count FROM files'),
    ]);

    return {
      totalFiles: files.rows[0].count,
      totalTags: tags.rows[0].count,
      totalEmbeddings: embeddings.rows[0].count,
      totalSize: Number(files.rows[0].total_size),
      uniqueDirectories: dirs.rows[0].count,
      uniqueUsers: users.rows[0].count,
    };
  }

  /**
   * Close the database connection pool.
   */
  async close(): Promise<void> {
    await this.pool?.end();
  }

  /**
   * Map a PostgreSQL row to the FileRecord interface.
   * PG returns snake_case column names directly, but we need to ensure
   * consistent types (e.g. ai_categories as string).
   */
  private mapFileRow(row: any): FileRecord {
    return {
      id: row.id,
      local_path: row.local_path,
      remote_path: row.remote_path,
      file_name: row.file_name,
      file_size: Number(row.file_size),
      file_hash: row.file_hash,
      mime_type: row.mime_type,
      width: row.width,
      height: row.height,
      status: row.status,
      error_message: row.error_message,
      created_at: row.created_at?.toISOString?.() || row.created_at,
      synced_at: row.synced_at?.toISOString?.() || row.synced_at,
      user_email: row.user_email,
      local_directory: row.local_directory,
      bunny_view_url: row.bunny_view_url,
      ai_categories: row.ai_categories ? JSON.stringify(row.ai_categories) : null,
      ai_categories_es: row.ai_categories_es ? JSON.stringify(row.ai_categories_es) : null,
      caption: row.caption,
      caption_es: row.caption_es,
      date_taken: row.date_taken?.toISOString?.() || row.date_taken,
      camera_make: row.camera_make,
      camera_model: row.camera_model,
      gps_latitude: row.gps_latitude,
      gps_longitude: row.gps_longitude,
      focal_length: row.focal_length,
      exposure_time: row.exposure_time,
      f_number: row.f_number,
      iso: row.iso,
      is_uploaded: row.is_uploaded ?? false,
      file_modified_at: row.file_modified_at?.toISOString?.() || row.file_modified_at || null,
    };
  }

  /**
   * Find images similar to a given file by comparing shared ai_categories, filtered by user.
   * Returns files ranked by the number of shared categories (Jaccard-like).
   */
  async findSimilarByCategories(
    userEmail: string,
    fileId: string
  ): Promise<{ file: FileRecord; shared: number; total: number }[]> {
    // Get the source file's categories
    const source = await this.getFileById(fileId);
    if (!source || !source.ai_categories) return [];

    let cats: string[];
    try {
      cats = JSON.parse(source.ai_categories);
    } catch {
      return [];
    }
    if (!Array.isArray(cats) || cats.length === 0) return [];

    // Find files that share at least one category, ranked by overlap count
    const { rows } = await this.pool!.query(`
      SELECT f.*,
        (
          SELECT COUNT(*)::int
          FROM jsonb_array_elements_text(f.ai_categories) AS cat
          WHERE cat = ANY($1::text[])
        ) AS shared_count
      FROM files f
      WHERE f.user_email = $2
        AND f.id != $3
        AND f.ai_categories IS NOT NULL
        AND f.is_uploaded = TRUE
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(f.ai_categories) AS cat
          WHERE cat = ANY($1::text[])
        )
      ORDER BY shared_count DESC
    `, [cats, userEmail, fileId]);

    return rows.map((r: any) => ({
      file: this.mapFileRow(r),
      shared: r.shared_count,
      total: cats.length,
    }));
  }

  /**
   * Search files by text query across categories, captions, filenames, and tags, filtered by user.
   * Returns results with match context.
   */
  async searchByTextWithContext(userEmail: string, query: string, limit: number = 50, offset: number = 0): Promise<FileRecord[]> {
    // Literal mode: query wrapped in quotes → exact ILIKE substring match
    const isLiteral = query.startsWith('"') && query.endsWith('"');
    const term = isLiteral ? query.slice(1, -1) : query;

    if (isLiteral) {
      const pattern = `%${term}%`;
      const { rows } = await this.pool!.query(`
        SELECT f.* FROM files f
        WHERE f.user_email = $1
          AND (
             unaccent_ñ(f.caption) ILIKE unaccent_ñ($2)
             OR unaccent_ñ(f.caption_es) ILIKE unaccent_ñ($2)
             OR unaccent_ñ(f.file_name) ILIKE unaccent_ñ($2)
             OR unaccent_ñ(f.local_directory) ILIKE unaccent_ñ($2)
             OR unaccent_ñ(f.ai_categories::text) ILIKE unaccent_ñ($2)
             OR unaccent_ñ(f.ai_categories_es::text) ILIKE unaccent_ñ($2)
          )
        ORDER BY f.synced_at DESC NULLS LAST
        LIMIT $3 OFFSET $4
      `, [userEmail, pattern, limit, offset]);
      return rows.map((r: any) => this.mapFileRow(r));
    }

    // Normal mode: split into words, ALL must match (AND logic)
    // Use ILIKE for better performance (no regex, no JOIN)
    const words = term.split(/\s+/).filter(w => w.length > 0);

    const conditions: string[] = [];
    const params: any[] = [userEmail]; // $1 is userEmail
    for (let i = 0; i < words.length; i++) {
      const paramIdx = i + 2; // Start at $2 since $1 is userEmail
      params.push(`%${words[i]}%`);
      conditions.push(`(
           unaccent_ñ(f.caption) ILIKE unaccent_ñ($${paramIdx})
        OR unaccent_ñ(f.caption_es) ILIKE unaccent_ñ($${paramIdx})
        OR unaccent_ñ(f.file_name) ILIKE unaccent_ñ($${paramIdx})
        OR unaccent_ñ(f.local_directory) ILIKE unaccent_ñ($${paramIdx})
        OR unaccent_ñ(f.ai_categories::text) ILIKE unaccent_ñ($${paramIdx})
        OR unaccent_ñ(f.ai_categories_es::text) ILIKE unaccent_ñ($${paramIdx})
      )`);
    }
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    params.push(limit, offset);

    const { rows } = await this.pool!.query(`
      SELECT f.* FROM files f
      WHERE f.user_email = $1 AND ${conditions.join('\n        AND ')}
      ORDER BY f.synced_at DESC NULLS LAST
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `, params);
    return rows.map((r: any) => this.mapFileRow(r));
  }

  /**
   * Get all uploaded files (for browsing / selecting source image), filtered by user.
   */
  async getUploadedFiles(userEmail: string, limit: number = 200): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      'SELECT * FROM files WHERE user_email = $1 AND is_uploaded = TRUE ORDER BY synced_at DESC NULLS LAST LIMIT $2',
      [userEmail, limit]
    );
    return rows.map((r: any) => this.mapFileRow(r));
  }

  // --- Catalog Operations ---

  /**
   * Insert a file as cataloged (not yet uploaded).
   * Used during the catalog phase to register local files in the DB.
   */
  async catalogFile(file: SyncedFile): Promise<void> {
    await this.upsertFile(file);
  }

  /**
   * Get all files that have not been uploaded yet, filtered by user.
   * Returns error files first (for retry), then pending files.
   */
  async getNonUploadedFiles(userEmail: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      `SELECT * FROM files WHERE user_email = $1 AND is_uploaded = FALSE
       ORDER BY CASE WHEN status = 'error' THEN 0 ELSE 1 END, created_at ASC`,
      [userEmail]
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Get uploaded files that have no AI tags yet (ai_categories is NULL), filtered by user.
   */
  async getFilesWithoutAI(userEmail: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      `SELECT * FROM files WHERE user_email = $1 AND is_uploaded = TRUE AND ai_categories IS NULL
       ORDER BY created_at ASC`,
      [userEmail]
    );
    return rows.map((r: any) => this.mapFileRow(r));
  }

  /**
   * Get uploaded files that have no embedding yet, filtered by user.
   */
  async getFilesWithoutEmbedding(userEmail: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      `SELECT f.* FROM files f
       LEFT JOIN embeddings e ON e.file_id = f.id
       WHERE f.user_email = $1 AND f.is_uploaded = TRUE AND e.id IS NULL
         AND f.ai_categories IS NOT NULL
       ORDER BY f.created_at ASC`,
      [userEmail]
    );
    return rows.map((r: any) => this.mapFileRow(r));
  }

  /**
   * Get files that previously failed (status = 'error'), filtered by user.
   */
  async getErrorFiles(userEmail: string): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query(
      `SELECT * FROM files WHERE user_email = $1 AND status = 'error' ORDER BY created_at ASC`,
      [userEmail]
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  /**
   * Reset a file's error status so it can be retried.
   */
  async resetFileForRetry(fileId: string): Promise<void> {
    await this.pool!.query(
      `UPDATE files SET status = 'pending', error_message = NULL WHERE id = $1`,
      [fileId]
    );
  }

  /**
   * Mark a file as uploaded.
   */
  async markAsUploaded(fileId: string): Promise<void> {
    await this.pool!.query(
      'UPDATE files SET is_uploaded = TRUE WHERE id = $1',
      [fileId]
    );
  }

  /**
   * Reset a file for rescan: mark as not uploaded, clear AI data, update size/mtime.
   * Related tags, captions, and embeddings are also cleared.
   */
  async resetFileForRescan(fileId: string, newSize: number, newModifiedAt: string): Promise<void> {
    const client = await this.pool!.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM tags WHERE file_id = $1', [fileId]);
      await client.query('DELETE FROM captions WHERE file_id = $1', [fileId]);
      await client.query('DELETE FROM embeddings WHERE file_id = $1', [fileId]);
      await client.query(
        `UPDATE files SET
          is_uploaded = FALSE,
          status = 'pending',
          file_size = $2,
          file_modified_at = $3,
          file_hash = '',
          synced_at = NULL,
          error_message = NULL,
          remote_path = '',
          bunny_view_url = NULL,
          ai_categories = NULL,
          ai_categories_es = NULL,
          caption = NULL,
          caption_es = NULL
        WHERE id = $1`,
        [fileId, newSize, newModifiedAt]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Delete a file record and all related data (tags, embeddings, captions cascade).
   */
  async deleteFile(fileId: string): Promise<void> {
    await this.pool!.query('DELETE FROM files WHERE id = $1', [fileId]);
  }

  /**
   * Migrate local_path and local_directory for all files from an old base folder to a new one.
   * Returns the number of rows updated.
   */
  async migrateBasePath(oldBase: string, newBase: string): Promise<number> {
    // Normalize trailing separators
    const oldNorm = oldBase.replace(/[\\/]+$/, '');
    const newNorm = newBase.replace(/[\\/]+$/, '');

    const result = await this.pool!.query(
      `UPDATE files
       SET local_path = $2 || substring(local_path from length($1) + 1),
           local_directory = $2 || substring(local_directory from length($1) + 1)
       WHERE local_path LIKE $1 || '%'`,
      [oldNorm, newNorm]
    );
    return result.rowCount ?? 0;
  }

  /**
   * Get the common base directory from stored files (to detect the old folder).
   */
  async getCommonBasePath(): Promise<string | null> {
    const { rows } = await this.pool!.query(
      `SELECT local_path FROM files ORDER BY created_at ASC LIMIT 1`
    );
    if (rows.length === 0) return null;
    return rows[0].local_path;
  }

  /**
   * Get all file records (for cleanup checks).
   */
  async getAllFiles(): Promise<FileRecord[]> {
    const { rows } = await this.pool!.query('SELECT * FROM files ORDER BY created_at ASC');
    return rows.map((r: any) => this.mapFileRow(r));
  }

  /**
   * Get all filenames for a user (for reassign matching).
   */
  async getAllFilenames(userEmail: string): Promise<Map<string, string>> {
    const { rows } = await this.pool!.query(
      'SELECT id, file_name FROM files WHERE user_email = $1',
      [userEmail]
    );
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.file_name.toLowerCase(), row.id);
    }
    return map;
  }

  /**
   * Reassign local_path for a file by its ID.
   * Used when syncing from a different machine with different folder structure.
   */
  async reassignLocalPath(
    fileId: string,
    newLocalPath: string,
    newLocalDirectory: string
  ): Promise<boolean> {
    const result = await this.pool!.query(
      `UPDATE files
       SET local_path = $1, local_directory = $2
       WHERE id = $3`,
      [newLocalPath, newLocalDirectory, fileId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Bulk reassign local paths. Returns count of updated records.
   */
  async bulkReassignLocalPaths(
    updates: Array<{ fileId: string; newLocalPath: string; newLocalDirectory: string }>
  ): Promise<number> {
    if (updates.length === 0) return 0;

    let updated = 0;
    for (const update of updates) {
      const success = await this.reassignLocalPath(
        update.fileId,
        update.newLocalPath,
        update.newLocalDirectory
      );
      if (success) updated++;
    }
    return updated;
  }

  /**
   * Get total count of files and count of non-uploaded files, filtered by user.
   */
  async getCatalogCounts(userEmail: string): Promise<{ total: number; nonUploaded: number; aiTagged: number; aiPending: number }> {
    const { rows } = await this.pool!.query(
      `SELECT COUNT(*)::int as total,
              COUNT(*) FILTER (WHERE is_uploaded = FALSE)::int as non_uploaded,
              COUNT(*) FILTER (WHERE ai_categories IS NOT NULL)::int as ai_tagged,
              COUNT(*) FILTER (WHERE is_uploaded = TRUE AND ai_categories IS NULL)::int as ai_pending
       FROM files
       WHERE user_email = $1`,
      [userEmail]
    );
    return {
      total: rows[0].total,
      nonUploaded: rows[0].non_uploaded,
      aiTagged: rows[0].ai_tagged,
      aiPending: rows[0].ai_pending,
    };
  }
}

// --- Utility: Cosine Similarity ---

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}
