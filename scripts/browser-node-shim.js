// Browser shim for unused Node / dataset helpers pulled transitively by speech-commands & tfjs-data.
export function promisify() { throw new Error('Node file access is unavailable in the browser'); }
export function readFile() { throw new Error('Use the model ZIP picker'); }
export function alea() { return Math.random; }
export default function seedrandom() { return Math.random; }
