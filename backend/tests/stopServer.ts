// Stop a test backend spawned with `spawn("npx", [...], { shell: true })`.
// On Windows that ChildProcess is only the cmd.exe shim: `server.kill()` ends
// the shim and leaves the real node server running on its port. A later run
// that picks the same random port then talks to that stale server (old data →
// 401/409 failures). taskkill /T kills the whole tree, and spawnSync waits for
// it so vitest can't exit first.
import { spawnSync, type ChildProcess } from "node:child_process";

export function stopServer(server: ChildProcess | undefined): void {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    server.kill();
  }
}
