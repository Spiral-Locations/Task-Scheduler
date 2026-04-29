// ============================================================
// PhotoSync - AI Image Tagger (OpenAI GPT-4o-mini + Embeddings)
// ============================================================
//
// Uses OpenAI APIs for image analysis:
// - GPT-4o-mini vision: analyzes images and returns tags + captions
//   in both English and Spanish in a single API call
// - text-embedding-3-small: generates embeddings from image descriptions
//   for semantic search (find similar images by meaning)
//
// Requires: OPENAI_API_KEY in .env
//
// Cost: ~$0.15 per 1000 images (gpt-4o-mini) + ~$0.02/1M tokens (embeddings)
// ============================================================

import OpenAI from 'openai';
import type { AIModelId, ImageTag, ImageTagResult } from '../../shared/types';

export interface AITagResultWithTokens extends ImageTagResult {
  tokensUsed: number;
}

const DEFAULT_VISION_MODEL: AIModelId = 'gpt-4.1-mini';
const EMBEDDING_MODEL = 'text-embedding-3-small';
const EMBEDDING_DIMENSIONS = 512;

/**
 * AITagger analyzes images using OpenAI GPT-4o-mini vision.
 * Returns tags and descriptions in both English and Spanish.
 * Also generates text embeddings for semantic search.
 */
export class AITagger {
  private client: OpenAI | null = null;
  private initialized = false;
  private embeddingsReady = false;
  private visionModel: string = DEFAULT_VISION_MODEL;

  async initialize(): Promise<void> {
    const apiKey = process.env.OPENAI_API_KEY || null;

    console.log('[AITagger] OPENAI_API_KEY present:', apiKey ? `yes (${apiKey.substring(0, 7)}...)` : 'NO');

    if (!apiKey) {
      console.warn('[AITagger] OPENAI_API_KEY not set — tagging will be skipped.');
      return;
    }

    this.client = new OpenAI({ apiKey });
    this.initialized = true;
    console.log('[AITagger] OpenAI API configured (model: ' + this.visionModel + ').');
  }

  /**
   * Set the vision model to use for tagging.
   */
  setModel(model: AIModelId): void {
    this.visionModel = model;
    console.log('[AITagger] Vision model set to:', model);
  }

  getModel(): string {
    return this.visionModel;
  }

  async initializeEmbeddings(): Promise<void> {
    if (!this.client) {
      console.warn('[AITagger] Cannot init embeddings: OpenAI client not ready.');
      return;
    }
    this.embeddingsReady = true;
    console.log('[AITagger] Embeddings ready (model: ' + EMBEDDING_MODEL + ').');
  }

