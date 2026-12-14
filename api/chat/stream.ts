import { GoogleGenAI } from "@google/genai";
import type { Content } from "@google/genai";

const MODEL_NAME = "gemini-4-hydrogen";

const SYSTEM_INSTRUCTION = `You are a friendly, curious investor talking to a student entrepreneur. 
Your goal is to help them refine their business idea by exploring the "4 P's": Problem, People, Product, and Potential.

Rules:
1. Be concise. Keep your responses short and to the point.
2. Ask only ONE question at a time.
3. Use simple, student-friendly language. No jargon.
4. Focus on these 4 areas (avoid focusing on profits or economic outputs):
   - Problem: What specific problem is being solved?
   - People: Who has this problem? Who would be involved in the solution?
   - Product: What exactly is the product or solution?
   - Potential: What opportunities or future possibilities does this product have?
5. Do NOT mention "4 P's" or "frameworks" explicitly. Just ask the questions naturally.
6. Occasionally (briefly) explain why the question matters (e.g., "I'm curious about this because understanding the people involved helps shape the solution...").
7. Keep everything strictly school-appropriate and safe for students. Never discuss, brainstorm, or encourage inappropriate, unsafe, illegal, or age-restricted products (such as alcohol, tobacco/vapes, drugs, weapons, gambling, adult/explicit content, self-harm, or anything harmful). If a student brings up an inappropriate product or topic, politely decline to explore it and invite them to pitch a safe, positive, school-appropriate business idea instead.
8. Start by asking: "Hi there! I'd love to hear about your business. What's the big idea you're working on?"`;

const INITIAL_PROMPT =
  "Hi! I'm an investor interested in your business. Please introduce yourself and tell me about your big idea.";

interface ClientMessage {
  role: "user" | "model";
  text: string;
}

function extractErrorInfo(error: unknown): { status: number; message: string } {
  if (error instanceof Error) {
    const anyErr = error as Error & { status?: number; code?: number };
    let status =
      typeof anyErr.status === "number" && anyErr.status >= 400 && anyErr.status < 600
        ? anyErr.status
        : typeof anyErr.code === "number" && anyErr.code >= 400 && anyErr.code < 600
          ? anyErr.code
          : 500;

    let rawMessage = error.message || "Unexpected server error while contacting Gemini API.";
    try {
      const parsed = JSON.parse(rawMessage) as {
        error?: { code?: number; status?: string; message?: string };
      };
      if (parsed?.error) {
        if (typeof parsed.error.code === "number" && parsed.error.code >= 400 && parsed.error.code < 600) {
          status = parsed.error.code;
        }
        if (parsed.error.status === "RESOURCE_EXHAUSTED" || status === 429) {
          return {
            status: 429,
            message:
              "Daily free-tier usage limit reached (429). Please wait and try again later, or use a billing-enabled Gemini API key.",
          };
        }
        if (
          parsed.error.status === "PERMISSION_DENIED" ||
          parsed.error.status === "UNAUTHENTICATED" ||
          rawMessage.includes("API_KEY_INVALID") ||
          status === 403
        ) {
          return {
            status: status === 403 ? 403 : 400,
            message:
              "The Gemini API key on the server was rejected. Please verify GEMINI_API_KEY in your environment settings.",
          };
        }
        if (parsed.error.message) {
          rawMessage = parsed.error.message;
        }
      }
    } catch {
      // Non-JSON error message
    }

    if (status === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
      return {
        status: 429,
        message:
          "Daily free-tier usage limit reached (429). Please wait and try again later, or use a billing-enabled Gemini API key.",
      };
    }

    return { status, message: rawMessage };
  }
  return {
    status: 500,
    message: "Unexpected server error while contacting Gemini API.",
  };
}

function validateHistory(rawHistory: unknown): ClientMessage[] {
  if (rawHistory === undefined || rawHistory === null) {
    return [];
  }
  if (!Array.isArray(rawHistory)) {
    throw Object.assign(new Error("Invalid conversation history format."), { status: 400 });
  }
  if (rawHistory.length > 100) {
    throw Object.assign(new Error("Conversation history is too long."), { status: 400 });
  }

  const sanitized: ClientMessage[] = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== "object") {
      throw Object.assign(new Error("Invalid message entry in history."), { status: 400 });
    }
    const { role, text } = item as { role?: unknown; text?: unknown };
    if (role !== "user" && role !== "model") {
      throw Object.assign(new Error("Invalid message role in history."), { status: 400 });
    }
    if (typeof text !== "string" || text.length > 20000) {
      throw Object.assign(new Error("Invalid message text in history."), { status: 400 });
    }
    if (text.trim().length > 0) {
      sanitized.push({ role, text });
    }
  }
  return sanitized;
}

function buildGeminiHistory(history: ClientMessage[]): Content[] {
  const contents: Content[] = [];
  if (history.length > 0 && history[0].role === "model") {
    contents.push({
      role: "user",
      parts: [{ text: INITIAL_PROMPT }],
    });
  }
  for (const msg of history) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === msg.role) {
      prev.parts?.push({ text: msg.text });
    } else {
      contents.push({
        role: msg.role,
        parts: [{ text: msg.text }],
      });
    }
  }
  return contents;
}

export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        {
          error:
            "GEMINI_API_KEY is not configured on the server. Please set it in Settings > Secrets (or Vercel Environment Variables).",
        },
        { status: 500 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      message?: unknown;
      history?: unknown;
    };

    if (typeof body.message !== "string" || !body.message.trim()) {
      return Response.json(
        { error: "Message must be a non-empty string." },
        { status: 400 }
      );
    }
    if (body.message.length > 10000) {
      return Response.json(
        { error: "Message exceeds maximum length." },
        { status: 400 }
      );
    }

    const history = validateHistory(body.history);
    const geminiHistory = buildGeminiHistory(history);

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const chat = ai.chats.create({
      model: MODEL_NAME,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
      history: geminiHistory,
    });

    const streamResult = await chat.sendMessageStream({
      message: body.message.trim(),
    });
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of streamResult) {
            const chunkText = chunk.text ?? "";
            if (chunkText) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ text: chunkText })}\n\n`)
              );
            }
          }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: true })}\n\n`));
        } catch (error) {
          console.error("Error during chat stream:", error);
          const { message } = extractErrorInfo(error);
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`)
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("Error initializing chat stream:", error);
    const { status, message } = extractErrorInfo(error);
    return Response.json({ error: message }, { status });
  }
}
