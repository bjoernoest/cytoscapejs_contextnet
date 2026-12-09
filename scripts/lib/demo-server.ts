/**
 * The demo's Vite dev server for the browser scripts (capture, bubble check, browser benchmark). Vite is started with
 * node directly, not through npx, so that stopping the child process stops the server itself.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const answers = async (url: string) => {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
};

/** Starts the demo on `port` and resolves when it answers; the returned function stops it. */
export async function startDemoServer(port: number): Promise<() => Promise<void>> {
  const url = `http://localhost:${port}`;
  // a server left over from an earlier run would be used silently instead of this checkout's code
  if (await answers(url)) throw new Error(`port ${port} is already in use; stop the server there first`);
  const pkg = createRequire(import.meta.url).resolve('vite/package.json'); // bin/ is not in the package's exports
  const vite = join(dirname(pkg), 'bin', 'vite.js');
  const server = spawn(process.execPath, [vite, '--config', 'vite.demo.config.ts', '--port', String(port), '--strictPort'], {
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) => server.once('exit', () => resolve()));
  const stop = async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await exited;
  };
  try {
    for (let i = 0; !(await answers(url)); i++) {
      if (server.exitCode !== null) throw new Error(`the dev server exited with code ${server.exitCode}`);
      if (i > 60) throw new Error('dev server did not start');
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (err) {
    await stop();
    throw err;
  }
  return stop;
}
