const path = require('node:path');

module.exports = (specifier, options) => {
  try {
    return require.resolve(specifier, { paths: [options.basedir] });
  } catch (error) {
    if (specifier.startsWith('.')) {
      const candidate = path.resolve(options.basedir, specifier);
      for (const suffix of ['', '.js', '.json', '.node', '.cjs']) {
        try {
          return require.resolve(candidate + suffix);
        } catch {
          // Try the next Node-compatible extension.
        }
      }
    }
    throw error;
  }
};
