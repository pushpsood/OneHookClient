// Local development only, until the matching SDK release is available from npm.
// Never write through a linked node_modules folder or linked SDK checkout.
import { cpSync, existsSync, lstatSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const source = resolve(
  project,
  '../OneHookBackend/packages/api-models/build/smithy/source/typescript-codegen'
);
const modules = resolve(project, 'node_modules');
const target = resolve(modules, 'onehook-api-client');
const staging = resolve(modules, '.matching-api-client-stage');

if (
  !existsSync(target) ||
  realpathSync(modules) !== modules ||
  lstatSync(target).isSymbolicLink()
) {
  throw new Error(
    'Run npm ci in a standalone OneHookClient checkout before staging the local SDK.'
  );
}
if (!existsSync(resolve(source, 'dist-types/commands/SwitchHookCommand.d.ts'))) {
  throw new Error('Build packages/api-models in the adjacent matching backend checkout first.');
}
if (existsSync(staging)) throw new Error('A previous local SDK build is still staged.');
cpSync(source, staging, {
  recursive: true,
  filter: (path) => !path.endsWith('/node_modules') && !path.endsWith('.tsbuildinfo'),
});
// Preserve nested dependencies installed by npm ci.
const nested = resolve(target, 'node_modules');
if (existsSync(nested)) renameSync(nested, resolve(staging, 'node_modules'));
rmSync(target, { recursive: true });
renameSync(staging, target);
console.log('Staged the local matching SDK. Run npm ci to restore the locked SDK.');
