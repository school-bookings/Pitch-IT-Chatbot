import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createInvestorChatStream,
  extractErrorInfo,
  initInvestorChat,
} from "./server/geminiChat.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post("/api/chat/init", async (_req: Request, res: Response) => {
    try {
      const text = await initInvestorChat();
      return res.json({ text });
    } catch (error) {
      console.error("Failed to initialize chat:", error);
      const { status, message } = extractErrorInfo(error);
      return res.status(status).json({ error: message });
    }
  });

  app.post("/api/chat/stream", async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { message?: unknown; history?: unknown };
      const streamResult = await createInvestorChatStream(body.message, body.history);

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      for await (const chunk of streamResult) {
        const chunkText = chunk.text ?? "";
        if (chunkText) {
          res.write(`data: ${JSON.stringify({ text: chunkText })}\n\n`);
        }
      }

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      return res.end();
    } catch (error) {
      console.error("Error streaming chat response:", error);
      const { status, message } = extractErrorInfo(error);
      if (!res.headersSent) {
        return res.status(status).json({ error: message });
      }
      res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
      return res.end();
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Application build not found.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Fatal error starting server:", err);
  process.exit(1);
});
