import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { text, voice = "coral", instructions = "" } = body;

    if (!text || typeof text !== "string" || text.trim().length < 2) {
      return NextResponse.json(
        { error: "Text is required (minimum 2 characters)" },
        { status: 400 }
      );
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "OPENAI_API_KEY is not configured" },
        { status: 500 }
      );
    }

    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        input: text.trim(),
        voice,
        instructions:
          instructions ||
          "Speak as a professional news anchor delivering a breaking news story. Use a clear, authoritative voice with measured pacing. Add slight dramatic emphasis on key facts and maintain a calm, confident tone throughout.",
        response_format: "mp3",
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      console.error("OpenAI TTS error:", errorText);
      return NextResponse.json(
        { error: `TTS API error (${res.status})` },
        { status: res.status }
      );
    }

    const audioBuffer = await res.arrayBuffer();

    return new NextResponse(audioBuffer, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch (err: any) {
    console.error("generate-speech error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to generate speech" },
      { status: 500 }
    );
  }
}
