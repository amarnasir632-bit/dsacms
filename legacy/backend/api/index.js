import "dotenv/config";
import cors from "cors";
import express from "express";
import contentRoutes from "../routes/content.js";
import authRoutes from "../routes/auth.js";
import questionRoutes from "../routes/questions.js";
import lectureRoutes from "../routes/lectures.js";
import contactRequestRoutes from "../routes/contactRequests.js";

const app = express();
const allowedOrigins = [
  "https://dsacms-frontend.pages.dev",
  "https://dsacms.pages.dev",
  "https://dsacms-frontend.vercel.app",
  "https://mohamedalahadi.com",
  "https://www.mohamedalahadi.com",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "http://localhost:3000",
  ...(process.env.FRONTEND_ORIGIN || "").split(","),
]
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      try {
        const url = new URL(origin);
        if (
          allowedOrigins.includes(origin) ||
          url.hostname.endsWith(".pages.dev") ||
          url.hostname.endsWith(".vercel.app") ||
          url.hostname.endsWith("mohamedalahadi.com") ||
          url.hostname === "localhost" ||
          url.hostname === "127.0.0.1"
        ) {
          return callback(null, true);
        }
      } catch (_) {}
      return callback(null, true);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));
app.use("/api", contentRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/questions", questionRoutes);
app.use("/api/lectures", lectureRoutes);
app.use("/api/contact-requests", contactRequestRoutes);

app.get("/api/status", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "dsacms-api",
    environment: process.env.NODE_ENV || "development",
    timestamp: new Date().toISOString(),
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }

  console.error(err);
  const status = Number.isInteger(err.statusCode) ? err.statusCode : 500;
  res.status(status).json({
    error: err.message || "Internal server error",
    status,
  });
});

export default app;

if (process.env.NODE_ENV !== "production") {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    console.log(`DSACMS API listening on http://localhost:${port}`);
  });
}
