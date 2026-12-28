import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import MakerSquirrel from '@electron-forge/maker-squirrel';
import MakerZIP from '@electron-forge/maker-zip';
import FusesPlugin from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import MakerHdiutil from './scripts/maker-hdiutil.mjs';

// Internal beta installers only (ADR 045). `npm run beta:make` runs this
// after it compiled the app into beta-build/app.

const appOutput = '/beta-build/app';
const description = 'TraceMate internal beta';
const manifest = JSON.parse(
  await readFile(new URL('./package.json', import.meta.url), 'utf8'),
);

/**
 * The name of a signing certificate in the keychain. Without one the app gets
 * an ad-hoc signature: every new build is then a stranger to macOS, which asks
 * for the permissions again and refuses automatic updates. A self-signed
 * certificate solves both. Only an Apple Developer ID also removes the warning
 * at the first start and the keychain question after each update.
 */
const identity = process.env.TRACEMATE_MAC_SIGN_IDENTITY;
const developerId = identity?.startsWith('Developer ID Application') ?? false;
const notaryProfile = process.env.TRACEMATE_MAC_NOTARY_PROFILE;
const updates = process.env.MAIN_VITE_BETA_API_ORIGIN
  ? `${process.env.MAIN_VITE_BETA_API_ORIGIN}/desktop-updates`
  : undefined;

/** Only the compiled app is packaged: no sources, tests or node_modules. */
function isPackaged(path) {
  return (
    path === '' ||
    path === '/package.json' ||
    path === dirname(appOutput) ||
    path === appOutput ||
    path.startsWith(`${appOutput}/`)
  );
}

/** The app expects its files in out/, as in a normal build. */
async function moveOutput(buildPath) {
  await rename(join(buildPath, appOutput), join(buildPath, 'out'));
  await rm(join(buildPath, dirname(appOutput)), { recursive: true });
}

/** The renderer and main are bundled, so the app has no dependencies left. */
async function writeManifest({ buildPath }) {
  await writeFile(
    join(buildPath, 'package.json'),
    `${JSON.stringify(
      {
        name: 'TraceMateBeta',
        productName: 'TraceMate Beta',
        description,
        author: 'TraceMate team',
        version: manifest.betaVersion,
        main: manifest.main,
      },
      null,
      2,
    )}\n`,
  );
}

export default {
  outDir: 'beta-build/release',
  packagerConfig: {
    name: 'TraceMate Beta',
    executableName: 'TraceMateBeta',
    appVersion: manifest.betaVersion,
    buildVersion: manifest.betaVersion,
    extendInfo: { CFBundleDisplayName: 'TraceMate Beta' },
    appBundleId: 'org.tracemate.desktop.beta',
    appCategoryType: 'public.app-category.productivity',
    appCopyright: 'TraceMate team',
    win32metadata: {
      CompanyName: 'TraceMate team',
      FileDescription: 'TraceMate Beta',
      ProductName: 'TraceMate Beta',
    },
    // Helper programs cannot run from inside the archive.
    asar: { unpack: '**/out/main/tracemate-*' },
    prune: false,
    ignore: (path) => !isPackaged(path),
    afterCopy: [writeManifest],
    usageDescription: {
      Microphone:
        'TraceMate records your own microphone during meetings you join, after you agreed to recording.',
    },
    osxSign: {
      identity: identity ?? '-',
      // Only Apple's certificates pass the validity check.
      identityValidation: developerId,
      optionsForFile: () =>
        developerId
          ? {
              hardenedRuntime: true,
              entitlements: fileURLToPath(
                new URL('./native/macos-entitlements.plist', import.meta.url),
              ),
            }
          : // The hardened runtime loads Electron's framework only when a
            // certificate from Apple signed both.
            { hardenedRuntime: false, timestamp: 'none' },
    },
    ...(developerId && notaryProfile
      ? { osxNotarize: { keychainProfile: notaryProfile } }
      : {}),
  },
  hooks: {
    readPackageJson: async (_config, packageJson) => ({
      ...packageJson,
      name: 'TraceMateBeta',
      productName: 'TraceMate Beta',
      version: manifest.betaVersion,
    }),
    packageAfterCopy: async (_config, buildPath) => moveOutput(buildPath),
  },
  plugins: [
    new FusesPlugin({
      version: FuseVersion.V1,
      strictlyRequireAllFuses: false,
      // The installed app must not be usable as a plain Node.js program and
      // must run only its own, unmodified archive.
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
  makers: [
    new MakerSquirrel({
      name: 'TraceMateBeta',
      title: 'TraceMate Beta',
      authors: 'TraceMate team',
      description,
      setupExe: `TraceMate-Beta-${manifest.betaVersion}-windows-x64-setup.exe`,
    }),
    new MakerHdiutil((arch) => ({
      volumeName: 'TraceMate Beta',
      fileName: `TraceMate-Beta-${manifest.betaVersion}-macos-${arch === 'arm64' ? 'apple-silicon' : 'intel'}.dmg`,
    })),
    // The update archive. macOS installs it only over a certificate signature.
    ...(identity && updates
      ? [
          new MakerZIP(
            (arch) => ({
              macUpdateManifestBaseUrl: `${updates}/darwin/${arch}`,
            }),
            ['darwin'],
          ),
        ]
      : []),
  ],
};
