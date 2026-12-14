import { extractErrorInfo, initInvestorChat } from "../../server/geminiChat.ts";

export async function POST(): Promise<Response> {
  try {
    const text = await initInvestorChat();
    return Response.json({ text });
  } catch (error) {
    console.error("Failed to initialize chat:", error);
    const { status, message } = extractErrorInfo(error);
    return Response.json({ error: message }, { status });
  }
}
