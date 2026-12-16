/**
 * The API's audio volume is a private POSIX directory (ADR 018), and the API
 * refuses it on Windows (FIX-09). A suite or test that needs the volume runs
 * only where it is supported. The Windows acceptance runner finds every file
 * that imports this flag and runs it in a Linux container, so those tests are
 * still run on a Windows machine, as in CI.
 */
export const audioVolumeSupported = process.platform !== 'win32';
