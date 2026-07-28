// ---------------------------------------------------------------------------
// Shared System Messages & Constants
// ---------------------------------------------------------------------------

export enum PipelineState {
  Running = "running",
  Completed = "completed",
  Failed = "failed",
  Cancelled = "cancelled",
}

export const DEFAULT_DATABASE = "master";

export const DATABASES = {
  MASTER: "master",
  WEB: "web",
} as const;

export const HTTP_HEADERS = {
  X_AUTH_PASSWORD: "x-auth-password",
  CONTENT_TYPE: "Content-Type",
  APPLICATION_JSON: "application/json",
} as const;

export const ABORT_ERRORS = {
  NAME: "AbortError",
  MESSAGE: "Aborted",
} as const;

export function createAbortError(): DOMException {
  return new DOMException(ABORT_ERRORS.MESSAGE, ABORT_ERRORS.NAME);
}

export const PIPELINE_DEFAULTS = {
  POLL_INTERVAL_MS: 60000,
  MAX_POLL_ATTEMPTS: 1200,
  HEARTBEAT_INTERVAL_MS: 10000,
} as const;

export const SITECORE_HEARTBEAT_MESSAGE =
  "For Large dataset - you don't have to wait here. Sitecore creates items well before it marks the process complete. So, you might want to verify it after sometime in Sitecore AI. We will update the status to complete when Sitecore AI marks it complete";

export const PIPELINE_MESSAGES = {
  TRANSFER_CREATED: "Initialized content transfer operation.",
  TRANSFER_POLLING: "Source server packaging content assets...",
  TRANSFER_READY: "Source packaging complete.",
  CLEANUP_DONE: "Source side workspace cleanup completed.",
  CONSUME_STARTED: "Began import process on destination server for file:",
  CONSUME_POLLING: "Synced status with destination Sitecore API.",
  CONSUME_COMPLETED: "Import complete!",
  TRANSFER_COMPLETE: "Migration pipeline finished!",
  WAITING_STREAM: "Waiting for event stream connectivity...",
  SITECORE_HEARTBEAT: SITECORE_HEARTBEAT_MESSAGE,
} as const;

export const PIPELINE_ERRORS = {
  TIMEOUT_SOURCE_PACKAGE: "Timeout waiting for source to package content.",
  FAILED_SOURCE_PACKAGE: "Content packaging failed on source environment.",
  CONSUME_TIMEOUT: "Consume timeout for:",
  CONSUME_INGESTION_FAILED: "Inward ingestion failed for source:",
  CONSUME_PACKAGE_FAILED: "Inward ingestion failed for package:",
} as const;

export const MESSAGES = {
  SITECORE_HEARTBEAT: SITECORE_HEARTBEAT_MESSAGE,
  PIPELINE: PIPELINE_MESSAGES,
  ERRORS: PIPELINE_ERRORS,
} as const;
