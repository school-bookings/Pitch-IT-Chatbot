export interface Message {
  role: "user" | "model";
  text: string;
}

export class ChatService {
  async initChat(): Promise<string> {
    const response = await fetch("/api/chat/init", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
    });

    const data = (await response.json().catch(() => ({}))) as {
      text?: string;
      error?: string;
    };

    if (!response.ok || !data.text) {
      throw new Error(data.error || "Failed to start conversation.");
    }

    return data.text;
  }

  async *sendMessageStream(
    history: Message[],
    message: string
  ): AsyncGenerator<string> {
    const response = await fetch("/api/chat/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ history, message }),
    });

    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      throw new Error(data.error || "Failed to get response from server.");
    }

    if (!response.body) {
      throw new Error("Streaming response body is unavailable.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) {
            continue;
          }
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) {
            continue;
          }

          const payload = JSON.parse(jsonStr) as {
            text?: string;
            done?: boolean;
            error?: string;
          };

          if (payload.error) {
            throw new Error(payload.error);
          }
          if (payload.text) {
            yield payload.text;
          }
          if (payload.done) {
            return;
          }
        }
      }

      const trailing = buffer.trim();
      if (trailing.startsWith("data:")) {
        const jsonStr = trailing.slice(5).trim();
        if (jsonStr) {
          const payload = JSON.parse(jsonStr) as {
            text?: string;
            error?: string;
          };
          if (payload.error) {
            throw new Error(payload.error);
          }
          if (payload.text) {
            yield payload.text;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
