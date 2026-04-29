// ============================================================
// PhotoSync - Sync Queue (debounced, ordered file queue)
// ============================================================

import { v4 as uuid } from 'uuid';
import { SYNC_DEBOUNCE_MS } from '../../shared/constants';
import type { SyncQueueItem } from '../../shared/types';

/**
 * SyncQueue manages a debounced queue of files pending sync.
 * Prevents duplicate entries and batches rapid changes.
 */
export class SyncQueue {
  private queue: Map<string, SyncQueueItem> = new Map();
  private debounceTimers: Map<string, NodeJS.Timeout> = new Map();
  private processCallback: ((item: SyncQueueItem) => Promise<void>) | null = null;
  private processing = false;
  private concurrency: number;
  private activeCount = 0;

  constructor(concurrency = 3) {
    this.concurrency = concurrency;
  }

  /**
   * Set the callback that processes each queue item.
   */
  onProcess(callback: (item: SyncQueueItem) => Promise<void>): void {
    this.processCallback = callback;
  }

  /**
   * Add a file to the sync queue with debouncing.
   * If the same file is added again within the debounce window,
   * the timer resets (only the latest event is processed).
   */
  enqueue(filePath: string, eventType: 'add' | 'change'): void {
    // Clear existing debounce timer for this file
    const existingTimer = this.debounceTimers.get(filePath);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Set a new debounce timer
    const timer = setTimeout(() => {
      this.debounceTimers.delete(filePath);

      const item: SyncQueueItem = {
        id: uuid(),
        filePath,
        eventType,
        addedAt: Date.now(),
        retries: 0,
      };

      this.queue.set(filePath, item);
      this.processNext();
    }, SYNC_DEBOUNCE_MS);

    this.debounceTimers.set(filePath, timer);
  }

  /**
   * Remove a file from the queue (e.g., if deleted).
   */
  dequeue(filePath: string): void {
    this.queue.delete(filePath);
    const timer = this.debounceTimers.get(filePath);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(filePath);
    }
  }

  /**
   * Get number of items pending in the queue.
   */
  get pendingCount(): number {
    return this.queue.size;
  }

  get isProcessing(): boolean {
    return this.activeCount > 0;
  }

  /**
   * Get file paths of all pending items in the queue.
   */
  getPendingPaths(): string[] {
    return Array.from(this.queue.keys());
  }

  /**
   * Pause queue processing.
   */
  pause(): void {
    this.processing = false;
  }

  /**
   * Resume queue processing.
   */
  resume(): void {
    this.processing = true;
    this.processNext();
  }

  /**
   * Clear all pending items and timers.
   */
  clear(): void {
    this.queue.clear();
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
  }

  /**
   * Process next items in the queue up to concurrency limit.
   */
  private async processNext(): Promise<void> {
    if (!this.processing || !this.processCallback) return;
    if (this.activeCount >= this.concurrency) return;

    const entries = Array.from(this.queue.entries());
    const available = this.concurrency - this.activeCount;
    const batch = entries.slice(0, available);

    for (const [filePath, item] of batch) {
      this.queue.delete(filePath);
      this.activeCount++;

      this.processCallback(item)
        .catch((err) => {
          console.error(`[SyncQueue] Error processing ${item.filePath}:`, err);
        })
        .finally(() => {
          this.activeCount--;
          this.processNext();
        });
    }
  }
}
