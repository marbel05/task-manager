import { readFileSync } from 'node:fs';

/**
 * The deployed commit SHA. The file written into the image at build time wins, so a
 * stale hosting-side environment variable can never misreport the running version.
 */
export function resolveVersion(env = process.env, readFile = readFileSync) {
  const file = env.BUILD_SHA_FILE || '/app/BUILD_SHA';
  try {
    const fromImage = String(readFile(file, 'utf8')).trim();
    if (fromImage && fromImage !== 'development') {
      return fromImage;
    }
  } catch {
    // No baked-in file (local development and tests): fall back to the environment.
  }
  return env.APP_VERSION || 'development';
}
