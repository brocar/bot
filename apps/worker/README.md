# Sim Worker

A worker runs Agent code tools directly on a Linux host. Sim still handles the conversation, model, tools, permissions and billing. No worker image or Docker daemon is required. Install Bun, Bash, Node.js and Python 3 on the worker, and make any additional tools available on its `PATH`.

**Only connect a worker to a trusted Sim instance and workspace.** Commands have the worker account's filesystem, credentials and network access. A working directory is a starting location, not a security boundary. Use a dedicated non-root account. Anyone able to run code through the worker can change or delete that account's files.

## Connect

1. Apply the Sim database migrations, enable `WORKERS_ENABLED=true` on Sim and restart. Generate an enrollment code in **Settings → Workers**. From the repository root on the worker, run `bun --no-env-file apps/worker/src/main.ts join https://sim.example.com`. Enter the code at the hidden prompt. Save the returned worker ID, not the device credential. `identity` checks the current enrollment.
2. Generate an independent gateway secret per worker (`openssl rand -hex 32`). Supply it via a secret manager as `SIM_WORKER_TOKEN` on the worker. From the same checkout run `bun --no-env-file apps/worker/src/main.ts connect` under supervision. The gateway listens on `127.0.0.1:7878` (`SIM_WORKER_PORT` overrides the port). For a remote Sim instance, use an HTTPS reverse proxy restricted to Sim, with streaming enabled and authorization headers intact. Do not log request bodies or tokens.
3. Set `WORKER_GATEWAYS` on Sim to a JSON object mapping worker IDs to gateway origins and secrets. Restart the Sim execution processes.

   ```json
   {"<worker-uuid>":{"origin":"https://worker.example.com","token":"<gateway-secret>"}}
   ```

   HTTP is allowed only on loopback. Keep the device credential on the worker. Revoke a device in Settings to disable it; `sign-out` only removes local credentials.

## Working directories

Optionally create `~/.config/sim-worker/config.json` (or `$XDG_CONFIG_HOME/sim-worker/config.json`) and restart `connect`:

```json
{
  "directories": [
    {"name": "bot", "path": "/home/me/projects/bot"}
  ]
}
```

Use existing absolute paths. Names must be unique, start with a letter or digit and contain only ASCII letters, digits, underscores or hyphens (64 characters maximum). The inventory publishes names only. Commands like `pwd` can still reveal paths.

Choose a worker in the workspace Agent composer or on a Workflow Agent block, then choose its working directory. **Temporary directory** is always available and is the default. The worker creates a private directory under the host's normal temporary directory and removes it when the session ends. Named directories use the actual files and persist. Switching targets does not move files. An unavailable selection fails rather than falling back to Sim or another directory.

Sim remains the default execution target. Worker placement applies to workbench operations and Agent code tools, not unrelated workflow blocks or saved Sim sandbox images. For automatic file exports, write to the directory in `SIM_OUTPUT_DIR`.
