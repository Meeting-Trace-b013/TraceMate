import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { MakerBase } from '@electron-forge/maker-base';

const run = promisify(execFile);

/**
 * Makes a macOS disk image with the system's own hdiutil. Forge's DMG maker
 * needs two native modules with install scripts, which this repository does
 * not run.
 */
export default class MakerHdiutil extends MakerBase {
  name = 'hdiutil';
  defaultPlatforms = ['darwin'];

  isSupportedOnCurrentPlatform() {
    return process.platform === 'darwin';
  }

  async make({ dir, makeDir, appName }) {
    const image = join(makeDir, this.config.fileName);
    await this.ensureFile(image);
    const staging = await mkdtemp(join(tmpdir(), 'tracemate-dmg-'));
    try {
      const app = `${appName}.app`;
      // ditto keeps the links and attributes that the signature covers.
      await run('ditto', [join(dir, app), join(staging, app)]);
      await symlink('/Applications', join(staging, 'Applications'));
      await run('hdiutil', [
        'create',
        '-volname',
        this.config.volumeName,
        '-srcfolder',
        staging,
        '-fs',
        'HFS+',
        '-format',
        'UDZO',
        '-ov',
        image,
      ]);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return [image];
  }
}
