import { execFile } from 'node:child_process';
import type { X509Certificate } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { type DesktopEnrollment, netbirdAddress, peerIdentity, systemTrust } from './netbird.js';

const run = promisify(execFile);
const desktopEnrollmentFile = 'mobile-desktop-enrollment';

async function registerCurrentUser(ca: X509Certificate) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pixel-office-ca-'));
  try {
    const file = path.join(dir, 'PixelOffice-CA.cer');
    await writeFile(file, ca.raw, { mode: 0o600, flag: 'wx' });
    const options = { windowsHide: true, timeout: 90000 };
    if (process.platform === 'win32') {
      const certutil = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'certutil.exe',
      );
      await run(certutil, ['-user', '-addstore', 'Root', file], options);
    } else if (process.platform === 'darwin') {
      const keychain = path.join(homedir(), 'Library/Keychains/login.keychain-db');
      await run(
        '/usr/bin/security',
        ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain, file],
        options,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function desktopEnrollment(dir: string): Promise<DesktopEnrollment | undefined> {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const file = path.join(dir, desktopEnrollmentFile);
  let previous = '';
  try {
    previous = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return {
    previous,
    trusted: systemTrust,
    register: registerCurrentUser,
    async remember(fingerprint) {
      const temp = file + '.' + randomUUID();
      await writeFile(temp, fingerprint, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    },
  };
}

// Invoked by the native installer as the desktop user. If NetBird is offline,
// the installed office performs the same enrollment when it discovers the assigned IP.
export async function setupDesktopEnrollment(dir: string) {
  if (
    process.env.PIXEL_OFFICE_MOBILE_ORIGIN ||
    (process.platform !== 'win32' && process.platform !== 'darwin')
  )
    return;
  const ip = await netbirdAddress();
  if (ip) await peerIdentity(dir, ip, await desktopEnrollment(dir));
}
