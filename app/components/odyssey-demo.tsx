"use client";

import { useEffect, useRef, useState, useCallback } from "react";

type ConnectionStatus =
  | "disconnected"
  | "authenticating"
  | "connecting"
  | "reconnecting"
  | "connected"
  | "failed";

type Tab = "interactive" | "simulate" | "recordings";

interface ScriptEntry {
  timestamp_ms: number;
  type: "start" | "interact" | "end";
  prompt: string;
}

interface Recording {
  stream_id: string;
  video_url: string | null;
  thumbnail_url: string | null;
  duration_seconds: number | null;
  width: number;
  height: number;
}

export default function OdysseyDemo() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const clientRef = useRef<any>(null);

  const [apiKey, setApiKey] = useState(
    process.env.NEXT_PUBLIC_ODYSSEY_API_KEY || ""
  );
  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [streamId, setStreamId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [interactPrompt, setInteractPrompt] = useState("");
  const [portrait, setPortrait] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<Tab>("interactive");
  const [error, setError] = useState<string | null>(null);

  // Simulate state
  const [scriptEntries, setScriptEntries] = useState<ScriptEntry[]>([
    { timestamp_ms: 0, type: "start", prompt: "A cat sitting on a windowsill" },
    { timestamp_ms: 3000, type: "interact", prompt: "The cat is stretching" },
    { timestamp_ms: 6000, type: "interact", prompt: "The cat is yawning" },
    { timestamp_ms: 9000, type: "end", prompt: "" },
  ]);
  const [simJobId, setSimJobId] = useState<string | null>(null);
  const [simStatus, setSimStatus] = useState<string | null>(null);

  // Recordings state
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [loadingRecordings, setLoadingRecordings] = useState(false);

  const addLog = useCallback((msg: string) => {
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [`[${time}] ${msg}`, ...prev].slice(0, 100));
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (clientRef.current) {
        clientRef.current.disconnect();
      }
    };
  }, []);

  const handleConnect = async () => {
    if (!apiKey || apiKey === "ody_your_api_key_here") {
      setError("Please enter a valid API key");
      return;
    }
    setError(null);

    try {
      const { Odyssey } = await import("@odysseyml/odyssey");
      const client = new Odyssey({ apiKey });
      clientRef.current = client;

      addLog("Connecting to Odyssey...");
      setStatus("connecting");

      const mediaStream = await client.connect({
        onConnected: () => {
          setStatus("connected");
          addLog("Connected successfully");
        },
        onDisconnected: () => {
          setStatus("disconnected");
          setIsStreaming(false);
          setStreamId(null);
          addLog("Disconnected");
        },
        onStreamStarted: (id: string) => {
          setStreamId(id);
          setIsStreaming(true);
          addLog(`Stream started: ${id}`);
        },
        onStreamEnded: () => {
          setIsStreaming(false);
          addLog("Stream ended");
        },
        onInteractAcknowledged: (p: string) => {
          addLog(`Interaction acknowledged: "${p}"`);
        },
        onStreamError: (reason: string, message: string) => {
          addLog(`Stream error: ${reason} - ${message}`);
          setError(`${reason}: ${message}`);
        },
        onStatusChange: (s: ConnectionStatus, message?: string) => {
          setStatus(s);
          addLog(`Status: ${s}${message ? ` - ${message}` : ""}`);
        },
        onError: (err: Error, fatal: boolean) => {
          addLog(`Error${fatal ? " (fatal)" : ""}: ${err.message}`);
          setError(err.message);
          if (fatal) {
            setStatus("failed");
          }
        },
      });

      if (videoRef.current && mediaStream) {
        videoRef.current.srcObject = mediaStream;
        addLog("Video stream attached");
      }
    } catch (err: any) {
      setError(err.message || "Failed to connect");
      addLog(`Connection failed: ${err.message}`);
      setStatus("failed");
    }
  };

  const handleDisconnect = () => {
    if (clientRef.current) {
      clientRef.current.disconnect();
      clientRef.current = null;
      setStatus("disconnected");
      setIsStreaming(false);
      setStreamId(null);
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      addLog("Disconnected");
    }
  };

  const handleStartStream = async () => {
    if (!clientRef.current || !prompt.trim()) return;

    try {
      addLog(`Starting stream: "${prompt}"`);
      const options: any = {
        prompt: prompt.trim(),
        portrait,
      };
      if (imageFile) {
        options.image = imageFile;
        addLog(`With image: ${imageFile.name}`);
      }
      const id = await clientRef.current.startStream(options);
      setStreamId(id);
      addLog(`Stream ID: ${id}`);
    } catch (err: any) {
      addLog(`Start stream failed: ${err.message}`);
      setError(err.message);
    }
  };

  const handleInteract = async () => {
    if (!clientRef.current || !interactPrompt.trim()) return;

    try {
      addLog(`Interacting: "${interactPrompt}"`);
      await clientRef.current.interact({ prompt: interactPrompt.trim() });
      setInteractPrompt("");
    } catch (err: any) {
      addLog(`Interact failed: ${err.message}`);
      setError(err.message);
    }
  };

  const handleEndStream = async () => {
    if (!clientRef.current) return;

    try {
      await clientRef.current.endStream();
      setIsStreaming(false);
      addLog("Stream ended");
    } catch (err: any) {
      addLog(`End stream failed: ${err.message}`);
    }
  };

  // --- Simulate ---
  const handleSimulate = async () => {
    if (!clientRef.current) return;

    const script = scriptEntries.map((entry) => {
      if (entry.type === "start") {
        return { timestamp_ms: entry.timestamp_ms, start: { prompt: entry.prompt } };
      } else if (entry.type === "interact") {
        return { timestamp_ms: entry.timestamp_ms, interact: { prompt: entry.prompt } };
      } else {
        return { timestamp_ms: entry.timestamp_ms, end: {} };
      }
    });

    try {
      addLog("Starting simulation...");
      const job = await clientRef.current.simulate({ script, portrait });
      setSimJobId(job.job_id);
      setSimStatus("pending");
      addLog(`Simulation job created: ${job.job_id}`);
      pollSimStatus(job.job_id);
    } catch (err: any) {
      addLog(`Simulate failed: ${err.message}`);
      setError(err.message);
    }
  };

  const pollSimStatus = async (jobId: string) => {
    if (!clientRef.current) return;

    const poll = async () => {
      try {
        const detail = await clientRef.current.getSimulateStatus(jobId);
        setSimStatus(detail.status);
        addLog(`Simulation status: ${detail.status}`);

        if (detail.status === "pending" || detail.status === "running") {
          setTimeout(poll, 5000);
        } else if (detail.status === "completed") {
          addLog("Simulation completed!");
          if (detail.streams) {
            for (const stream of detail.streams) {
              const rec = await clientRef.current.getRecording(stream.stream_id);
              addLog(`Recording available: ${rec.video_url ? "yes" : "no"}`);
            }
          }
        } else {
          addLog(`Simulation ended with status: ${detail.status}`);
        }
      } catch (err: any) {
        addLog(`Poll failed: ${err.message}`);
      }
    };

    setTimeout(poll, 3000);
  };

  const addScriptEntry = () => {
    const lastMs = scriptEntries.length > 0
      ? scriptEntries[scriptEntries.length - 1].timestamp_ms
      : 0;
    setScriptEntries([
      ...scriptEntries,
      { timestamp_ms: lastMs + 3000, type: "interact", prompt: "" },
    ]);
  };

  const removeScriptEntry = (index: number) => {
    setScriptEntries(scriptEntries.filter((_, i) => i !== index));
  };

  const updateScriptEntry = (
    index: number,
    field: keyof ScriptEntry,
    value: any
  ) => {
    const updated = [...scriptEntries];
    (updated[index] as any)[field] = value;
    setScriptEntries(updated);
  };

  // --- Recordings ---
  const handleLoadRecordings = async () => {
    if (!clientRef.current) return;
    setLoadingRecordings(true);

    try {
      const res = await clientRef.current.listStreamRecordings({ limit: 20 });
      setRecordings(res.recordings || res.data || []);
      addLog(`Loaded ${(res.recordings || res.data || []).length} recordings`);
    } catch (err: any) {
      addLog(`Load recordings failed: ${err.message}`);
      setError(err.message);
    } finally {
      setLoadingRecordings(false);
    }
  };

  const isConnected = status === "connected";

  const statusColor: Record<ConnectionStatus, string> = {
    disconnected: "bg-zinc-500",
    authenticating: "bg-yellow-500",
    connecting: "bg-yellow-500",
    reconnecting: "bg-yellow-500",
    connected: "bg-emerald-500",
    failed: "bg-red-500",
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800 px-6 py-4">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold tracking-tight">
              Odyssey<span className="text-violet-400">LM</span> Demo
            </h1>
            <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-xs text-zinc-400">
              v2 Pro
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`h-2.5 w-2.5 rounded-full ${statusColor[status]}`}
            />
            <span className="text-sm capitalize text-zinc-400">{status}</span>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl p-6">
        {/* API Key + Connection */}
        <div className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label className="mb-1.5 block text-sm font-medium text-zinc-400">
                API Key
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="ody_your_api_key_here"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                disabled={isConnected}
              />
            </div>
            {!isConnected ? (
              <button
                onClick={handleConnect}
                disabled={status === "connecting"}
                className="rounded-lg bg-violet-600 px-6 py-2 text-sm font-medium text-white transition hover:bg-violet-500 disabled:opacity-50"
              >
                {status === "connecting" ? "Connecting..." : "Connect"}
              </button>
            ) : (
              <button
                onClick={handleDisconnect}
                className="rounded-lg bg-red-600/80 px-6 py-2 text-sm font-medium text-white transition hover:bg-red-500"
              >
                Disconnect
              </button>
            )}
          </div>
          {error && (
            <p className="mt-2 text-sm text-red-400">{error}</p>
          )}
        </div>

        <div className="grid gap-6 lg:grid-cols-5">
          {/* Left: Video + Controls */}
          <div className="lg:col-span-3 space-y-4">
            {/* Video Player */}
            <div className="relative overflow-hidden rounded-xl border border-zinc-800 bg-black">
              <div
                className={`aspect-video ${
                  portrait ? "aspect-[9/16] max-h-[500px] mx-auto" : ""
                }`}
              >
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-full w-full object-contain"
                />
                {!isStreaming && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <p className="text-zinc-600 text-sm">
                      {isConnected
                        ? "Ready - Start a stream to see video"
                        : "Connect to begin"}
                    </p>
                  </div>
                )}
              </div>
              {streamId && (
                <div className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-xs text-zinc-400">
                  Stream: {streamId.slice(0, 12)}...
                </div>
              )}
            </div>

            {/* Tabs */}
            <div className="flex gap-1 rounded-lg bg-zinc-900 p-1">
              {(["interactive", "simulate", "recordings"] as Tab[]).map(
                (tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize transition ${
                      activeTab === tab
                        ? "bg-zinc-700 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab}
                  </button>
                )
              )}
            </div>

            {/* Interactive Tab */}
            {activeTab === "interactive" && (
              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
                {/* Orientation Toggle */}
                <div className="flex items-center gap-3">
                  <label className="text-sm text-zinc-400">Orientation:</label>
                  <button
                    onClick={() => setPortrait(false)}
                    className={`rounded px-3 py-1 text-xs font-medium transition ${
                      !portrait
                        ? "bg-violet-600 text-white"
                        : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Landscape
                  </button>
                  <button
                    onClick={() => setPortrait(true)}
                    className={`rounded px-3 py-1 text-xs font-medium transition ${
                      portrait
                        ? "bg-violet-600 text-white"
                        : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Portrait
                  </button>
                </div>

                {/* Start Stream */}
                {!isStreaming ? (
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-zinc-300">
                      Start Prompt
                    </label>
                    <textarea
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder="A majestic eagle soaring over snow-capped mountains, cinematic, golden hour lighting"
                      rows={3}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                      disabled={!isConnected}
                    />
                    {/* Image upload */}
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-zinc-400">
                        Image (optional):
                      </label>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) =>
                          setImageFile(e.target.files?.[0] || null)
                        }
                        className="text-xs text-zinc-400 file:mr-2 file:rounded file:border-0 file:bg-zinc-700 file:px-2 file:py-1 file:text-xs file:text-zinc-300"
                        disabled={!isConnected}
                      />
                    </div>
                    <button
                      onClick={handleStartStream}
                      disabled={!isConnected || !prompt.trim()}
                      className="w-full rounded-lg bg-violet-600 py-2 text-sm font-medium text-white transition hover:bg-violet-500 disabled:opacity-40"
                    >
                      Start Stream
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-zinc-300">
                      Interact
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={interactPrompt}
                        onChange={(e) => setInteractPrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleInteract();
                        }}
                        placeholder="The eagle is diving towards a lake..."
                        className="flex-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                      />
                      <button
                        onClick={handleInteract}
                        disabled={!interactPrompt.trim()}
                        className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-violet-500 disabled:opacity-40"
                      >
                        Send
                      </button>
                    </div>
                    <button
                      onClick={handleEndStream}
                      className="w-full rounded-lg border border-red-800 bg-red-900/30 py-2 text-sm font-medium text-red-400 transition hover:bg-red-900/50"
                    >
                      End Stream
                    </button>
                  </div>
                )}

                {/* Prompt tips */}
                <div className="rounded-lg bg-zinc-800/50 p-3">
                  <p className="mb-2 text-xs font-medium text-zinc-400">
                    Prompt Tips
                  </p>
                  <ul className="space-y-1 text-xs text-zinc-500">
                    <li>
                      Include subject, action, environment, and style
                    </li>
                    <li>
                      Use stative language for interactions (&quot;is wearing&quot; not &quot;puts on&quot;)
                    </li>
                    <li>
                      Styles: &quot;cinematic&quot;, &quot;anime&quot;, &quot;pixel art&quot;, &quot;photorealistic&quot;
                    </li>
                    <li>
                      Camera: &quot;aerial view&quot;, &quot;close-up&quot;, &quot;wide shot&quot;
                    </li>
                  </ul>
                </div>
              </div>
            )}

            {/* Simulate Tab */}
            {activeTab === "simulate" && (
              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium text-zinc-300">
                    Simulation Script
                  </h3>
                  <button
                    onClick={addScriptEntry}
                    className="rounded bg-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-600"
                  >
                    + Add Entry
                  </button>
                </div>

                <div className="max-h-64 space-y-2 overflow-y-auto">
                  {scriptEntries.map((entry, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-2 rounded-lg bg-zinc-800 p-2"
                    >
                      <input
                        type="number"
                        value={entry.timestamp_ms}
                        onChange={(e) =>
                          updateScriptEntry(
                            i,
                            "timestamp_ms",
                            parseInt(e.target.value) || 0
                          )
                        }
                        className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300"
                        placeholder="ms"
                      />
                      <select
                        value={entry.type}
                        onChange={(e) =>
                          updateScriptEntry(i, "type", e.target.value)
                        }
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300"
                      >
                        <option value="start">Start</option>
                        <option value="interact">Interact</option>
                        <option value="end">End</option>
                      </select>
                      {entry.type !== "end" && (
                        <input
                          value={entry.prompt}
                          onChange={(e) =>
                            updateScriptEntry(i, "prompt", e.target.value)
                          }
                          placeholder="Prompt..."
                          className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 placeholder-zinc-600"
                        />
                      )}
                      <button
                        onClick={() => removeScriptEntry(i)}
                        className="text-xs text-zinc-500 hover:text-red-400"
                      >
                        x
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  onClick={handleSimulate}
                  disabled={!isConnected || scriptEntries.length === 0}
                  className="w-full rounded-lg bg-violet-600 py-2 text-sm font-medium text-white transition hover:bg-violet-500 disabled:opacity-40"
                >
                  Run Simulation
                </button>

                {simJobId && (
                  <div className="rounded-lg bg-zinc-800 p-3 text-xs">
                    <p className="text-zinc-400">
                      Job: <span className="text-zinc-200">{simJobId}</span>
                    </p>
                    <p className="text-zinc-400">
                      Status:{" "}
                      <span
                        className={`font-medium ${
                          simStatus === "completed"
                            ? "text-emerald-400"
                            : simStatus === "failed"
                            ? "text-red-400"
                            : "text-yellow-400"
                        }`}
                      >
                        {simStatus}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Recordings Tab */}
            {activeTab === "recordings" && (
              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
                <button
                  onClick={handleLoadRecordings}
                  disabled={!isConnected || loadingRecordings}
                  className="w-full rounded-lg bg-zinc-700 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-600 disabled:opacity-40"
                >
                  {loadingRecordings ? "Loading..." : "Load Recordings"}
                </button>

                {recordings.length === 0 ? (
                  <p className="py-6 text-center text-sm text-zinc-500">
                    No recordings yet. Start a stream first.
                  </p>
                ) : (
                  <div className="max-h-80 space-y-2 overflow-y-auto">
                    {recordings.map((rec) => (
                      <div
                        key={rec.stream_id}
                        className="flex items-center gap-3 rounded-lg bg-zinc-800 p-3"
                      >
                        {rec.thumbnail_url && (
                          <img
                            src={rec.thumbnail_url}
                            alt="Thumbnail"
                            className="h-12 w-20 rounded object-cover"
                          />
                        )}
                        <div className="flex-1 text-xs">
                          <p className="text-zinc-300">
                            {rec.stream_id.slice(0, 16)}...
                          </p>
                          <p className="text-zinc-500">
                            {rec.duration_seconds
                              ? `${rec.duration_seconds.toFixed(1)}s`
                              : "N/A"}{" "}
                            / {rec.width}x{rec.height}
                          </p>
                        </div>
                        {rec.video_url && (
                          <a
                            href={rec.video_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded bg-violet-600 px-2 py-1 text-xs text-white hover:bg-violet-500"
                          >
                            Watch
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Logs */}
          <div className="lg:col-span-2">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900">
              <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
                <h3 className="text-sm font-medium text-zinc-300">
                  Event Log
                </h3>
                <button
                  onClick={() => setLogs([])}
                  className="text-xs text-zinc-500 hover:text-zinc-300"
                >
                  Clear
                </button>
              </div>
              <div className="h-[500px] overflow-y-auto p-3 font-mono text-xs">
                {logs.length === 0 ? (
                  <p className="text-zinc-600">
                    Events will appear here...
                  </p>
                ) : (
                  logs.map((log, i) => (
                    <div
                      key={i}
                      className="border-b border-zinc-800/50 py-1.5 text-zinc-400"
                    >
                      {log}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Quick Info */}
            <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
              <h3 className="mb-2 text-sm font-medium text-zinc-300">
                Connection Info
              </h3>
              <div className="space-y-1 text-xs text-zinc-500">
                <p>
                  Status:{" "}
                  <span className="text-zinc-300 capitalize">{status}</span>
                </p>
                <p>
                  Streaming:{" "}
                  <span className="text-zinc-300">
                    {isStreaming ? "Yes" : "No"}
                  </span>
                </p>
                <p>
                  Orientation:{" "}
                  <span className="text-zinc-300">
                    {portrait ? "Portrait (704x1280)" : "Landscape (1280x704)"}
                  </span>
                </p>
                {streamId && (
                  <p>
                    Stream ID:{" "}
                    <span className="text-zinc-300 break-all">{streamId}</span>
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
