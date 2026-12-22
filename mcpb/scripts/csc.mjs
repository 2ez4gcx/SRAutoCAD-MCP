// The C# compiler (Roslyn) of Visual Studio / Build Tools, for build.mjs and swarm-test.mjs. CSC points to another csc.exe.
import fs from 'node:fs';
import path from 'node:path';

export function findCsc() {
  if (process.env.CSC && fs.existsSync(process.env.CSC)) return process.env.CSC;
  for (const base of ['C:/Program Files/Microsoft Visual Studio', 'C:/Program Files (x86)/Microsoft Visual Studio']) {
    if (!fs.existsSync(base)) continue;
    for (const ver of fs.readdirSync(base).sort().reverse()) {
      const vdir = path.join(base, ver);
      if (!fs.statSync(vdir).isDirectory()) continue;
      for (const ed of fs.readdirSync(vdir)) {
        const csc = path.join(vdir, ed, 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe');
        if (fs.existsSync(csc)) return csc;
      }
    }
  }
  throw new Error('Roslyn csc.exe not found: install Visual Studio Build Tools (C# compiler) or set CSC.');
}

export const FRAMEWORK = path.join(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
