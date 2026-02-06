"use client";

import { useState, useRef, useEffect, useCallback } from "react";

type Phase =
  | "input"
  | "generating"
  | "review"
  | "simulating"
  | "completed"
  | "error";

type SceneStatus = "pending" | "simulating" | "completed" | "failed";

interface Scene {
  title: string;
  prompt: string;
  narration: string;
  duration_ms: number;
}

export default function Home() {
  const [phase, setPhase] = useState<Phase>("input");
  const [article, setArticle] = useState("");
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [error, setError] = useState("");
  const [retryFrom, setRetryFrom] = useState<Phase>("input");

  // Simulation progress
  const [sceneStatuses, setSceneStatuses] = useState<SceneStatus[]>([]);
  const [currentSceneIndex, setCurrentSceneIndex] = useState(0);
  const [simDetail, setSimDetail] = useState("");

  // Video + Audio playback
  const [videoUrls, setVideoUrls] = useState<string[]>([]);
  const [audioUrls, setAudioUrls] = useState<string[]>([]);
  const [activeVideoIndex, setActiveVideoIndex] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioEndedRef = useRef(true);

  const clientRef = useRef<any>(null);
  const abortedRef = useRef(false);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortedRef.current = true;
      if (clientRef.current) {
        clientRef.current.disconnect();
        clientRef.current = null;
      }
    };
  }, []);

  const showError = useCallback((msg: string, retry: Phase) => {
    setError(msg);
    setRetryFrom(retry);
    setPhase("error");
  }, []);

  // --- Phase 1: Generate scenes from article ---
  const handleGenerate = async () => {
    setPhase("generating");
    try {
      const res = await fetch("/api/generate-script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ article: article.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate script");
      }
      setScenes(data.scenes);
      setPhase("review");
    } catch (err: any) {
      showError(err.message || "Failed to generate scenes", "input");
    }
  };

  // --- Phase 2: Edit scenes ---
  const updateScene = (index: number, field: keyof Scene, value: any) => {
    setScenes((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: value };
      return updated;
    });
  };

  const removeScene = (index: number) => {
    setScenes((prev) => prev.filter((_, i) => i !== index));
  };

  const addScene = () => {
    setScenes((prev) => [
      ...prev,
      { title: "New scene", prompt: "", narration: "", duration_ms: 5000 },
    ]);
  };

  // --- Audio generation (TTS) ---
  const generateAudioForScenes = async (
    scenesToGenerate: Scene[]
  ): Promise<string[]> => {
    const promises = scenesToGenerate.map(async (scene) => {
      if (!scene.narration?.trim()) return "";
      try {
        const res = await fetch("/api/generate-speech", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: scene.narration }),
        });
        if (!res.ok) return "";
        const blob = await res.blob();
        return URL.createObjectURL(blob);
      } catch {
        return "";
      }
    });
    return Promise.all(promises);
  };

  // --- Phase 3: Simulate each scene as a separate job ---
  const simulateOneScene = async (scene: Scene): Promise<string> => {
    const { Odyssey } = await import("@odysseyml/odyssey");
    const apiKey = process.env.NEXT_PUBLIC_ODYSSEY_API_KEY;
    if (!apiKey) throw new Error("NEXT_PUBLIC_ODYSSEY_API_KEY is not set");

    const client = new Odyssey({ apiKey });
    clientRef.current = client;

    // Connect
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      client.connect({
        onConnected: () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        },
        onDisconnected: () => {},
        onStreamStarted: () => {},
        onStreamEnded: () => {},
        onError: (err: Error, fatal: boolean) => {
          if (fatal && !settled) {
            settled = true;
            reject(err);
          }
        },
      });
    });

    if (abortedRef.current) {
      client.disconnect();
      throw new Error("Aborted");
    }

    // Build single-scene script: start -> end
    const script = [
      { timestamp_ms: 0, start: { prompt: scene.prompt } },
      { timestamp_ms: scene.duration_ms, end: {} },
    ];

    const job = await client.simulate({ script, portrait: false });
    const jobId = job.job_id;

    // Poll until done
    const videoUrl = await new Promise<string>((resolve, reject) => {
      const poll = async () => {
        if (abortedRef.current) {
          client.disconnect();
          return reject(new Error("Aborted"));
        }
        try {
          const detail = await client.getSimulateStatus(jobId);
          const status = detail.status;

          if (
            status === "pending" ||
            status === "dispatched" ||
            status === "processing"
          ) {
            setSimDetail(`Job ${status}`);
            setTimeout(poll, 5000);
          } else if (status === "completed") {
            if (detail.streams && detail.streams.length > 0) {
              const rec = await client.getRecording(
                detail.streams[0].stream_id
              );
              if (rec.video_url) {
                resolve(rec.video_url);
              } else {
                reject(new Error("No video URL in recording"));
              }
            } else {
              reject(new Error("No streams in completed job"));
            }
          } else {
            reject(new Error(`Job ended with status: ${status}`));
          }
        } catch (err) {
          reject(err);
        }
      };
      setTimeout(poll, 3000);
    });

    // Disconnect to release session for next scene
    client.disconnect();
    clientRef.current = null;

    return videoUrl;
  };

  const handleSimulate = async () => {
    setPhase("simulating");
    abortedRef.current = false;

    const statuses: SceneStatus[] = scenes.map(() => "pending");
    setSceneStatuses([...statuses]);
    setCurrentSceneIndex(0);
    setSimDetail("");
    const urls: string[] = [];
    setVideoUrls([]);
    setAudioUrls([]);

    // Start audio generation for all scenes in parallel (fast — runs concurrently with video)
    const audioPromise = generateAudioForScenes(scenes);

    for (let i = 0; i < scenes.length; i++) {
      if (abortedRef.current) break;

      setCurrentSceneIndex(i);
      statuses[i] = "simulating";
      setSceneStatuses([...statuses]);
      setSimDetail("Connecting...");

      try {
        const url = await simulateOneScene(scenes[i]);
        urls.push(url);
        statuses[i] = "completed";
        setSceneStatuses([...statuses]);
        setVideoUrls([...urls]);
      } catch (err: any) {
        if (abortedRef.current) break;
        statuses[i] = "failed";
        setSceneStatuses([...statuses]);

        // Clean up connection
        if (clientRef.current) {
          clientRef.current.disconnect();
          clientRef.current = null;
        }

        showError(
          `Scene ${i + 1} ("${scenes[i].title}") failed: ${err.message}`,
          "review"
        );
        return;
      }
    }

    // Wait for audio generation to complete (likely already done by now)
    const generatedAudioUrls = await audioPromise;
    setAudioUrls(generatedAudioUrls);

    if (!abortedRef.current && urls.length === scenes.length) {
      setActiveVideoIndex(0);
      setPhase("completed");
    }
  };

  // --- Synchronized audio/video playback ---

  // When audio ends: stop looping video so it finishes naturally
  const handleAudioEnded = useCallback(() => {
    audioEndedRef.current = true;
    if (videoRef.current) {
      videoRef.current.loop = false;
    }
  }, []);

  // When video ends (only fires when loop=false): advance to next scene
  const handleVideoEnded = useCallback(() => {
    if (!audioEndedRef.current && audioRef.current) {
      return;
    }
    const nextIndex = activeVideoIndex + 1;
    if (nextIndex < videoUrls.length) {
      setActiveVideoIndex(nextIndex);
    }
  }, [activeVideoIndex, videoUrls.length]);

  // Sync pause/play between video and audio
  const handleVideoPause = useCallback(() => {
    if (audioRef.current && !audioEndedRef.current) {
      audioRef.current.pause();
    }
  }, []);

  const handleVideoPlay = useCallback(() => {
    if (audioRef.current && !audioEndedRef.current) {
      audioRef.current.play().catch(() => {});
    }
  }, []);

  // When active scene changes: load and play both video + audio in sync
  useEffect(() => {
    if (phase !== "completed") return;

    audioEndedRef.current = false;

    const video = videoRef.current;
    const audio = audioRef.current;

    if (video && videoUrls[activeVideoIndex]) {
      const hasAudio = !!audioUrls[activeVideoIndex];
      video.loop = hasAudio;
      video.src = videoUrls[activeVideoIndex];
      video.load();
      video.play().catch(() => {});

      if (audio && hasAudio) {
        audio.src = audioUrls[activeVideoIndex];
        audio.load();
        audio.play().catch(() => {});
      } else {
        audioEndedRef.current = true;
      }
    }
  }, [activeVideoIndex, phase, audioUrls, videoUrls]);

  // --- Retry handler ---
  const handleRetry = () => {
    setError("");
    setPhase(retryFrom);
  };

  // --- Reset to start ---
  const handleReset = () => {
    abortedRef.current = true;
    if (clientRef.current) {
      clientRef.current.disconnect();
      clientRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
    }
    audioUrls.forEach((url) => {
      if (url) URL.revokeObjectURL(url);
    });
    setPhase("input");
    setArticle("");
    setScenes([]);
    setError("");
    setSceneStatuses([]);
    setSimDetail("");
    setVideoUrls([]);
    setAudioUrls([]);
    setActiveVideoIndex(0);
  };

  const statusIcon = (s: SceneStatus) => {
    switch (s) {
      case "completed":
        return (
          <svg
            className="h-5 w-5 text-emerald-600"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={3}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M5 13l4 4L19 7"
            />
          </svg>
        );
      case "failed":
        return (
          <svg
            className="h-5 w-5 text-red-500"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        );
      case "simulating":
        return (
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
        );
      default:
        return (
          <div className="h-5 w-5 rounded-full border-2 border-gray-300" />
        );
    }
  };

  return (
    <div className="min-h-screen bg-white text-gray-900">
      {/* Header */}
      <header className="border-b border-gray-200 px-8 py-5">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight">
              News <span className="text-violet-600">&rarr;</span> Video
            </h1>
            <span className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-500">
              Odyssey Pipeline
            </span>
          </div>
          {phase !== "input" && (
            <button
              onClick={handleReset}
              className="text-sm text-gray-400 hover:text-gray-600 transition-colors"
            >
              Start over
            </button>
          )}
        </div>
      </header>

      <div className="mx-auto max-w-4xl p-8">
        {/* Progress indicator */}
        <div className="mb-10 flex items-center justify-center gap-2">
          {(
            [
              ["input", "Article"],
              ["generating", "Analyzing"],
              ["review", "Review"],
              ["simulating", "Generating"],
              ["completed", "Video"],
            ] as const
          ).map(([key, label], i) => {
            const steps: Phase[] = [
              "input",
              "generating",
              "review",
              "simulating",
              "completed",
            ];
            const currentIdx = steps.indexOf(
              phase === "error" ? retryFrom : phase
            );
            const stepIdx = i;
            const isActive = stepIdx === currentIdx;
            const isDone = stepIdx < currentIdx;

            return (
              <div key={key} className="flex items-center gap-2">
                {i > 0 && (
                  <div
                    className={`h-px w-8 ${
                      isDone ? "bg-violet-500" : "bg-gray-200"
                    }`}
                  />
                )}
                <div
                  className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-violet-600 text-white"
                      : isDone
                        ? "bg-violet-50 text-violet-700"
                        : "bg-gray-100 text-gray-400"
                  }`}
                >
                  {isDone && (
                    <svg
                      className="h-3.5 w-3.5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={3}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  )}
                  {label}
                </div>
              </div>
            );
          })}
        </div>

        {/* ===== INPUT PHASE ===== */}
        {phase === "input" && (
          <div className="space-y-5">
            <div>
              <label className="mb-2 block text-base font-medium text-gray-700">
                Paste a news article
              </label>
              <textarea
                value={article}
                onChange={(e) => setArticle(e.target.value)}
                placeholder="Paste your news article here. The AI will analyze it and create a visual storyboard that Odyssey will turn into a video..."
                rows={16}
                className="w-full rounded-2xl border border-gray-300 bg-white px-5 py-4 text-base text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent resize-y"
              />
              <p className="mt-2 text-sm text-gray-400">
                {article.trim().length} characters
              </p>
            </div>
            <button
              onClick={handleGenerate}
              disabled={article.trim().length < 20}
              className="w-full rounded-2xl bg-violet-600 py-4 text-base font-semibold text-white transition hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Analyze Article
            </button>
          </div>
        )}

        {/* ===== GENERATING PHASE ===== */}
        {phase === "generating" && (
          <div className="flex flex-col items-center justify-center py-24">
            <div className="mb-5 h-10 w-10 animate-spin rounded-full border-3 border-violet-500 border-t-transparent" />
            <p className="text-base text-gray-600">
              Analyzing article and generating visual storyboard...
            </p>
            <p className="mt-2 text-sm text-gray-400">
              This typically takes 10-20 seconds
            </p>
          </div>
        )}

        {/* ===== REVIEW PHASE ===== */}
        {phase === "review" && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-gray-800">
                Visual Storyboard ({scenes.length} scenes)
              </h2>
              <button
                onClick={addScene}
                className="rounded-xl bg-gray-100 px-4 py-2 text-sm text-gray-600 hover:bg-gray-200 transition-colors"
              >
                + Add scene
              </button>
            </div>

            <div className="space-y-4">
              {scenes.map((scene, i) => (
                <div
                  key={i}
                  className="rounded-2xl border border-gray-200 bg-gray-50 p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-100 text-sm font-semibold text-violet-600">
                        {i + 1}
                      </span>
                      <input
                        value={scene.title}
                        onChange={(e) =>
                          updateScene(i, "title", e.target.value)
                        }
                        className="bg-transparent text-base font-medium text-gray-800 outline-none focus:border-b-2 focus:border-violet-500"
                        placeholder="Scene title"
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="text-sm text-gray-400">Duration:</label>
                      <input
                        type="number"
                        value={scene.duration_ms / 1000}
                        onChange={(e) =>
                          updateScene(
                            i,
                            "duration_ms",
                            Math.max(
                              2,
                              Math.min(15, parseFloat(e.target.value) || 5)
                            ) * 1000
                          )
                        }
                        step={0.5}
                        min={2}
                        max={15}
                        className="w-20 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 text-center"
                      />
                      <span className="text-sm text-gray-400">sec</span>
                      {scenes.length > 1 && (
                        <button
                          onClick={() => removeScene(i)}
                          className="ml-2 text-gray-300 hover:text-red-500 transition-colors"
                          title="Remove scene"
                        >
                          <svg
                            className="h-5 w-5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={2}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M6 18L18 6M6 6l12 12"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-gray-400">
                      Visual prompt
                    </label>
                    <textarea
                      value={scene.prompt}
                      onChange={(e) =>
                        updateScene(i, "prompt", e.target.value)
                      }
                      rows={3}
                      className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-800 placeholder-gray-400 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500 resize-y"
                      placeholder="Describe the visual scene..."
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-400">
                      <svg
                        className="h-3.5 w-3.5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
                        />
                      </svg>
                      Narration (spoken over video)
                    </label>
                    <textarea
                      value={scene.narration}
                      onChange={(e) =>
                        updateScene(i, "narration", e.target.value)
                      }
                      rows={2}
                      className="w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-base text-gray-800 placeholder-gray-400 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500 resize-y"
                      placeholder="News narration text..."
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-sm text-gray-500">
                {scenes.length} scenes &mdash; each rendered as a separate
                video with AI-generated narration, played back-to-back
                seamlessly
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setPhase("input")}
                className="flex-1 rounded-2xl border border-gray-300 py-4 text-base font-medium text-gray-600 transition hover:bg-gray-50"
              >
                Back to Article
              </button>
              <button
                onClick={handleGenerate}
                className="flex-1 rounded-2xl border border-violet-300 py-4 text-base font-medium text-violet-600 transition hover:bg-violet-50"
              >
                Regenerate
              </button>
              <button
                onClick={handleSimulate}
                disabled={
                  scenes.length < 1 ||
                  scenes.some((s) => !s.prompt.trim())
                }
                className="flex-2 rounded-2xl bg-violet-600 py-4 px-8 text-base font-semibold text-white transition hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Generate Videos
              </button>
            </div>
          </div>
        )}

        {/* ===== SIMULATING PHASE ===== */}
        {phase === "simulating" && (
          <div className="flex flex-col items-center justify-center py-16">
            <div className="mb-5 h-12 w-12 animate-spin rounded-full border-3 border-violet-500 border-t-transparent" />
            <p className="text-lg text-gray-700 font-semibold">
              Generating scene {currentSceneIndex + 1} of {scenes.length}
            </p>
            <p className="mt-2 text-sm text-gray-500">{simDetail}</p>
            <p className="mt-1 text-sm text-gray-400">
              Each scene is rendered separately with narration audio.
              Please don&apos;t close this page.
            </p>

            {/* Per-scene progress */}
            <div className="mt-10 w-full max-w-lg space-y-3">
              {scenes.map((scene, i) => (
                <div
                  key={i}
                  className={`flex items-center gap-4 rounded-xl border p-4 transition-colors ${
                    sceneStatuses[i] === "simulating"
                      ? "border-violet-300 bg-violet-50"
                      : sceneStatuses[i] === "completed"
                        ? "border-emerald-200 bg-emerald-50"
                        : sceneStatuses[i] === "failed"
                          ? "border-red-200 bg-red-50"
                          : "border-gray-200 bg-white"
                  }`}
                >
                  <div className="shrink-0">
                    {statusIcon(sceneStatuses[i])}
                  </div>
                  <span className="flex-1 text-sm text-gray-700 truncate">
                    {scene.title}
                  </span>
                  <span className="text-xs text-gray-400">
                    {(scene.duration_ms / 1000).toFixed(1)}s
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ===== COMPLETED PHASE ===== */}
        {phase === "completed" && videoUrls.length > 0 && (
          <div className="space-y-5">
            {/* Video player */}
            <div className="overflow-hidden rounded-2xl border border-gray-200 bg-black shadow-lg">
              <video
                ref={videoRef}
                controls
                onEnded={handleVideoEnded}
                onPause={handleVideoPause}
                onPlay={handleVideoPlay}
                className="w-full aspect-video"
              />
            </div>

            {/* Hidden audio element for narration */}
            <audio ref={audioRef} onEnded={handleAudioEnded} className="hidden" />

            {/* Now playing info */}
            <div className="flex items-center gap-3 text-sm text-gray-500">
              <span className="font-semibold text-gray-800">
                Scene {activeVideoIndex + 1}: {scenes[activeVideoIndex]?.title}
              </span>
              {audioUrls[activeVideoIndex] && (
                <span className="flex items-center gap-1.5 rounded-full bg-violet-100 px-3 py-1 text-sm text-violet-700">
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707A1 1 0 0112 5.586v12.828a1 1 0 01-1.707.707L5.586 15z"
                    />
                  </svg>
                  Narration
                </span>
              )}
              <span className="ml-auto text-gray-400">
                {activeVideoIndex + 1} / {videoUrls.length}
              </span>
            </div>

            {/* Scene timeline / playlist */}
            <div className="flex gap-2 overflow-x-auto pb-2">
              {scenes.map((scene, i) => (
                <button
                  key={i}
                  onClick={() => setActiveVideoIndex(i)}
                  className={`shrink-0 rounded-xl px-4 py-3 text-left transition-colors ${
                    activeVideoIndex === i
                      ? "bg-violet-600 text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  }`}
                >
                  <p className="text-sm font-medium truncate max-w-[160px]">
                    {scene.title}
                  </p>
                  <p className="text-xs opacity-60 mt-0.5">
                    Scene {i + 1} &middot;{" "}
                    {(scene.duration_ms / 1000).toFixed(1)}s
                    {audioUrls[i] ? " + audio" : ""}
                  </p>
                </button>
              ))}
            </div>

            <div className="flex gap-3">
              <button
                onClick={handleReset}
                className="flex-1 rounded-2xl bg-violet-600 py-4 text-base font-semibold text-white transition hover:bg-violet-500"
              >
                Create Another
              </button>
            </div>

            {/* Storyboard details */}
            <details className="rounded-2xl border border-gray-200 bg-gray-50">
              <summary className="cursor-pointer px-5 py-4 text-base font-medium text-gray-500 hover:text-gray-700">
                View storyboard ({scenes.length} scenes)
              </summary>
              <div className="border-t border-gray-200 p-5 space-y-4">
                {scenes.map((scene, i) => (
                  <div key={i} className="text-sm">
                    <span className="font-semibold text-violet-600">
                      Scene {i + 1}:
                    </span>{" "}
                    <span className="text-gray-800">{scene.title}</span>
                    <p className="mt-1 text-gray-500">{scene.prompt}</p>
                    {scene.narration && (
                      <p className="mt-1 italic text-gray-600">
                        &ldquo;{scene.narration}&rdquo;
                      </p>
                    )}
                    {videoUrls[i] && (
                      <a
                        href={videoUrls[i]}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-violet-600 hover:text-violet-500"
                      >
                        Download
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}

        {/* ===== ERROR PHASE ===== */}
        {phase === "error" && (
          <div className="flex flex-col items-center justify-center py-24">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-red-50">
              <svg
                className="h-7 w-7 text-red-500"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z"
                />
              </svg>
            </div>
            <p className="text-base text-red-600 font-semibold mb-2">
              Something went wrong
            </p>
            <p className="text-sm text-gray-500 text-center max-w-md">
              {error}
            </p>
            <div className="mt-8 flex gap-3">
              <button
                onClick={handleRetry}
                className="rounded-2xl bg-violet-600 px-8 py-3 text-base font-semibold text-white transition hover:bg-violet-500"
              >
                Try Again
              </button>
              <button
                onClick={handleReset}
                className="rounded-2xl border border-gray-300 px-8 py-3 text-base font-medium text-gray-600 transition hover:bg-gray-50"
              >
                Start Over
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
