import { createApp } from "./app.js";

try { process.loadEnvFile(); } catch { /* Local defaults keep first-run development simple. */ }

const app = createApp();
const port = Number(process.env.PORT || 3001);
const server = app.listen(port, () => console.log(`FlakeWatch API listening at http://localhost:${port}`));

const shutdown = () => {
  server.close(() => {
    app.locals.db.close();
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

export { app };
