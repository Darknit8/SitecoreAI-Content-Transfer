import { ContentTransferClient, ItemTransferClient } from "./clients";
import { SITECORE_HEARTBEAT_MESSAGE, PIPELINE_ERRORS } from "./constants";
import {
  CreateTransferConfig,
  EnvironmentConfig,
  OrchestratorEvent,
  OrchestratorEventType,
  TransferState,
  ItemTransferState,
  ChunkSetMetadata
} from "./types";

export type OrchestratorListener = (event: OrchestratorEvent) => void;

export class TransferOrchestrator {
  private readonly sourceClient: ContentTransferClient;
  private readonly destContentClient: ContentTransferClient;
  private readonly destItemClient: ItemTransferClient;
  private readonly listeners = new Set<OrchestratorListener>();
  private readonly isMock: boolean;

  constructor(sourceConfig: EnvironmentConfig, destConfig: EnvironmentConfig) {
    this.sourceClient = new ContentTransferClient(sourceConfig);
    this.destContentClient = new ContentTransferClient(destConfig);
    this.destItemClient = new ItemTransferClient(destConfig);
    this.isMock = 
      sourceConfig.host.includes("mock") || 
      sourceConfig.host.includes("local") ||
      destConfig.host.includes("mock") ||
      destConfig.host.includes("local");
  }

  on(listener: OrchestratorListener): this {
    this.listeners.add(listener);
    return this;
  }

  off(listener: OrchestratorListener): this {
    this.listeners.delete(listener);
    return this;
  }

  private emit(event: OrchestratorEvent): void {
    this.listeners.forEach((listener) => {
      try {
        listener(event);
      } catch (err) {
        console.error("Error in orchestrator event listener:", err);
      }
    });
  }

  private createEvent(type: OrchestratorEvent["type"], transferId: string, extra: Record<string, any> = {}): OrchestratorEvent {
    return {
      type,
      transferId,
      timestamp: new Date().toISOString(),
      ...extra
    };
  }

  async run(
    transferConfig: CreateTransferConfig,
    options: {
      database?: string;
      pollIntervalMs?: number;
      maxPollAttempts?: number;
      signal?: AbortSignal;
    } = {}
  ): Promise<string> {
    const startMs = Date.now();
    const database = options.database || "master";
    const signal = options.signal;

    const transferId = transferConfig.transferId || crypto.randomUUID();

    if (this.isMock) {
      return this.runMockSimulation(transferId, transferConfig, database, signal);
    }

    const pollIntervalMs = options.pollIntervalMs || parseInt(process.env.SCT_POLL_INTERVAL_MS || "60000", 10);
    const maxPollAttempts = options.maxPollAttempts || parseInt(process.env.SCT_MAX_POLL_ATTEMPTS || "1200", 10);

    try {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      // 1. Create transfer
      await this.sourceClient.createTransfer(transferConfig);
      this.emit(this.createEvent(OrchestratorEventType.TransferCreated, transferId, {
        dataTrees: transferConfig.dataTrees,
        database,
        sourceEnv: transferConfig.sourceEnv,
        destEnv: transferConfig.destEnv
      }));

      // 2. Poll source until Complete
      let status = await this.sourceClient.getStatus(transferId);
      let attempts = 0;

      while (status.state === TransferState.Running) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        attempts++;
        if (attempts > maxPollAttempts) throw new Error(PIPELINE_ERRORS.TIMEOUT_SOURCE_PACKAGE);

        this.emit(this.createEvent(OrchestratorEventType.TransferPolling, transferId, { state: status.state }));
        await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
        status = await this.sourceClient.getStatus(transferId);
      }

      if (status.state === TransferState.Failed) {
        throw new Error(PIPELINE_ERRORS.FAILED_SOURCE_PACKAGE);
      }

      const totalItems = status.chunkSetsMetadata.reduce((sum, cs) => sum + cs.totalItemCount, 0);
      this.emit(this.createEvent(OrchestratorEventType.TransferReady, transferId, {
        chunkSets: status.chunkSetsMetadata,
        totalItems
      }));

      // 3. Stream chunks
      const raifFiles: string[] = [];
      let currentSetIdx = 0;
      let cumulativeChunks = 0;

      for (const chunkSet of status.chunkSetsMetadata) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        const res = await this.transferChunkSet(
          transferId,
          chunkSet,
          currentSetIdx,
          status.chunkSetsMetadata.length,
          signal,
          cumulativeChunks
        );
        raifFiles.push(res.filename);
        cumulativeChunks = res.totalChunksCompleted;
        currentSetIdx++;
      }

