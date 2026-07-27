"use client";

import React, { useState, useEffect, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { CheckCircle2, AlertCircle, Terminal, XCircle, ArrowLeft, FolderTree, Clock, Calendar, ArrowRight } from "lucide-react";

export default function TransferDetailPage() {
  const params = useParams();
  const router = useRouter();
  const transferId = params.id as string;

  const [state, setState] = useState<"running" | "completed" | "failed" | "cancelled">("running");
  const [events, setEvents] = useState<any[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [processedItems, setProcessedItems] = useState(0);
  const [dataTrees, setDataTrees] = useState<any[]>([]);
  const [database, setDatabase] = useState<string>("master");
  const [sourceEnv, setSourceEnv] = useState<string>("Dev");
  const [destEnv, setDestEnv] = useState<string>("QA");
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [completedAt, setCompletedAt] = useState<string | null>(null);

  const [currentStep, setCurrentStep] = useState(1);
  const [streamingProgress, setStreamingProgress] = useState({ current: 0, total: 0 });
  const [importingProgress, setImportingProgress] = useState({ current: 0, total: 0 });

  const logEndRef = useRef<HTMLDivElement>(null);

  // Setup EventSource with a robust Polling Fallback
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let fallbackInterval: NodeJS.Timeout | null = null;
    let sseActive = false;

    // Helper to process individual event transitions
    const handleEvent = (event: any) => {
      if (event.timestamp) {
        setStartedAt((prev) => prev || event.timestamp);
      }
      if (event.type === "transfer:created") {
        setCurrentStep(2);
        if (event.dataTrees) setDataTrees(event.dataTrees);
        if (event.database) setDatabase(event.database);
        if (event.sourceEnv) setSourceEnv(event.sourceEnv);
        if (event.destEnv) setDestEnv(event.destEnv);
      } else if (event.type === "transfer:ready") {
        setCurrentStep(3);
        setTotalItems(event.totalItems);
        const totalChunks = event.chunkSets.reduce((sum: number, cs: any) => sum + cs.chunkCount, 0);
        setStreamingProgress((prev) => ({ ...prev, total: totalChunks }));
      } else if (event.type === "chunk:transferred") {
        setStreamingProgress((prev) => ({
          ...prev,
          current: event.transferredChunks !== undefined ? event.transferredChunks : Math.min(prev.current + 1, prev.total)
        }));
      } else if (event.type === "consume:started") {
        setCurrentStep(4);
        if (event.database) setDatabase(event.database);
      } else if (event.type === "consume:polling") {
        setImportingProgress({
          current: event.processedItems,
          total: event.totalItems || totalItems,
        });
      } else if (event.type === "consume:completed") {
        setImportingProgress({
          current: event.processedItems,
          total: event.processedItems || totalItems,
        });
      } else if (event.type === "transfer:complete") {
        setCurrentStep(5);
        setState("completed");
        setCompletedAt(event.timestamp || new Date().toISOString());
        setProcessedItems(event.summary.totalItemsTransferred);
        setImportingProgress({
          current: event.summary.totalItemsTransferred,
          total: event.summary.totalItemsTransferred,
        });
      } else if (event.type === "transfer:error") {
        setState("failed");
        setCompletedAt(event.timestamp || new Date().toISOString());
      }
    };

    // 1. Try EventSource (SSE)
    try {
      eventSource = new EventSource(`/api/transfer?id=${transferId}&sse=true`);

      eventSource.onmessage = (e) => {
        sseActive = true;
        try {
          const event = JSON.parse(e.data);

          // Deduplicate events in visual list
          setEvents((prev) => {
            if (prev.some((existing) => existing.timestamp === event.timestamp && existing.type === event.type)) {
              return prev;
            }
            return [...prev, event];
          });

          handleEvent(event);

          if (event.type === "transfer:complete" || event.type === "transfer:error") {
            if (eventSource) eventSource.close();
            if (fallbackInterval) clearInterval(fallbackInterval);
          }
        } catch (err) {
          console.error("Error parsing SSE event:", err);
        }
      };

      eventSource.onerror = () => {
        // SSE closed or errored, let the polling fallback run
        if (eventSource) eventSource.close();
      };
    } catch (err) {
      console.error("SSE connection error:", err);
    }

    // 2. Setup Polling Fallback (Runs if SSE is blocked, buffered, or failed)
    fallbackInterval = setInterval(() => {
      if (!sseActive) {
        fetch(`/api/transfer?id=${transferId}`)
          .then((res) => res.json())
          .then((data) => {
            if (data) {
              if (data.sourceEnv) setSourceEnv(data.sourceEnv);
              if (data.destEnv) setDestEnv(data.destEnv);
              if (data.startedAt) setStartedAt(data.startedAt);
              if (data.completedAt) setCompletedAt(data.completedAt);
              if (data.dataTrees) setDataTrees(data.dataTrees);
              if (data.database) setDatabase(data.database);

              if (data.events) {
                setEvents(data.events);

                if (data.state === "completed") {
                  setState("completed");
                  setCurrentStep(5);
                  clearInterval(fallbackInterval!);
                } else if (data.state === "failed") {
                  setState("failed");
                  clearInterval(fallbackInterval!);
                }

                // Replay/update progress parameters
                data.events.forEach((ev: any) => handleEvent(ev));
              }
            }
          })
          .catch((err) => console.error("Status polling failed:", err));
      }
    }, 10000);

    return () => {
      if (eventSource) eventSource.close();
      if (fallbackInterval) clearInterval(fallbackInterval);
    };
  }, [transferId, totalItems]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events]);

  const handleCancel = async () => {
    if (!confirm("Are you sure you want to abort this content migration?")) return;

    try {
      const res = await fetch(`/api/transfer?id=${transferId}`, { method: "DELETE" });
      if (res.ok) {
        setState("cancelled");
        setCompletedAt(new Date().toISOString());
        setCurrentStep(0);
      }
    } catch (_) { }
  };

  const steps = [
    { num: 1, label: "Initialization" },
    { num: 2, label: "Packaging" },
    { num: 3, label: "Chunk Streaming" },
    { num: 4, label: "Destination Import" },
    { num: 5, label: "Verification" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => router.push("/")} className="text-slate-400 hover:text-slate-655 transition-all">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-800">Migration Live Monitor</h1>
            <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
              <span>ID: <code className="font-mono text-slate-700 font-semibold">{transferId}</code></span>
              <span>•</span>
              <span className="font-semibold text-indigo-600">{sourceEnv}</span>
              <span className="text-slate-400">➜</span>
              <span className="font-semibold text-purple-600">{destEnv}</span>
            </div>
          </div>
        </div>

        {state === "running" && (
          <button
            onClick={handleCancel}
            className="flex items-center gap-1.5 border border-rose-200 bg-rose-50 text-rose-600 text-xs px-3 py-1.5 rounded-lg hover:bg-rose-100 transition-colors font-semibold"
          >
            <XCircle className="w-3.5 h-3.5" />
            Abort Run
          </button>
        )}
      </div>

      {/* Environment Info & Start/Stop Execution Timestamps */}
      <div className="glow-card p-4 rounded-xl bg-white/80 border border-slate-200/60 flex flex-wrap items-center justify-between gap-4 shadow-2xs">
        <div className="flex items-center gap-6 flex-wrap text-xs">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-purple-50 rounded-lg">
              <ArrowRight className="w-4 h-4 text-purple-600" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Migration Environments</span>
              <div className="flex items-center gap-1.5 font-semibold text-xs mt-0.5">
                <span className="text-indigo-700 bg-indigo-50 border border-indigo-200/60 px-2 py-0.5 rounded font-bold">{sourceEnv}</span>
                <span className="text-slate-400 font-bold">➜</span>
                <span className="text-purple-700 bg-purple-50 border border-purple-200/60 px-2 py-0.5 rounded font-bold">{destEnv}</span>
              </div>
            </div>
          </div>

          <div className="h-8 w-px bg-slate-200/60 hidden sm:block"></div>

          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-50 rounded-lg">
              <Calendar className="w-4 h-4 text-indigo-600" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Start Date &amp; Time</span>
              <span className="font-semibold text-slate-800">
                {startedAt ? new Date(startedAt).toLocaleString() : "Initializing..."}
              </span>
            </div>
          </div>

          <div className="h-8 w-px bg-slate-200/60 hidden sm:block"></div>

          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-emerald-50 rounded-lg">
              <Clock className="w-4 h-4 text-emerald-600" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Stop Date &amp; Time</span>
              <span className="font-semibold text-slate-800">
                {completedAt
                  ? new Date(completedAt).toLocaleString()
                  : state === "running"
                    ? "In Progress..."
                    : state === "cancelled"
                      ? "Aborted"
                      : "—"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-400">Status:</span>
          {state === "running" && (
            <span className="flex items-center gap-1.5 text-xs text-amber-700 font-bold bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full animate-pulse">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping"></span>
              Active
            </span>
          )}
          {state === "completed" && (
            <span className="flex items-center gap-1 text-xs text-emerald-700 font-bold bg-emerald-55 border border-emerald-200 px-2.5 py-1 rounded-full">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              Success
            </span>
          )}
          {(state === "failed" || state === "cancelled") && (
            <span className="flex items-center gap-1 text-xs text-rose-700 font-bold bg-rose-55 border border-rose-200 px-2.5 py-1 rounded-full">
              <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
              {state === "cancelled" ? "Aborted" : "Failed"}
            </span>
          )}
        </div>
      </div>

      {/* Wizard timeline */}
      <div className="glow-card p-6 rounded-xl bg-white/80">
        <div className="relative flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-6 lg:gap-0 pl-4 lg:pl-0">
          {/* Vertical connection line for mobile */}
          <div className="absolute left-9 top-4 bottom-4 w-0.5 bg-slate-200/50 z-0 lg:hidden"></div>

          {/* Horizontal connection line for desktop */}
          <div className="absolute top-1/2 left-0 right-0 h-0.5 bg-slate-200/50 -translate-y-1/2 z-0 hidden lg:block"></div>

          {steps.map((s) => {
            const isCompleted = currentStep > s.num || state === "completed";
            const isActive = currentStep === s.num && state === "running";

            return (
              <div key={s.num} className="flex flex-row lg:flex-col items-center z-10 gap-4 lg:gap-2">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm transition-all shrink-0 ${isCompleted
                    ? "bg-emerald-600 text-white shadow-sm"
                    : isActive
                      ? "bg-indigo-500 text-white border-2 border-white animate-pulse shadow-md"
                      : "bg-slate-100 text-slate-400 border border-slate-200/70"
                    }`}
                >
                  {isCompleted ? <CheckCircle2 className="w-5 h-5" /> : s.num}
                </div>
                <span
                  className={`text-xs font-bold text-left lg:text-center ${isActive ? "text-indigo-600" : isCompleted ? "text-emerald-600" : "text-slate-400"
                    }`}
                >
                  {s.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Target Migration Item Paths Scope */}
      {dataTrees && dataTrees.length > 0 && (
        <div className="glow-card p-5 rounded-xl bg-white/80 space-y-3 border border-slate-200/60 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700 uppercase tracking-wider">
              <FolderTree className="w-4 h-4 text-indigo-600" />
              Target Migration Paths ({dataTrees.length})
            </div>
            {database && (
              <span className="text-xs bg-indigo-50 text-indigo-700 font-medium px-2.5 py-1 rounded-md border border-indigo-100">
                Target DB: <strong className="font-semibold">{database}</strong>
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2.5">
            {dataTrees.map((tree: any, idx: number) => (
              <div key={idx} className="flex items-center gap-2 bg-slate-50 border border-slate-200/80 px-3 py-1.5 rounded-lg text-xs font-mono text-slate-800 shadow-2xs">
                <span className="font-semibold text-indigo-600">{tree.itemPath}</span>
                {tree.scope && (
                  <span className="text-[10px] bg-indigo-100/80 text-indigo-700 px-1.5 py-0.5 rounded font-sans font-medium">
                    {tree.scope}
                  </span>
                )}
                {tree.mergeStrategy && (
                  <span className="text-[10px] bg-slate-200/80 text-slate-600 px-1.5 py-0.5 rounded font-sans font-medium">
                    {tree.mergeStrategy}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pipeline metrics */}
      <div className="grid md:grid-cols-3 gap-6">
        <div className="glow-card p-6 rounded-xl md:col-span-2 space-y-6 bg-white/80">
          <h2 className="text-lg font-bold text-slate-800">Pipeline Workloads</h2>

          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-slate-500 font-medium">Stream Chunks (Source ➜ Dest)</span>
              <span className="font-bold text-slate-700">
                {streamingProgress.current} / {streamingProgress.total} Chunks
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
              <div
                className="bg-indigo-600 h-full transition-all duration-300"
                style={{
                  width: `${(streamingProgress.current / (streamingProgress.total || 1)) * 100}%`,
                }}
              ></div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-slate-500 font-medium">Destination DB Import</span>
              <span className="font-bold text-slate-700">
                {state === "completed"
                  ? `${processedItems || importingProgress.current || totalItems} Items Imported`
                  : state === "failed" || state === "cancelled"
                    ? "Import Stopped"
                    : "Import In Progress..."}
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
              <div
                className={`h-full transition-all duration-500 ${
                  state === "completed"
                    ? "bg-emerald-500 w-full"
                    : state === "failed" || state === "cancelled"
                      ? "bg-rose-500 w-full"
                      : "bg-emerald-500 w-full animate-pulse opacity-75"
                }`}
              ></div>
            </div>
          </div>
        </div>

        {/* State details */}
        <div className="glow-card p-6 rounded-xl bg-white/80 flex flex-col justify-between">
          <div className="space-y-4">
            <span className="text-slate-400 text-xs font-semibold uppercase">Pipeline Status</span>

            {state === "running" && (
              <div className="flex items-center gap-3 text-amber-600 font-bold text-lg">
                <div className="w-3.5 h-3.5 rounded-full bg-amber-500 animate-ping"></div>
                Syncing Environment Data
              </div>
            )}
            {state === "completed" && (
              <div className="flex items-center gap-2 text-emerald-600 font-bold text-lg">
                <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                Completed
              </div>
            )}
            {state === "failed" && (
              <div className="flex items-center gap-2 text-rose-600 font-bold text-lg">
                <AlertCircle className="w-6 h-6 text-rose-600" />
                Execution Failed
              </div>
            )}
            {state === "cancelled" && (
              <div className="flex items-center gap-2 text-slate-500 font-bold text-lg">
                <XCircle className="w-6 h-6 text-slate-400" />
                Pipeline Aborted
              </div>
            )}

            <div className="text-xs space-y-1 text-slate-500">
              <div>Total items packaged: <span className="text-slate-800 font-medium">{totalItems || "Calculating..."}</span></div>
              {state === "completed" && (
                <div>Total items imported: <span className="text-slate-800 font-medium">{processedItems}</span></div>
              )}
            </div>
          </div>

          {state === "completed" && (
            <button
              onClick={() => router.push("/history")}
              className="mt-6 w-full text-center bg-slate-50 hover:bg-slate-100 text-slate-700 text-sm font-semibold py-2 rounded-lg transition-all border border-slate-200/60"
            >
              View Ingestion Audit Log
            </button>
          )}
        </div>
      </div>

      {/* Terminal log widget */}
      <div className="glow-card rounded-xl overflow-hidden flex flex-col bg-white/80">
        <div className="bg-slate-50/50 px-4 py-3 border-b border-slate-200/50 flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Terminal className="w-4 h-4 text-indigo-500" />
            Execution Pipeline Events
          </div>
        </div>

        <div className="bg-slate-900 p-4 h-64 overflow-y-auto font-mono text-xs text-slate-300 space-y-2">
          {events.length === 0 && (
            <div className="text-slate-500 italic">Waiting for event stream connectivity...</div>
          )}
          {events.filter((e) => !e.isHeartbeat).map((e, idx) => (
            <div key={idx} className="flex gap-4">
              <span className="text-slate-500">{new Date(e.timestamp).toLocaleTimeString()}</span>
              {e.type === "transfer:created" && (
                <span className="text-cyan-400">Initialized content transfer operation.</span>
              )}
              {e.type === "transfer:polling" && (
                <span className="text-slate-400">Source server packaging content assets... State: {e.state}</span>
              )}
              {e.type === "transfer:ready" && (
                <span className="text-emerald-400 font-semibold">Source packaging complete. Discovered {e.chunkSets.length} chunkset(s).</span>
              )}
              {e.type === "chunk:fetching" && (
                <span className="text-slate-400">Streaming chunk {e.chunkId} of chunkset {e.chunkSetId}...</span>
              )}
              {e.type === "chunk:transferred" && (
                <span className="text-slate-400">Uploaded chunk {e.chunkId}</span>
              )}
              {e.type === "chunkset:completed" && (
                <span className="text-emerald-400">Chunkset complete. Created destination .raif: {e.raifFileName}</span>
              )}
              {e.type === "cleanup:done" && (
                <span className="text-slate-550">Source side workspace cleanup completed.</span>
              )}
              {e.type === "consume:started" && (
                <span className="text-amber-400 font-semibold">Began import process on destination server for file: {e.raifFileName} into database '{e.database}'</span>
              )}
              {e.type === "consume:polling" && (
                <span className="text-cyan-300 font-semibold">⚡ [Sitecore API Sync 60s] Synced status with destination Sitecore API. State: {e.state}</span>
              )}
              {e.type === "consume:completed" && (
                <span className="text-emerald-400 font-semibold">Import complete! Items Processed: {e.processedItems}, Failures: {e.failedItems}</span>
              )}
              {e.type === "transfer:complete" && (
                <span className="text-emerald-400 font-bold">Migration pipeline finished! Successfully imported {e.summary.totalItemsTransferred} items.</span>
              )}
              {e.type === "transfer:error" && (
                <span className="text-rose-400 font-bold">Error in phase '{e.phase}': {e.error.message}</span>
              )}
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      </div>
    </div>
  );
}
