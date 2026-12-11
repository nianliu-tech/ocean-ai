import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createServer } from '../backend/server.ts';

const exec = promisify(execFile);
const seedScript = fileURLToPath(new URL('../backend/seed.ts', import.meta.url));

export async function startTestServer(t: TestContext, large = false) {
  const directory = await mkdtemp(join(tmpdir(), 'ocean-ai-test-'));
  const path = join(directory, 'test.sqlite');
  let closeFixture: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await closeFixture?.(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  if (large) {
    await exec(process.execPath, ['--disable-warning=ExperimentalWarning', seedScript, path], { timeout: 20_000 });
  }
  const { app, close } = createServer(path);
  const server = app.listen(0, '127.0.0.1');
  closeFixture = async () => {
    try {
      if (server.listening) {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
    } finally { close(); }
  };
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { base: 'http://127.0.0.1:' + address.port, path, server };
}