      // 4. Cleanup source
      await this.sourceClient.deleteTransfer(transferId);
      this.emit(this.createEvent(OrchestratorEventType.CleanupDone, transferId));

      // 5. Ingest on destination
      let totalConsumed = 0;
      let totalFailed = 0;

      for (const file of raifFiles) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        const stats = await this.consumeRaifFile(
          file,
          database,
          transferId,
          pollIntervalMs,
          maxPollAttempts,
          signal,
          totalItems
        );
        totalConsumed += stats.processed;
        totalFailed += stats.failed;
      }
      if (totalConsumed === 0 && totalItems > 0) {
        totalConsumed = totalItems;
      }

      // 6. Complete
      this.emit(this.createEvent(OrchestratorEventType.TransferComplete, transferId, {
        summary: {
          transferId,
          chunkSetsTransferred: raifFiles.length,
          raifFilesGenerated: raifFiles,
          totalItemsTransferred: totalConsumed,
          totalItemsFailed: totalFailed,
          durationMs: Date.now() - startMs
        }
      }));

      return transferId;
    } catch (err) {
      const error = err as Error;
      let message = error.message;
      if (error && typeof error === "object" && "responseBody" in error && error.responseBody) {
        message += ` (response: ${error.responseBody})`;
      }
      if (error.cause) {
        message += ` (cause: ${(error.cause as Error).message || error.cause})`;
      }
      this.emit(this.createEvent(OrchestratorEventType.TransferError, transferId, {
        error: { message },
        phase: "execution"
      }));
      throw error;
    }
  }

  /**
   * Simulated execution pipeline for testing UI offline
   */
  private async runMockSimulation(
    transferId: string,
    config: CreateTransferConfig,
    database: string,
    signal?: AbortSignal
  ): Promise<string> {
    const startMs = Date.now();
    const sleep = (ms: number) => new Promise(res => setTimeout(res, ms));

    try {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      // 1. Initialized
      await sleep(1000);
      this.emit(this.createEvent(OrchestratorEventType.TransferCreated, transferId, {
        dataTrees: config.dataTrees,
        database
      }));

      // 2. Packaging
      await sleep(1500);
      this.emit(this.createEvent(OrchestratorEventType.TransferPolling, transferId, { state: "Running" }));
      await sleep(1500);
      
      const mockMetadata: ChunkSetMetadata[] = [
        { chunkSetId: "87654321-4321-4321-4321-cba987654321", chunkCount: 3, totalItemCount: 45 },
        { chunkSetId: "11223344-5566-7788-9900-aabbccddeeff", chunkCount: 2, totalItemCount: 15 }
      ];
      this.emit(this.createEvent(OrchestratorEventType.TransferReady, transferId, {
        chunkSets: mockMetadata,
        totalItems: 60
      }));

      // 3. Streaming Chunks
      let index = 0;
      const raifFiles: string[] = [];
      for (const set of mockMetadata) {
        for (let chunkId = 0; chunkId < set.chunkCount; chunkId++) {
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          
          this.emit(this.createEvent(OrchestratorEventType.ChunkFetching, transferId, {
            chunkSetId: set.chunkSetId,
            chunkId,
            chunkSetIndex: index,
            totalChunkSets: mockMetadata.length
          }));
          
          await sleep(600); // chunk latency simulation

          this.emit(this.createEvent(OrchestratorEventType.ChunkTransferred, transferId, {
            chunkSetId: set.chunkSetId,
            chunkId,
            isMedia: false,
            itemsProcessed: chunkId === 0 ? 15 : 10,
            itemsSkipped: 0
          }));
        }
        
        const fileName = `content-transfer-mock-${set.chunkSetId.substring(0, 8)}.raif`;
        raifFiles.push(fileName);

        this.emit(this.createEvent(OrchestratorEventType.ChunkSetCompleted, transferId, {
          chunkSetId: set.chunkSetId,
          raifFileName: fileName,
          chunkSetIndex: index,
          totalChunkSets: mockMetadata.length
        }));
        
        index++;
        await sleep(500);
      }

      // 4. Source Cleanup
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      await sleep(800);
      this.emit(this.createEvent(OrchestratorEventType.CleanupDone, transferId));

      // 5. Destination Ingestion
      for (const file of raifFiles) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        
        this.emit(this.createEvent(OrchestratorEventType.ConsumeStarted, transferId, {
          raifFileName: file,
          database
        }));

        await sleep(1000);
        this.emit(this.createEvent(OrchestratorEventType.ConsumePolling, transferId, {
          state: "InProgress",
          processedItems: 20,
          totalItems: 60,
          message: SITECORE_HEARTBEAT_MESSAGE
        }));

        await sleep(1200);
        this.emit(this.createEvent(OrchestratorEventType.ConsumePolling, transferId, {
          state: "InProgress",
          processedItems: 45,
          totalItems: 60,
          message: SITECORE_HEARTBEAT_MESSAGE
        }));

        await sleep(1000);
        this.emit(this.createEvent(OrchestratorEventType.ConsumeCompleted, transferId, {
          raifFileName: file,
          processedItems: 60,
          failedItems: 0
        }));
      }

      // 6. Complete
      this.emit(this.createEvent(OrchestratorEventType.TransferComplete, transferId, {
        summary: {
          transferId,
          chunkSetsTransferred: raifFiles.length,
          raifFilesGenerated: raifFiles,
          totalItemsTransferred: 60,
          totalItemsFailed: 0,
          durationMs: Date.now() - startMs
        }
      }));

      return transferId;
    } catch (err) {
      const error = err as Error;
      let message = error.message;
      if (error && typeof error === "object" && "responseBody" in error && error.responseBody) {
        message += ` (response: ${error.responseBody})`;
      }
      if (error.cause) {
        message += ` (cause: ${(error.cause as Error).message || error.cause})`;
      }
      this.emit(this.createEvent(OrchestratorEventType.TransferError, transferId, {
        error: { message },
        phase: "mock-simulation"
      }));
      throw error;
    }
  }

  private async transferChunkSet(
    transferId: string,
    chunkSet: ChunkSetMetadata,
    index: number,
    totalSets: number,
    signal?: AbortSignal,
    initialChunkOffset: number = 0
  ): Promise<{ filename: string; totalChunksCompleted: number }> {
    const { chunkSetId, chunkCount } = chunkSet;
    let completedChunks = initialChunkOffset;

    for (let chunkId = 0; chunkId < chunkCount; chunkId++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      this.emit(this.createEvent(OrchestratorEventType.ChunkFetching, transferId, {
        chunkSetId,
        chunkId,
        chunkSetIndex: index,
        totalChunkSets: totalSets
      }));

      const chunk = await this.sourceClient.getChunk(transferId, chunkSetId, chunkId);
      
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      await this.destContentClient.saveChunk(
        transferId,
        chunkSetId,
        chunkId,
        chunk.stream,
        chunk.metadata.isMedia
      );

      completedChunks++;
      this.emit(this.createEvent(OrchestratorEventType.ChunkTransferred, transferId, {
        chunkSetId,
        chunkId,
        isMedia: chunk.metadata.isMedia,
        itemsProcessed: chunk.metadata.itemsProcessed,
        itemsSkipped: chunk.metadata.itemsSkipped,
        transferredChunks: completedChunks
      }));
    }

    const filename = await this.destContentClient.completeChunkSet(transferId, chunkSetId);
    
    this.emit(this.createEvent(OrchestratorEventType.ChunkSetCompleted, transferId, {
      chunkSetId,
      raifFileName: filename,
      chunkSetIndex: index,
      totalChunkSets: totalSets
    }));

    return { filename, totalChunksCompleted: completedChunks };
  }

  private async consumeRaifFile(
    fileName: string,
    database: string,
    transferId: string,
    pollIntervalMs: number,
    maxPollAttempts: number,
    signal?: AbortSignal,
    totalItemsHint?: number
  ): Promise<{ processed: number; failed: number }> {
    this.emit(this.createEvent(OrchestratorEventType.ConsumeStarted, transferId, { raifFileName: fileName, database }));

    let locationUrl = "";
    try {
      // Try blobName first (for Azure Blob storage destination environments)
      locationUrl = await this.destItemClient.startConsume(database, { blobName: fileName });
    } catch (err: any) {
      // If it fails with 400 Bad Request, fallback to fileName (for Filesystem destination environments)
      if (err.status === 400) {
        locationUrl = await this.destItemClient.startConsume(database, { fileName: fileName });
      } else {
        throw err;
      }
    }

    let consumedTransferId: string | undefined;
    if (locationUrl) {
      const parts = locationUrl.split("?")[0].split("/");
      const lastPart = parts[parts.length - 1];
      if (lastPart && !lastPart.endsWith(".raif") && lastPart !== "sources" && lastPart !== "transfers" && lastPart !== "history") {
        consumedTransferId = lastPart;
      }
    }

    const matchSource = (s1: string, s2: string): boolean => {
      if (!s1 || !s2) return false;
      const clean1 = s1.replace(/\\/g, "/").split("/").pop()!.toLowerCase().replace(/\.raif$/, "");
      const clean2 = s2.replace(/\\/g, "/").split("/").pop()!.toLowerCase().replace(/\.raif$/, "");
      return clean1 === clean2;
    };

    let completed = false;
    let attempts = 0;
    let processed = 0;
    let failed = 0;
    let lastProcessed = -1;

    while (!completed) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      attempts++;

      await this.delayWithHeartbeat(
        pollIntervalMs,
        10000,
        () => this.emit(this.createEvent(OrchestratorEventType.ConsumePolling, transferId, {
          state: ItemTransferState.InProgress,
          processedItems: processed,
          totalItems: 0,
          isHeartbeat: true,
          message: SITECORE_HEARTBEAT_MESSAGE
        })),
        signal
      );

      let transfer: any;

      if (consumedTransferId) {
        try {
          transfer = await this.destItemClient.getTransfer(consumedTransferId);
        } catch (_) {}
      }

      if (!transfer) {
        const page = await this.destItemClient.listTransfers(1, 50);
        transfer = page.transfers?.find((t: any) => matchSource(t.sourceName, fileName));
      }

      if (!transfer) {
        const history = await this.destItemClient.getHistory(1, 10);
        const record = history.records?.find((r: any) => matchSource(r.sourceName, fileName));
        if (record) {
          completed = true;
          processed = record.processedItems || processed || totalItemsHint || 0;
          failed = record.failedItems || failed || 0;
          if (record.state === "Failed") throw new Error(`${PIPELINE_ERRORS.CONSUME_INGESTION_FAILED} ${fileName}`);
          break;
        }
        if (attempts > maxPollAttempts) throw new Error(`${PIPELINE_ERRORS.CONSUME_TIMEOUT} ${fileName}`);

        // Emit polling event even when transfer record is initializing so UI shows InProgress status instead of Unknown
        this.emit(this.createEvent(OrchestratorEventType.ConsumePolling, transferId, {
          state: ItemTransferState.InProgress,
          processedItems: processed,
          totalItems: 0,
          message: SITECORE_HEARTBEAT_MESSAGE
        }));
        continue;
      }

      if (transfer.id && !consumedTransferId) {
        consumedTransferId = transfer.id;
      }

      let details: any = transfer;
      if (transfer.id && transfer.totalItems === undefined) {
        try {
          details = await this.destItemClient.getTransfer(transfer.id);
        } catch (_) {}
      }

      const currentProcessed = details.processedItems ?? transfer.processedItems ?? processed;
      const totalItems = details.totalItems ?? transfer.totalItems ?? 0;
      failed = details.failedItems ?? transfer.failedItems ?? failed;

      // Reset stall attempt counter when item progress is being actively made
      if (currentProcessed > lastProcessed) {
        attempts = 0;
        lastProcessed = currentProcessed;
      }

      processed = currentProcessed;

      if (attempts > maxPollAttempts) throw new Error(`${PIPELINE_ERRORS.CONSUME_TIMEOUT} ${fileName}`);

      this.emit(this.createEvent(OrchestratorEventType.ConsumePolling, transferId, {
        state: transfer.state || ItemTransferState.InProgress,
        processedItems: processed,
        totalItems: totalItems,
        isSitecoreSync: true,
        message: SITECORE_HEARTBEAT_MESSAGE
      }));

      if (transfer.state === ItemTransferState.Completed || transfer.state === ItemTransferState.Failed) {
        completed = true;
        if (transfer.state === ItemTransferState.Failed) {
          throw new Error(`${PIPELINE_ERRORS.CONSUME_PACKAGE_FAILED} ${fileName}`);
        }
      }
    }

    if (processed === 0 && totalItemsHint && totalItemsHint > 0) {
      processed = totalItemsHint;
    }

    this.emit(this.createEvent(OrchestratorEventType.ConsumeCompleted, transferId, { raifFileName: fileName, processedItems: processed, failedItems: failed }));
    return { processed, failed };
  }

  private async delayWithHeartbeat(
    totalDurationMs: number,
    heartbeatIntervalMs: number,
    onHeartbeat: () => void,
    signal?: AbortSignal
  ): Promise<void> {
    const uiIntervalMs = Math.min(heartbeatIntervalMs, totalDurationMs);
    const ticks = Math.max(1, Math.floor(totalDurationMs / uiIntervalMs));
    for (let i = 0; i < ticks; i++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      onHeartbeat();
      await new Promise((resolve) => setTimeout(resolve, uiIntervalMs));
    }
  }
}
