import { NextRequest, NextResponse } from "next/server";

interface Scene {
  title: string;
  prompt: string;
  narration: string;
  duration_ms: number;
}

const SYSTEM_PROMPT = `You are a cinematic storyboard director for an AI world-model video generator (Odyssey-2 Pro). Given a news article, create a vivid, living visual sequence — each scene should feel like a real video clip with natural motion and atmosphere, NOT a still photograph.

PROMPTING RULES:
- Extract 4-6 key visual moments from the article
- Each scene prompt must be 2-3 sentences creating a LIVING, BREATHING scene
- Use PRESENT-CONTINUOUS verbs for ongoing motion: "is walking through", "is speaking at", "are marching along", "is gesturing while addressing"
- NEVER use simple action verbs that cause looping: "walks", "grabs", "runs", "picks up", "stands up"
- For completed states use stative language: "is wearing", "is holding", "is seated"

MOTION & LIFE — every scene MUST include at least two of these:
- Subject motion: "is turning to face the camera", "is leaning forward", "is nodding slowly"
- Camera movement: "slow dolly forward", "camera tracking left", "gentle push-in", "slow pan across"
- Environmental motion: "wind is blowing through the trees", "rain is falling", "traffic is flowing", "crowd is moving in the background", "flags are waving"
- Atmospheric particles: "dust motes are drifting in the light", "steam is rising", "snow is falling gently", "smoke is curling upward"

CINEMATIC DETAIL — each prompt must specify:
- Camera framing: close-up (CU), medium close-up (MCU), medium shot, wide shot, bird's-eye view, over-the-shoulder (OTS)
- Lighting & mood: golden hour, overcast, fluorescent, neon-lit, dramatic side-lighting, soft diffused light
- Visual style: photorealistic, cinematic film grain, documentary style, news broadcast aesthetic
- Lens/focus: shallow depth of field, rack focus, wide-angle distortion, telephoto compression

DURATION: Each scene 5000-8000 milliseconds (longer = more motion visible)

NARRATION — each scene MUST include:
- A "narration" field with 1-2 sentences of professional news anchor narration
- The narration describes what's happening, providing context and key facts from the article
- Use a professional, authoritative broadcast journalism tone
- Keep narration concise — roughly 15-20 words per 5 seconds of scene duration
- The narration should complement the visuals, NOT just describe what's on screen

Return ONLY valid JSON. No markdown, no explanation, no code fences.

OUTPUT FORMAT (strict JSON):
{"scenes":[{"title":"short scene title","prompt":"Cinematic present-continuous prompt with subject motion, camera movement, environment, lighting, lens details, and atmospheric elements. 2-3 sentences.","narration":"Professional news narration for this scene, 1-2 sentences.","duration_ms":6000}]}

EXAMPLE (do not copy, use as style reference):
{"title":"Courthouse Reaction","prompt":"A journalist is speaking into a microphone while standing outside a courthouse, gesturing with one hand as wind is blowing her hair. Camera is slowly pushing in from a medium shot to a close-up. Overcast sky with soft diffused lighting, shallow depth of field blurring the crowd gathered behind her, documentary photorealistic style.","narration":"Outside the federal courthouse today, our correspondent reports on the landmark ruling that could reshape privacy legislation for millions of Americans.","duration_ms":7000}`;

function parseScenes(text: string): Scene[] {
  // Try direct parse first
  try {
    const parsed = JSON.parse(text);
    if (parsed.scenes && Array.isArray(parsed.scenes)) return parsed.scenes;
  } catch {
    // Try extracting JSON from markdown code fences or surrounding text
    const jsonMatch = text.match(/\{[\s\S]*"scenes"[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.scenes && Array.isArray(parsed.scenes)) return parsed.scenes;
    }
  }
  throw new Error("Failed to parse scenes from LLM response");
}

function validateScenes(scenes: Scene[]): void {
  if (scenes.length < 2 || scenes.length > 8) {
    throw new Error(`Expected 2-8 scenes, got ${scenes.length}`);
  }
  for (const scene of scenes) {
    if (!scene.title || typeof scene.title !== "string") {
      throw new Error("Each scene must have a title string");
    }
    if (!scene.prompt || typeof scene.prompt !== "string") {
      throw new Error("Each scene must have a prompt string");
    }
    if (!scene.narration || typeof scene.narration !== "string") {
      scene.narration = scene.title; // fallback to title
    }
    if (
      typeof scene.duration_ms !== "number" ||
      scene.duration_ms < 2000 ||
      scene.duration_ms > 15000
    ) {
      scene.duration_ms = 5000; // default fallback
    }
  }
}

async function callClaude(article: string): Promise<Scene[]> {
  const apiKey = process.env.CLAUDE_API_KEY;
  if (!apiKey) {
    throw new Error("CLAUDE_API_KEY is not configured");
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-opus-4-6",
      max_tokens: 8000,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Analyze this news article and create a visual storyboard:\n\n${article}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Claude API error (${res.status}): ${body}`);
  }

  const data = await res.json();
  const content = data.content?.[0]?.text;
  if (!content) {
    throw new Error("Empty response from Claude API");
  }

  const scenes = parseScenes(content);
  validateScenes(scenes);
  return scenes;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const article = body.article;

    if (!article || typeof article !== "string" || article.trim().length < 20) {
      return NextResponse.json(
        { error: "Article text is required (minimum 20 characters)" },
        { status: 400 }
      );
    }

    // First attempt
    try {
      const scenes = await callClaude(article.trim());
      return NextResponse.json({ scenes });
    } catch (firstErr: any) {
      // Retry once on parse failure
      if (firstErr.message.includes("parse")) {
        const scenes = await callClaude(article.trim());
        return NextResponse.json({ scenes });
      }
      throw firstErr;
    }
  } catch (err: any) {
    console.error("generate-script error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to generate script" },
      { status: 500 }
    );
  }
}
