// The part of SwarmRebuild that needs no AutoCAD (bridge/src/SwarmCrew.cs: jobs, crew, timing) with its tests
// (bridge/tests/SwarmTests.cs), compiled to a small program and run.
//   npm run test:swarm
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCsc, FRAMEWORK } from './csc.mjs';

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bridge');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
const exe = path.join(dir, 'swarm-test.exe');
try {
  execFileSync(findCsc(), [
    '-noconfig', '-nostdlib', '-nologo', '-target:exe', '-platform:x64', '-optimize+', '-langversion:latest', '-warnaserror+', `-out:${exe}`,
    ...['mscorlib', 'System', 'System.Core'].map((a) => `-r:${path.join(FRAMEWORK, `${a}.dll`)}`),
    path.join(BRIDGE, 'src', 'SwarmCrew.cs'), path.join(BRIDGE, 'tests', 'SwarmTests.cs'),
  ], { stdio: 'inherit' });
  execFileSync(exe, process.argv.slice(2), { stdio: 'inherit' });
} catch (e) {
  if (e.status === undefined) throw e;
  process.exitCode = 1; // the compiler or the tests have said what is wrong
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
