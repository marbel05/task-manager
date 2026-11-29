/* global process */
/**
 * Compatibility shim for Jest's split 30.5.x dependency snapshot.
 * Some published jest-config builds call Resolver.findNodeModule while the
 * paired jest-resolve default export exposes only the default resolver. The
 * fallback uses Node's own resolver for this project's plain ESM imports.
 */
const path = require('node:path');
const jestResolve = require('jest-resolve');

if (jestResolve.default) {
  jestResolve.default.findNodeModule = (specifier, { basedir } = {}) => {
    try {
      if (path.isAbsolute(specifier)) {
        return require.resolve(specifier);
      }
      if (specifier.startsWith('.')) {
        return require.resolve(path.resolve(basedir || process.cwd(), specifier));
      }
      return require.resolve(specifier, { paths: [basedir || process.cwd()] });
    } catch {
      return null;
    }
  };
}
