// TypeScript's standard libraries are runtime input to the editor compiler worker; override the default .d.ts exclusion for them.
module.exports = (filePath) =>
  /(?:^|[\\/])node_modules[\\/]typescript[\\/]lib[\\/]lib(?:\.[^\\/]+)?\.d\.ts$/.test(filePath);
