// Fails with a plain message when Node is older than the version in .nvmrc.
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  console.error(`Node 24 or newer is needed (found ${process.version}). Run: nvm use`);
  process.exit(1);
}