  /**
   * Tag an image buffer using OpenAI GPT-4o-mini vision.
   * Returns labels (EN + ES) with confidence + bilingual descriptions
   * all in a single API call (no separate translation needed).
   */
  async tag(imageBuffer: Buffer): Promise<AITagResultWithTokens> {
    if (!this.initialized || !this.client) {
      console.warn('[AITagger] Not initialized — skipping tagging.');
      return {
        fileId: '', filePath: '', tags: [],
        description: null, descriptionEs: null,
        taggedAt: new Date().toISOString(),
        tokensUsed: 0,
      };
    }

    const base64Image = imageBuffer.toString('base64');
    const mimeType = this.detectMimeType(imageBuffer);

    const response = await this.client.chat.completions.create({
      model: this.visionModel,
      max_tokens: 2048,
      messages: [
        {
          role: 'system',
          content: `You are an image analysis assistant specialized in location scouting for film/TV production. Analyze the image and return a JSON object with this exact structure:
{
  "tags": [
    { "en": "english tag", "es": "spanish tag", "confidence": 0.95 }
  ],
  "caption_en": "English description of the image",
  "caption_es": "Spanish description of the image"
}

Rules:
- Return 10-25 tags ordered by relevance (most relevant first)
- Tags should cover: objects, scenes, activities, colors, textures, emotions, locations
- Confidence is 0.0 to 1.0 (how relevant the tag is to the image)
- Tags must be lowercase single words or short phrases (max 3 words)
- Captions should be 1-2 natural sentences describing what's in the image
- The Spanish translations must be accurate, not literal
- Return ONLY valid JSON, no markdown or extra text

`,
        },
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${base64Image}`,
                detail: 'low',
              },
            },
            {
              type: 'text',
              text: 'Analyze this image. Return the JSON with tags and captions.',
            },
          ],
        },
      ],
    });

    const content = response.choices?.[0]?.message?.content?.trim() || '';
    const tokensUsed = response.usage?.total_tokens || 0;

    let parsed: any;
    try {
      // Strip markdown code fences if present
      const jsonStr = content.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      parsed = JSON.parse(jsonStr);
    } catch {
      console.error('[AITagger] Failed to parse OpenAI response:', content.substring(0, 200));
      return {
        fileId: '',
        filePath: '',
        tags: [],
        description: null,
        descriptionEs: null,
        taggedAt: new Date().toISOString(),
        tokensUsed,
      };
    }

    // Build tags from response
    const rawTags = Array.isArray(parsed.tags) ? parsed.tags : [];
    const tags: ImageTag[] = rawTags.map((t: any, i: number) => ({
      label: (t.en || t.label || '').toLowerCase(),
      labelEs: (t.es || t.label_es || t.en || '').toLowerCase(),
      confidence: typeof t.confidence === 'number' ? t.confidence : Math.max(0.5, 1 - i * 0.03),
    })).filter((t: ImageTag) => t.label.length > 0);

    const description = parsed.caption_en || parsed.description_en || null;
    const descriptionEs = parsed.caption_es || parsed.description_es || null;

    return {
      fileId: '',
      filePath: '',
      tags,
      description,
      descriptionEs,
      taggedAt: new Date().toISOString(),
      tokensUsed,
    };
  }

  /**
   * Generate an embedding from image description for semantic search.
   * We describe the image first with GPT-4o-mini, then embed the description.
   */
  async extractImageEmbedding(imageBuffer: Buffer): Promise<Float32Array | null> {
    if (!this.client || !this.embeddingsReady) return null;

    try {
      // Get a quick description of the image for embedding
      const base64Image = imageBuffer.toString('base64');
      const mimeType = this.detectMimeType(imageBuffer);

      const descResponse = await this.client.chat.completions.create({
        model: this.visionModel,
        max_tokens: 200,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mimeType};base64,${base64Image}`,
                  detail: 'low',
                },
              },
              {
                type: 'text',
                text: 'Describe this image in one detailed paragraph for search indexing. Include objects, colors, scene, mood, and any text visible.',
              },
            ],
          },
        ],
      });

      const description = descResponse.choices?.[0]?.message?.content?.trim();
      if (!description) return null;

      return this.extractTextEmbedding(description);
    } catch (err) {
      console.error('[AITagger] Image embedding extraction failed:', (err as Error).message);
      return null;
    }
  }

  /**
   * Generate a text embedding using OpenAI text-embedding-3-small.
   * Used for both image descriptions and search queries.
   */
  async extractTextEmbedding(text: string): Promise<Float32Array | null> {
    if (!this.client || !this.embeddingsReady) return null;

    try {
      const response = await this.client.embeddings.create({
        model: EMBEDDING_MODEL,
        input: text,
        dimensions: EMBEDDING_DIMENSIONS,
      });

      const embedding = response.data?.[0]?.embedding;
      if (!embedding) return null;

      return new Float32Array(embedding);
    } catch (err) {
      console.error('[AITagger] Text embedding failed:', (err as Error).message);
      return null;
    }
  }

  /**
   * Detect MIME type from buffer magic bytes.
   */
  private detectMimeType(buffer: Buffer): string {
    if (buffer[0] === 0xFF && buffer[1] === 0xD8) return 'image/jpeg';
    if (buffer[0] === 0x89 && buffer[1] === 0x50) return 'image/png';
    if (buffer[0] === 0x47 && buffer[1] === 0x49) return 'image/gif';
    if (buffer[0] === 0x52 && buffer[1] === 0x49) return 'image/webp';
    return 'image/jpeg'; // default
  }

  get isReady(): boolean {
    return this.initialized;
  }

  get isEmbeddingReady(): boolean {
    return this.embeddingsReady;
  }
}
